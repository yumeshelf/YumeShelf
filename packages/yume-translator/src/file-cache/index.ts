import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isSuspiciousIdentityTranslation } from '../script-classification.js';
import type {
  TranslationCacheFlushResult,
  TranslationCacheLanguageStats,
  TranslationCacheStats,
  TranslationCacheWithStatsPort,
  TranslationLogger,
} from '../types.js';

export type {
  TranslationCacheFlushResult,
  TranslationCacheLanguageStats,
  TranslationCacheStats,
  TranslationCacheWithStatsPort,
} from '../types.js';

export const DEFAULT_MAX_CACHE_ENTRIES_PER_LANG = 50_000;
const CURRENT_SCHEMA_VERSION = 2;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const LANG_FILE_PATTERN = /^save_editor_translations_([a-zA-Z0-9_-]+)\.json$/;

const NOOP_LOGGER: TranslationLogger = {
  warn() {},
  error() {},
};

export interface TranslationCacheEntry {
  v: string;
  t: number;
}

export interface ITranslationCacheWriteHandle {
  writeFile(data: string | Uint8Array, encoding?: BufferEncoding): Promise<void>;
  sync?(): Promise<void>;
  close(): Promise<void>;
}

export interface ITranslationCacheFileSystem {
  exists(targetPath: string): Promise<boolean>;
  readFile(filePath: string, encoding: BufferEncoding): Promise<string>;
  openWrite(filePath: string, flags?: string): Promise<ITranslationCacheWriteHandle>;
  mkdir(dirPath: string, options?: { recursive?: boolean }): Promise<void>;
  rename(src: string, dest: string): Promise<void>;
  unlink(filePath: string): Promise<void>;
  stat(filePath: string): Promise<{ size: number }>;
  readdir(dirPath: string): Promise<string[]>;
}

export interface FileTranslationCacheOptions {
  readonly translationsDir: string;
  readonly maxEntriesPerLang?: number;
  readonly fileSystem?: ITranslationCacheFileSystem;
  readonly logger?: TranslationLogger;
  /**
   * Optional sanitizer applied to returned `flush()` error strings and diagnostic
   * logger context path/error fields. Omitting it leaves host filesystem paths
   * unsanitized in returned error strings and diagnostic logger context.
   */
  readonly sanitizeErrorMessage?: (msg: string) => string;
  readonly nowProvider?: () => number;
}

function resolveFsPromisesImpl(overrideFs?: typeof fs | typeof fs.promises): typeof fs.promises {
  const raw = overrideFs ?? fs;
  return 'promises' in (raw as unknown as Record<string, unknown>) && (raw as { promises?: unknown }).promises
    ? (raw as { promises: typeof fs.promises }).promises
    : (raw as typeof fs.promises);
}

export function createNodeTranslationCacheFs(
  fsImpl?: typeof fs | typeof fs.promises,
  renameFn?: (src: string, dest: string) => Promise<void>
): ITranslationCacheFileSystem {
  const resolvedFs = resolveFsPromisesImpl(fsImpl);
  return {
    async exists(targetPath: string): Promise<boolean> {
      try {
        await resolvedFs.access(targetPath);
        return true;
      } catch {
        return false;
      }
    },
    readFile(filePath: string, encoding: BufferEncoding): Promise<string> {
      return resolvedFs.readFile(filePath, encoding);
    },
    async openWrite(filePath: string, flags = 'w'): Promise<ITranslationCacheWriteHandle> {
      const handle = await resolvedFs.open(filePath, flags);
      return {
        writeFile(data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
          return encoding !== undefined ? handle.writeFile(data, encoding) : handle.writeFile(data);
        },
        sync(): Promise<void> {
          return handle.sync();
        },
        close(): Promise<void> {
          return handle.close();
        },
      };
    },
    async mkdir(dirPath: string, options?: { recursive?: boolean }): Promise<void> {
      await resolvedFs.mkdir(dirPath, options);
    },
    rename: renameFn ?? ((src: string, dest: string) => resolvedFs.rename(src, dest)),
    unlink(filePath: string): Promise<void> {
      return resolvedFs.unlink(filePath);
    },
    stat(filePath: string): Promise<{ size: number }> {
      return resolvedFs.stat(filePath);
    },
    readdir(dirPath: string): Promise<string[]> {
      return resolvedFs.readdir(dirPath);
    },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export class FileTranslationCache implements TranslationCacheWithStatsPort {
  private readonly translationsDir: string;
  private readonly maxEntriesPerLang: number;
  private readonly fsImpl: ITranslationCacheFileSystem;
  private readonly logger: TranslationLogger;
  private readonly sanitizeErrorMessage?: (msg: string) => string;
  private readonly nowProvider: () => number;

  private readonly entriesByLang = new Map<string, Map<string, TranslationCacheEntry>>();
  private readonly loadedLangs = new Set<string>();
  private readonly dirtyLangs = new Set<string>();
  private readonly futureVersionLangs = new Set<string>();
  private readonly writeQueues = new Map<string, Promise<unknown>>();
  private quarantineSequence = 0;

  constructor(options: FileTranslationCacheOptions) {
    this.translationsDir = options.translationsDir;
    this.maxEntriesPerLang =
      typeof options.maxEntriesPerLang === 'number' &&
      Number.isFinite(options.maxEntriesPerLang) &&
      options.maxEntriesPerLang >= 1
        ? Math.trunc(options.maxEntriesPerLang)
        : DEFAULT_MAX_CACHE_ENTRIES_PER_LANG;
    this.fsImpl = options.fileSystem ?? createNodeTranslationCacheFs();
    this.logger = options.logger ?? NOOP_LOGGER;
    this.sanitizeErrorMessage = options.sanitizeErrorMessage;
    this.nowProvider = options.nowProvider ?? Date.now;
  }

  private sanitize(msg: string): string {
    return this.sanitizeErrorMessage ? this.sanitizeErrorMessage(msg) : msg;
  }

  private normalizeLang(lang = 'en'): string {
    const clean = (lang || 'en').replace(/[^a-zA-Z0-9_-]/g, '') || 'en';
    return DANGEROUS_KEYS.has(clean) ? 'en' : clean;
  }

  private getFilePath(cleanLang: string): string {
    return path.join(this.translationsDir, `save_editor_translations_${cleanLang}.json`);
  }

  private enqueueLang<T>(cleanLang: string, task: () => Promise<T>): Promise<T> {
    const prev = this.writeQueues.get(cleanLang) ?? Promise.resolve();
    const current = prev.catch(() => {}).then(task);
    this.writeQueues.set(cleanLang, current);
    return current.finally(() => {
      if (this.writeQueues.get(cleanLang) === current) {
        this.writeQueues.delete(cleanLang);
      }
    });
  }

  private evictIfNeeded(map: Map<string, TranslationCacheEntry>): void {
    while (map.size > this.maxEntriesPerLang) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
  }

  private async quarantineFile(filePath: string, reason: string, errorMessage?: string): Promise<void> {
    const corruptPath = `${filePath}.corrupt.${this.nowProvider()}.${++this.quarantineSequence}`;
    this.logger.warn(`[SAVE-EDITOR] ${reason}:`, {
      path: this.sanitize(filePath),
      corruptPath: this.sanitize(corruptPath),
      ...(errorMessage ? { error: this.sanitize(errorMessage) } : {}),
    });
    await this.fsImpl.rename(filePath, corruptPath).catch((quarantineErr: unknown) => {
      const msg = quarantineErr instanceof Error ? quarantineErr.message : String(quarantineErr);
      this.logger.warn('[SAVE-EDITOR] Failed to quarantine malformed translation file:', {
        path: this.sanitize(filePath),
        error: this.sanitize(msg),
      });
    });
  }

  private async writeV2Disk(cleanLang: string, map: Map<string, TranslationCacheEntry>): Promise<void> {
    const filePath = this.getFilePath(cleanLang);
    const now = this.nowProvider;

    await this.fsImpl.mkdir(path.dirname(filePath), { recursive: true });

    const entriesObj: Record<string, TranslationCacheEntry> = Object.create(null);
    for (const [k, entry] of map.entries()) {
      if (DANGEROUS_KEYS.has(k)) continue;
      if (typeof entry?.v === 'string') {
        entriesObj[k] = { v: entry.v, t: entry.t };
      }
    }

    const payload = JSON.stringify({ schemaVersion: CURRENT_SCHEMA_VERSION, entries: entriesObj }, null, 2);
    const tempPath = `${filePath}.tmp.${now()}_${process.pid}_${crypto.randomBytes(6).toString('hex')}`;
    let handle: ITranslationCacheWriteHandle | null = null;

    try {
      try {
        handle = await this.fsImpl.openWrite(tempPath, 'w');
        await handle.writeFile(payload, 'utf-8');
        if (typeof handle.sync === 'function') {
          await handle.sync();
        }
      } finally {
        if (handle) {
          await handle.close().catch(() => {});
          handle = null;
        }
      }

      await this.fsImpl.rename(tempPath, filePath);
    } catch (err) {
      await this.fsImpl.unlink(tempPath).catch(() => {});
      throw err;
    }
  }

  private async ensureLoaded(cleanLang: string): Promise<void> {
    if (this.loadedLangs.has(cleanLang)) {
      return;
    }
    this.loadedLangs.add(cleanLang);

    const filePath = this.getFilePath(cleanLang);
    const legacyPath = path.join(this.translationsDir, 'save_editor_translations.json');

    if (cleanLang === 'en' && !(await this.fsImpl.exists(filePath)) && (await this.fsImpl.exists(legacyPath))) {
      try {
        await this.fsImpl.mkdir(path.dirname(filePath), { recursive: true });
        await this.fsImpl.rename(legacyPath, filePath);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn('[SAVE-EDITOR] Failed to migrate legacy translations:', {
          legacyPath: this.sanitize(legacyPath),
          error: this.sanitize(msg),
        });
      }
    }

    let raw: string;
    try {
      raw = await this.fsImpl.readFile(filePath, 'utf-8');
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') {
        this.entriesByLang.set(cleanLang, new Map());
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn('[SAVE-EDITOR] Failed to read translation file:', {
        path: this.sanitize(filePath),
        error: this.sanitize(msg),
      });
      this.entriesByLang.set(cleanLang, new Map());
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (parseErr: unknown) {
      const msg = parseErr instanceof Error ? parseErr.message : String(parseErr);
      await this.quarantineFile(filePath, 'Quarantining malformed translation JSON', msg);
      this.entriesByLang.set(cleanLang, new Map());
      return;
    }

    if (!isPlainObject(parsed)) {
      await this.quarantineFile(filePath, 'Quarantining invalid translation root payload');
      this.entriesByLang.set(cleanLang, new Map());
      return;
    }

    const map = new Map<string, TranslationCacheEntry>();
    let needsMigrationPersist = false;
    const ts = this.nowProvider();

    if (!('schemaVersion' in parsed)) {
      for (const [k, v] of Object.entries(parsed)) {
        if (DANGEROUS_KEYS.has(k)) continue;
        if (typeof v === 'string' && k !== v) {
          map.set(k, { v, t: ts });
        }
      }
      this.evictIfNeeded(map);
      needsMigrationPersist = true;
    } else {
      const version = parsed.schemaVersion;
      if (typeof version === 'number' && version > CURRENT_SCHEMA_VERSION) {
        this.futureVersionLangs.add(cleanLang);
        this.entriesByLang.set(cleanLang, new Map());
        return;
      }

      if (version === 1) {
        if (!isPlainObject(parsed.translations)) {
          await this.quarantineFile(filePath, 'Quarantining corrupted schemaVersion=1 translation payload');
          this.entriesByLang.set(cleanLang, new Map());
          return;
        }
        for (const [k, v] of Object.entries(parsed.translations)) {
          if (DANGEROUS_KEYS.has(k)) continue;
          if (typeof v === 'string' && k !== v) {
            map.set(k, { v, t: ts });
          }
        }
        this.evictIfNeeded(map);
        needsMigrationPersist = true;
      } else if (version === 2) {
        if (!isPlainObject(parsed.entries)) {
          await this.quarantineFile(filePath, 'Quarantining corrupted schemaVersion=2 translation payload');
          this.entriesByLang.set(cleanLang, new Map());
          return;
        }
        const loadedEntries: Array<[string, TranslationCacheEntry]> = [];
        for (const [k, rawEntry] of Object.entries(parsed.entries)) {
          if (DANGEROUS_KEYS.has(k)) continue;
          if (!isPlainObject(rawEntry)) continue;
          if (typeof rawEntry.v !== 'string') continue;
          if (isSuspiciousIdentityTranslation(k, rawEntry.v, cleanLang)) {
            needsMigrationPersist = true;
            continue;
          }
          const entryTs = typeof rawEntry.t === 'number' && Number.isFinite(rawEntry.t) ? rawEntry.t : ts;
          loadedEntries.push([k, { v: rawEntry.v, t: entryTs }]);
        }
        loadedEntries.sort((a, b) => a[1].t - b[1].t);
        for (const [k, entry] of loadedEntries) {
          map.set(k, entry);
        }
        this.evictIfNeeded(map);
      } else {
        await this.quarantineFile(filePath, 'Quarantining unsupported schemaVersion translation payload');
        this.entriesByLang.set(cleanLang, new Map());
        return;
      }
    }

    this.entriesByLang.set(cleanLang, map);

    if (needsMigrationPersist) {
      try {
        await this.writeV2Disk(cleanLang, map);
      } catch (persistErr: unknown) {
        const msg = persistErr instanceof Error ? persistErr.message : String(persistErr);
        this.logger.warn('[SAVE-EDITOR] Non-fatal failure persisting migrated translations:', {
          path: this.sanitize(filePath),
          error: this.sanitize(msg),
        });
      }
    }
  }

  getMany(targetLang: string, keys: readonly string[]): Promise<Map<string, string>> {
    const cleanLang = this.normalizeLang(targetLang);
    return this.enqueueLang(cleanLang, async () => {
      await this.ensureLoaded(cleanLang);
      const map = this.entriesByLang.get(cleanLang)!;
      const result = new Map<string, string>();
      const ts = this.nowProvider();

      for (const key of keys) {
        if (DANGEROUS_KEYS.has(key)) continue;
        const entry = map.get(key);
        if (entry !== undefined) {
          map.delete(key);
          map.set(key, { v: entry.v, t: ts });
          result.set(key, entry.v);
        }
      }
      return result;
    });
  }

  setMany(targetLang: string, entries: ReadonlyMap<string, string> | Record<string, string>): Promise<void> {
    const cleanLang = this.normalizeLang(targetLang);
    return this.enqueueLang(cleanLang, async () => {
      await this.ensureLoaded(cleanLang);
      if (this.futureVersionLangs.has(cleanLang)) {
        return;
      }
      const map = this.entriesByLang.get(cleanLang)!;
      const ts = this.nowProvider();
      let mutated = false;

      const iterable: Iterable<[string, string]> =
        entries instanceof Map ? entries.entries() : Object.entries(entries as Record<string, string>);

      for (const [k, v] of iterable) {
        if (DANGEROUS_KEYS.has(k)) continue;
        if (typeof v !== 'string') continue;
        if (isSuspiciousIdentityTranslation(k, v, cleanLang)) continue;
        map.delete(k);
        map.set(k, { v, t: ts });
        mutated = true;
      }

      this.evictIfNeeded(map);
      if (mutated) {
        this.dirtyLangs.add(cleanLang);
      }
    });
  }

  deleteMany(lang: string, keys: readonly string[]): Promise<void> {
    const cleanLang = this.normalizeLang(lang);
    return this.enqueueLang(cleanLang, async () => {
      await this.ensureLoaded(cleanLang);
      if (this.futureVersionLangs.has(cleanLang)) {
        return;
      }
      const map = this.entriesByLang.get(cleanLang)!;
      let mutated = false;
      for (const k of keys) {
        if (DANGEROUS_KEYS.has(k)) continue;
        if (map.delete(k)) {
          mutated = true;
        }
      }
      if (mutated) {
        this.dirtyLangs.add(cleanLang);
      }
    });
  }

  getAll(lang = 'en'): Promise<Record<string, string>> {
    const cleanLang = this.normalizeLang(lang);
    return this.enqueueLang(cleanLang, async () => {
      await this.ensureLoaded(cleanLang);
      const map = this.entriesByLang.get(cleanLang)!;
      const out: Record<string, string> = {};
      for (const [k, entry] of map.entries()) {
        if (DANGEROUS_KEYS.has(k)) continue;
        out[k] = entry.v;
      }
      return out;
    });
  }

  async flush(lang?: string): Promise<TranslationCacheFlushResult> {
    if (lang === undefined) {
      const langs = [...this.dirtyLangs];
      const results = await Promise.all(
        langs.map(async (cleanLang) => ({
          cleanLang,
          res: await this.flush(cleanLang),
        }))
      );
      const errors: string[] = [];
      for (const { cleanLang, res } of results) {
        if (!res.ok) {
          errors.push(`${cleanLang}: ${res.error ?? 'FLUSH_FAILED'}`);
        }
      }
      if (errors.length > 0) {
        return { ok: false, error: errors.join('; ') };
      }
      return { ok: true };
    }

    const cleanLang = this.normalizeLang(lang);
    return this.enqueueLang(cleanLang, async () => {
      await this.ensureLoaded(cleanLang);
      if (this.futureVersionLangs.has(cleanLang)) {
        return { ok: false, error: 'FUTURE_SCHEMA_VERSION' };
      }
      if (!this.dirtyLangs.has(cleanLang)) {
        return { ok: true };
      }

      const filePath = this.getFilePath(cleanLang);
      const map = this.entriesByLang.get(cleanLang) ?? new Map<string, TranslationCacheEntry>();

      try {
        await this.writeV2Disk(cleanLang, map);
        this.dirtyLangs.delete(cleanLang);
        return { ok: true };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error('[SAVE-EDITOR] Error writing translations:', {
          path: this.sanitize(filePath),
          error: this.sanitize(msg),
        });
        return { ok: false, error: this.sanitize(msg) };
      }
    });
  }

  async flushAll(): Promise<void> {
    await this.flush();
  }

  private async discoverLanguagesOnDisk(): Promise<string[]> {
    let fileNames: string[];
    try {
      fileNames = await this.fsImpl.readdir(this.translationsDir);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') {
        return [];
      }
      throw err;
    }

    const langs = new Set<string>();
    for (const fileName of fileNames) {
      if (fileName === 'save_editor_translations.json') {
        langs.add('en');
        continue;
      }
      const match = LANG_FILE_PATTERN.exec(fileName);
      if (match && match[1] && !DANGEROUS_KEYS.has(match[1])) {
        langs.add(match[1]);
      }
    }
    return [...langs];
  }

  private collectKnownLanguages(diskLangs: readonly string[]): string[] {
    const langs = new Set<string>();
    for (const k of this.entriesByLang.keys()) {
      if (!DANGEROUS_KEYS.has(k)) langs.add(k);
    }
    for (const k of this.loadedLangs) {
      if (!DANGEROUS_KEYS.has(k)) langs.add(k);
    }
    for (const k of this.dirtyLangs) {
      if (!DANGEROUS_KEYS.has(k)) langs.add(k);
    }
    for (const k of this.futureVersionLangs) {
      if (!DANGEROUS_KEYS.has(k)) langs.add(k);
    }
    for (const k of diskLangs) {
      if (!DANGEROUS_KEYS.has(k)) langs.add(k);
    }
    return [...langs];
  }

  async getStats(lang?: string): Promise<TranslationCacheStats> {
    const targetLangs =
      lang !== undefined
        ? [this.normalizeLang(lang)]
        : this.collectKnownLanguages(await this.discoverLanguagesOnDisk());

    const languages: Record<string, TranslationCacheLanguageStats> = {};
    let totalEntries = 0;
    let totalBytes = 0;

    await Promise.all(
      targetLangs.map((cleanLang) =>
        this.enqueueLang(cleanLang, async () => {
          await this.ensureLoaded(cleanLang);
          const entries = this.entriesByLang.get(cleanLang)?.size ?? 0;
          let bytes = 0;
          try {
            const st = await this.fsImpl.stat(this.getFilePath(cleanLang));
            bytes = typeof st.size === 'number' ? st.size : 0;
          } catch (err: unknown) {
            const code = (err as NodeJS.ErrnoException | null)?.code;
            if (code !== 'ENOENT') {
              throw err;
            }
          }
          languages[cleanLang] = { entries, bytes };
          totalEntries += entries;
          totalBytes += bytes;
        })
      )
    );

    return { totalEntries, totalBytes, languages };
  }

  async clearCache(lang?: string): Promise<void> {
    const targetLangs =
      lang !== undefined
        ? [this.normalizeLang(lang)]
        : this.collectKnownLanguages(await this.discoverLanguagesOnDisk());

    await Promise.all(
      targetLangs.map((cleanLang) =>
        this.enqueueLang(cleanLang, async () => {
          this.entriesByLang.delete(cleanLang);
          this.loadedLangs.delete(cleanLang);
          this.dirtyLangs.delete(cleanLang);
          this.futureVersionLangs.delete(cleanLang);

          await this.fsImpl.unlink(this.getFilePath(cleanLang)).catch((err: unknown) => {
            const code = (err as NodeJS.ErrnoException | null)?.code;
            if (code !== 'ENOENT') throw err;
          });

          if (cleanLang === 'en') {
            const legacyPath = path.join(this.translationsDir, 'save_editor_translations.json');
            await this.fsImpl.unlink(legacyPath).catch((err: unknown) => {
              const code = (err as NodeJS.ErrnoException | null)?.code;
              if (code !== 'ENOENT') throw err;
            });
          }
        })
      )
    );
  }
}
