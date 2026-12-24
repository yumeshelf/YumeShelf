/// <reference types="node" />
import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { safeLog } from '../save-codecs/safe-log.js';
import { safeJsonParse } from '../save-codecs/sanitize.js';
import { isStrictlyContained } from '../save-resolvers/path-utils.js';
import type { EngineLogger, IWritableFileHandle, IWritableFileSystem } from '../types.js';

export interface MappingEntry {
  name: string;
  offset: number;
  dataType: string;
}

export interface MappingFilePayload {
  schemaVersion: number;
  variables: MappingEntry[];
}

export interface SaveMappingLoaderOptions {
  readonly fileSystem: IWritableFileSystem;
  readonly customMappingDir: string;
  readonly nowProvider?: () => number;
  readonly logger?: EngineLogger;
}

const NOOP_LOGGER: EngineLogger = {};
const MAX_MAPPING_ENTRIES = 5000;
const SAFE_FILENAME_REGEX =
  /^(?!(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\..*)?$)[^\\/:*?"<>|\x00-\x1f]+(?<![. ])$/i;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ALLOWED_DATA_TYPES = new Set([
  'int32',
  'int16',
  'int8',
  'uint32',
  'uint16',
  'uint8',
  'float32',
  'float64',
  'string',
  'boolean',
]);

const mappingMutexes = new Map<string, Promise<void>>();

function sanitizeMappingEntries(raw: unknown): MappingEntry[] {
  if (!raw || typeof raw !== 'object') return [];
  const rec = raw as Record<string, unknown>;
  const entries: unknown[] = Array.isArray(rec.variables)
    ? rec.variables
    : Array.isArray(raw)
      ? (raw as unknown[])
      : [];

  const sanitized: MappingEntry[] = [];
  for (const item of entries.slice(0, MAX_MAPPING_ENTRIES)) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const rawName = typeof entry.name === 'string' ? entry.name.trim().normalize('NFC') : '';
    if (!rawName || DANGEROUS_KEYS.has(rawName)) continue;

    const offset =
      typeof entry.offset === 'number' && Number.isFinite(entry.offset) && entry.offset >= 0
        ? Math.trunc(entry.offset)
        : null;
    if (offset === null) continue;

    const rawType = typeof entry.dataType === 'string' ? entry.dataType.toLowerCase().trim() : 'int32';
    const dataType = ALLOWED_DATA_TYPES.has(rawType) ? rawType : 'int32';

    sanitized.push({ name: rawName, offset, dataType });
  }
  return sanitized;
}

function getErrnoCode(err: unknown): string | undefined {
  return err && typeof err === 'object' && 'code' in err
    ? typeof (err as NodeJS.ErrnoException).code === 'string'
      ? (err as NodeJS.ErrnoException).code
      : undefined
    : undefined;
}

async function withMappingMutex<T>(mappingPath: string, run: () => Promise<T>): Promise<T> {
  const lockKey = path.resolve(mappingPath).normalize('NFC');
  const prev = mappingMutexes.get(lockKey) ?? Promise.resolve();
  let result!: T;
  const currentPromise = prev
    .catch(() => {})
    .then(async () => {
      result = await run();
    });
  mappingMutexes.set(lockKey, currentPromise);
  try {
    await currentPromise;
    return result;
  } finally {
    if (mappingMutexes.get(lockKey) === currentPromise) {
      mappingMutexes.delete(lockKey);
    }
  }
}

export class SaveMappingLoader {
  readonly gameId: string;
  readonly mappingDir: string;
  readonly mappingPath: string;
  mappings: MappingFilePayload = { schemaVersion: 1, variables: [] };
  isReadOnlyFutureVersion = false;

  private readonly fileSystem: IWritableFileSystem;
  private readonly nowProvider: () => number;
  private readonly logger: EngineLogger;

  constructor(gameId: string, options: SaveMappingLoaderOptions) {
    const normalizedId = typeof gameId === 'string' ? gameId.trim().normalize('NFC') : '';
    if (!normalizedId) {
      throw new Error('SaveMappingLoader requires a non-empty gameId');
    }
    if (!options?.customMappingDir || typeof options.customMappingDir !== 'string' || !options.customMappingDir.trim()) {
      throw new Error('SaveMappingLoader requires a non-empty customMappingDir');
    }
    this.gameId = normalizedId;
    this.fileSystem = options.fileSystem;
    this.mappingDir = options.customMappingDir;
    this.nowProvider = options.nowProvider ?? Date.now;
    this.logger = options.logger ?? NOOP_LOGGER;

    const hash = crypto.createHash('sha256').update(this.gameId).digest('hex');
    this.mappingPath = path.join(this.mappingDir, `${hash}.json`);
  }

  async load(): Promise<MappingFilePayload> {
    this.isReadOnlyFutureVersion = false;

    return withMappingMutex(this.mappingPath, async () => {
      if (!(await this.fileSystem.exists(this.mappingDir))) {
        await this.fileSystem.mkdir(this.mappingDir, { recursive: true });
      }

      // Phase 1: Backward-compatible legacy migration
      const isSafeLegacyName = SAFE_FILENAME_REGEX.test(this.gameId);
      const resolvedMappingDir = path.resolve(this.mappingDir);
      const resolvedLegacyPath = path.resolve(this.mappingDir, `${this.gameId}.json`);
      const isContained = isStrictlyContained(
        resolvedLegacyPath,
        resolvedMappingDir,
        [],
        process.platform === 'linux'
      );

      if (isSafeLegacyName && isContained && (await this.fileSystem.exists(resolvedLegacyPath))) {
        try {
          let legacyRaw: string | null = null;
          try {
            const raw = await this.fileSystem.readFile(resolvedLegacyPath, 'utf-8');
            legacyRaw = typeof raw === 'string' ? raw : raw.toString('utf-8');
          } catch (readErr: unknown) {
            if (getErrnoCode(readErr) !== 'ENOENT') {
              throw readErr;
            }
          }

          if (legacyRaw !== null) {
            const parsed = safeJsonParse(legacyRaw);
            const sanitizedEntries = sanitizeMappingEntries(parsed);

            // Modern mapping preservation invariant: DO NOT overwrite modern file if already present on disk
            if (!(await this.fileSystem.exists(this.mappingPath))) {
              const tmpPath = `${this.mappingPath}.tmp.${this.nowProvider()}_${process.pid}_${crypto.randomBytes(6).toString('hex')}`;
              let handle: IWritableFileHandle | null = null;
              try {
                handle = await this.fileSystem.openWrite(tmpPath, 'w');
                await handle.writeFile(
                  JSON.stringify({ schemaVersion: 1, variables: sanitizedEntries }, null, 2),
                  'utf-8'
                );
                await handle.sync();
                const openHandle = handle;
                handle = null;
                await openHandle.close();
                await this.fileSystem.rename(tmpPath, this.mappingPath);
              } catch (err) {
                if (handle !== null) {
                  const openHandle = handle;
                  handle = null;
                  await openHandle.close().catch(() => {});
                }
                if (typeof this.fileSystem.chmod === 'function') {
                  await this.fileSystem.chmod(tmpPath, 0o644).catch(() => {});
                }
                await this.fileSystem.unlink(tmpPath).catch(() => {});
                throw err;
              }
            }

            try {
              await this.fileSystem.rename(resolvedLegacyPath, `${resolvedLegacyPath}.migrated`);
            } catch (renameErr: unknown) {
              if (getErrnoCode(renameErr) !== 'ENOENT') {
                throw renameErr;
              }
            }
          }
        } catch (err: unknown) {
          safeLog(this.logger, 'warn', '[SaveMappingLoader] Legacy mapping migration skipped:', {
            gameId: this.gameId,
            error: err,
          });
        }
      }

      // Phase 2: Steady-state read
      if (!(await this.fileSystem.exists(this.mappingPath))) {
        this.mappings = { schemaVersion: 1, variables: [] };
        return this.mappings;
      }

      let rawContent: string;
      try {
        const raw = await this.fileSystem.readFile(this.mappingPath, 'utf-8');
        rawContent = typeof raw === 'string' ? raw : raw.toString('utf-8');
      } catch (readErr: unknown) {
        // Transient read errors (e.g. EBUSY/EACCES) preserve existing file intact without quarantine
        safeLog(
          this.logger,
          'warn',
          '[SaveMappingLoader] Failed to read mapping file (preserving existing file):',
          {
            path: this.mappingPath,
            error: readErr,
          }
        );
        this.mappings = { schemaVersion: 1, variables: [] };
        return this.mappings;
      }

      try {
        const parsed = safeJsonParse(rawContent);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Malformed mapping payload: expected JSON object');
        }

        const version = (parsed as Record<string, unknown>).schemaVersion;
        if (typeof version === 'number' && version > 1) {
          this.isReadOnlyFutureVersion = true;
          this.mappings = {
            schemaVersion: version,
            variables: sanitizeMappingEntries(parsed),
          };
          return this.mappings;
        }

        this.mappings = {
          schemaVersion: 1,
          variables: sanitizeMappingEntries(parsed),
        };
        return this.mappings;
      } catch (parseErr: unknown) {
        const corruptPath = `${this.mappingPath}.corrupt.${this.nowProvider()}`;
        safeLog(this.logger, 'warn', '[SaveMappingLoader] Quarantining malformed mapping file:', {
          path: this.mappingPath,
          corruptPath,
          error: parseErr,
        });
        try {
          await this.fileSystem.rename(this.mappingPath, corruptPath);
        } catch (quarantineErr: unknown) {
          if (getErrnoCode(quarantineErr) !== 'ENOENT') {
            safeLog(
              this.logger,
              'warn',
              '[SaveMappingLoader] Failed to quarantine malformed mapping file:',
              {
                path: this.mappingPath,
                error: quarantineErr,
              }
            );
          }
        }
        this.mappings = { schemaVersion: 1, variables: [] };
        return this.mappings;
      }
    });
  }
}
