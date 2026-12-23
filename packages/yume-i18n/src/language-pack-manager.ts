import { I18nError } from './errors.ts';
import {
  isPlainObject,
  isSafeRecordKey,
  mergeLocaleStrings,
  parseLanguageCode,
} from './locale-code.ts';
import type { LanguageCode, LocaleStringsRecord } from './locale-code.ts';
import { NOOP_LOGGER, safeLog } from './types.ts';
import type {
  ApplyLanguagePackUpdatesResult,
  I18nLogger,
  LanguageManifest,
  LanguageManifestFetchResult,
  LanguagePack,
  LanguagePackManagerOptions,
  LanguagePackMeta,
  LanguagePackRequestOptions,
  LanguagePackSource,
  LanguagePackUpdateCandidate,
  LanguagePackUpdateFailure,
  LanguagePackUpdateSummary,
  LanguageState,
  ManifestPack,
} from './types.ts';
import { compareVersions as defaultCompareVersions } from './version.ts';
import { dirnameCrossPlatform } from './vfs.ts';
import type { I18nDirEntry, II18nFileSystem } from './vfs.ts';

const DEFAULT_REPO_URL =
  'https://github.com/yumeshelf/YumeShelf/blob/main/TRANSLATION.md';
const DEFAULT_MANIFEST_URL =
  'https://raw.githubusercontent.com/yumeshelf/YumeShelf/main/language-packs/manifest.json';
const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_PACK_BYTES = 4 * 1024 * 1024;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });

const LOCALE_REQUIRED_STRING_KEYS = [
  'title',
  'settings',
  'lang',
  'welcome',
  'welcome_desc',
  'placeholders',
] as const;

function getErrorCode(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && code.length > 0 ? code : undefined;
}

function sanitizeTimeoutMs(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function validateMaxBytes(
  value: number | undefined,
  defaultValue: number,
  name: string
): number {
  if (value !== undefined && (!Number.isFinite(value) || value <= 0)) {
    throw new RangeError(`${name} must be a positive finite number.`);
  }
  return value ?? defaultValue;
}

function hasUtf16Bom(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 2 &&
    ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))
  );
}

function hasJsonExtension(name: string): boolean {
  const lastDot = name.lastIndexOf('.');
  return lastDot > 0 && name.slice(lastDot).toLowerCase() === '.json';
}

function joinCrossPlatform(dirPath: string, fileName: string): string {
  const trimmedDir =
    dirPath.endsWith('/') || dirPath.endsWith('\\') ? dirPath.slice(0, -1) : dirPath;
  const sep = dirPath.includes('\\') && !dirPath.includes('/') ? '\\' : '/';
  if (trimmedDir === '') {
    return dirPath.startsWith('/') || dirPath.startsWith('\\')
      ? `${dirPath}${fileName}`
      : fileName;
  }
  return `${trimmedDir}${sep}${fileName}`;
}

function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((item) => String(item)).filter((item) => item.length > 0);
}

function copySafePlainObject(
  source: Record<string, unknown>,
  onDroppedKey?: (key: string) => void
): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const [key, value] of Object.entries(source)) {
    if (!isSafeRecordKey(key)) {
      onDroppedKey?.(key);
      continue;
    }
    out[key] = value;
  }
  return { ...out };
}

function decodeAndParseJsonBytes(
  bytes: Uint8Array,
  maxBytes: number,
  errorCode: 'INVALID_MANIFEST' | 'INVALID_PACK_PAYLOAD',
  label: string
): unknown {
  if (bytes.byteLength > maxBytes) {
    throw new I18nError(
      errorCode,
      `${label} payload (${bytes.byteLength} bytes) exceeds maximum allowed size of ${maxBytes} bytes.`
    );
  }
  if (hasUtf16Bom(bytes)) {
    throw new I18nError(errorCode, `${label} payload uses unsupported UTF-16 BOM encoding.`);
  }
  if (bytes.includes(0)) {
    throw new I18nError(errorCode, `${label} payload contains unexpected null byte.`);
  }
  let text: string;
  try {
    text = UTF8_FATAL_DECODER.decode(bytes);
  } catch (cause: unknown) {
    throw new I18nError(errorCode, `${label} payload is not valid UTF-8.`, { cause });
  }
  try {
    return JSON.parse(text);
  } catch (cause: unknown) {
    throw new I18nError(errorCode, `${label} payload is not valid JSON.`, { cause });
  }
}

function validateHttpsDownloadUrl(rawUrl: unknown, code: LanguageCode): string {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new I18nError(
      'INVALID_MANIFEST',
      `Manifest pack '${code}' is missing a valid HTTPS download URL.`
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new I18nError(
      'INVALID_MANIFEST',
      `Manifest pack '${code}' has an invalid download URL.`
    );
  }
  if (parsed.protocol !== 'https:') {
    throw new I18nError(
      'INVALID_MANIFEST',
      `Manifest pack '${code}' download URL must use HTTPS.`
    );
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new I18nError(
      'INVALID_MANIFEST',
      `Manifest pack '${code}' download URL must not contain credentials.`
    );
  }
  return parsed.href;
}

function normalizeManifest(raw: unknown): LanguageManifest {
  if (!isPlainObject(raw)) {
    throw new I18nError('INVALID_MANIFEST', 'Manifest payload is not a JSON object.');
  }
  if (!Array.isArray(raw.packs)) {
    throw new I18nError('INVALID_MANIFEST', 'Manifest is missing the packs array.');
  }

  const packs: ManifestPack[] = raw.packs.map((entry: unknown, index: number) => {
    if (!isPlainObject(entry)) {
      throw new I18nError('INVALID_MANIFEST', `Manifest pack #${index + 1} is invalid.`);
    }
    let code: LanguageCode;
    try {
      code = parseLanguageCode(entry.code);
    } catch (cause: unknown) {
      if (cause instanceof I18nError && cause.code === 'INVALID_LANGUAGE_CODE') {
        throw new I18nError(
          'INVALID_MANIFEST',
          `Manifest pack #${index + 1} has an invalid language code.`,
          { cause }
        );
      }
      throw cause;
    }
    if (!entry.englishName || !entry.nativeName) {
      throw new I18nError('INVALID_MANIFEST', `Manifest pack '${code}' is missing names.`);
    }
    const downloadUrl = validateHttpsDownloadUrl(entry.downloadUrl, code);
    if (typeof entry.sha256 !== 'string') {
      throw new I18nError(
        'INVALID_MANIFEST',
        `Manifest pack '${code}' is missing a valid SHA-256 digest.`
      );
    }
    const sha256 = entry.sha256.trim().toLowerCase();
    if (!SHA256_HEX_RE.test(sha256)) {
      throw new I18nError(
        'INVALID_MANIFEST',
        `Manifest pack '${code}' has an invalid SHA-256 digest.`
      );
    }

    return {
      code,
      bcp47: entry.bcp47 ? String(entry.bcp47) : null,
      englishName: String(entry.englishName),
      nativeName: String(entry.nativeName),
      packVersion: String(entry.packVersion || entry.version || '1.0.0'),
      minAppVersion: entry.minAppVersion ? String(entry.minAppVersion) : null,
      reviewedForAppVersion: entry.reviewedForAppVersion
        ? String(entry.reviewedForAppVersion)
        : null,
      aliases: normalizeStringList(entry.aliases),
      keywords: normalizeStringList(entry.keywords),
      downloadUrl,
      sha256,
    };
  });

  return {
    schemaVersion: Number(raw.schemaVersion || 1),
    generatedAt: raw.generatedAt ? String(raw.generatedAt) : null,
    packs,
  };
}

export class LanguagePackManager {
  readonly repoUrl: string;
  readonly manifestUrl: string;

  private readonly appVersion: string;
  private readonly isDev: boolean;
  private readonly builtInLocalesDir: string;
  private readonly userLocalesDir: string;
  private readonly manifestCacheFile: string;
  private readonly localManifestFile: string | null;
  private readonly localLanguagePacksDir: string | null;
  private readonly defaultTimeoutMs: number;
  private readonly maxManifestBytes: number;
  private readonly maxPackBytes: number;
  private readonly fs: II18nFileSystem;
  private readonly downloadBytes: LanguagePackManagerOptions['downloadBytes'];
  private readonly sha256Hex: LanguagePackManagerOptions['sha256Hex'];
  private readonly isNetworkLikeError: (error: unknown) => boolean;
  private readonly compareVersions: (
    left: string | null | undefined,
    right: string | null | undefined
  ) => number;
  private readonly logger: I18nLogger;

  constructor(options: LanguagePackManagerOptions) {
    this.maxManifestBytes = validateMaxBytes(
      options.maxManifestBytes,
      DEFAULT_MAX_MANIFEST_BYTES,
      'maxManifestBytes'
    );
    this.maxPackBytes = validateMaxBytes(
      options.maxPackBytes,
      DEFAULT_MAX_PACK_BYTES,
      'maxPackBytes'
    );
    this.defaultTimeoutMs = sanitizeTimeoutMs(options.defaultTimeoutMs, DEFAULT_TIMEOUT_MS);

    this.appVersion = options.appVersion;
    this.isDev = Boolean(options.isDev);
    this.builtInLocalesDir = options.builtInLocalesDir;
    this.userLocalesDir = options.userLocalesDir;
    this.manifestCacheFile = options.manifestCacheFile;
    this.localManifestFile = options.localManifestFile ?? null;
    this.localLanguagePacksDir = options.localLanguagePacksDir ?? null;
    this.repoUrl = options.repoUrl ?? DEFAULT_REPO_URL;
    this.manifestUrl = options.manifestUrl ?? DEFAULT_MANIFEST_URL;
    this.fs = options.fs;
    this.downloadBytes = options.downloadBytes;
    this.sha256Hex = options.sha256Hex;
    this.isNetworkLikeError = options.isNetworkLikeError ?? (() => false);
    this.compareVersions = options.compareVersions ?? defaultCompareVersions;
    this.logger = options.logger ?? NOOP_LOGGER;
  }

  private normalizeLocalePack(
    raw: unknown,
    options: { readonly installed?: boolean; readonly builtIn?: boolean } = {}
  ): LanguagePack {
    const { installed = false, builtIn = false } = options;
    if (!isPlainObject(raw)) {
      throw new I18nError('INVALID_PACK_PAYLOAD', 'Locale pack is not a JSON object.');
    }

    let code: LanguageCode;
    try {
      code = parseLanguageCode(raw.code);
    } catch (cause: unknown) {
      if (cause instanceof I18nError && cause.code === 'INVALID_LANGUAGE_CODE') {
        throw new I18nError('INVALID_PACK_PAYLOAD', 'Locale pack has an invalid language code.', {
          cause,
        });
      }
      throw cause;
    }

    if (!raw.englishName || !raw.nativeName) {
      throw new I18nError('INVALID_PACK_PAYLOAD', 'Locale pack is missing language names.');
    }
    if (!isPlainObject(raw.strings)) {
      throw new I18nError('INVALID_PACK_PAYLOAD', 'Locale pack is missing the strings object.');
    }

    const droppedKeys: string[] = [];
    const safeStrings = copySafePlainObject(raw.strings, (key) => {
      droppedKeys.push(key);
    });
    if (droppedKeys.length > 0) {
      safeLog(this.logger, 'warn', 'Dropped unsafe keys from locale pack strings', () => ({
        code,
        droppedKeys,
      }));
    }

    const missingKeys = LOCALE_REQUIRED_STRING_KEYS.filter((key) => {
      if (!Object.hasOwn(safeStrings, key)) return true;
      if (key === 'placeholders') {
        return !Array.isArray(safeStrings.placeholders) || safeStrings.placeholders.length === 0;
      }
      const value = safeStrings[key];
      return typeof value !== 'string' || value.trim().length === 0;
    });
    if (missingKeys.length > 0) {
      throw new I18nError(
        'INVALID_PACK_PAYLOAD',
        `Locale pack is missing required keys: ${missingKeys.join(', ')}.`
      );
    }

    let source: LanguagePackSource = 'remote';
    if (builtIn) {
      source = 'built-in';
    } else if (installed) {
      source = 'downloaded';
    }

    return {
      code,
      bcp47: raw.bcp47 ? String(raw.bcp47) : null,
      englishName: String(raw.englishName),
      nativeName: String(raw.nativeName),
      packVersion: String(raw.packVersion || raw.version || '1.0.0'),
      minAppVersion: raw.minAppVersion ? String(raw.minAppVersion) : null,
      reviewedForAppVersion: raw.reviewedForAppVersion
        ? String(raw.reviewedForAppVersion)
        : null,
      aliases: normalizeStringList(raw.aliases),
      keywords: normalizeStringList(raw.keywords),
      source,
      strings: safeStrings,
    };
  }

  private async loadLocaleDirectory(
    dirPath: string,
    options: { readonly installed?: boolean; readonly builtIn?: boolean } = {}
  ): Promise<LanguagePack[]> {
    let entries: readonly I18nDirEntry[];
    try {
      entries = await this.fs.readdir(dirPath);
    } catch (error: unknown) {
      const errCode = getErrorCode(error);
      if (errCode !== 'ENOENT') {
        safeLog(this.logger, 'warn', 'Skipping unreadable locale directory', () => ({
          dir: dirPath,
          code: errCode,
          error,
        }));
      }
      return [];
    }

    const results: LanguagePack[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !hasJsonExtension(entry.name)) {
        continue;
      }
      const filePath = joinCrossPlatform(dirPath, entry.name);
      try {
        const content = await this.fs.readFile(filePath);
        const raw: unknown = JSON.parse(content);
        results.push(this.normalizeLocalePack(raw, options));
      } catch (error: unknown) {
        const errCode = getErrorCode(error);
        if (errCode !== 'ENOENT') {
          safeLog(this.logger, 'warn', 'Skipping invalid locale file', () => ({
            file: filePath,
            code: errCode,
            error,
          }));
        }
      }
    }
    return results;
  }

  private async readCachedLanguageManifest(): Promise<LanguageManifest | null> {
    try {
      const content = await this.fs.readFile(this.manifestCacheFile);
      const raw: unknown = JSON.parse(content);
      return normalizeManifest(raw);
    } catch (error: unknown) {
      const errCode = getErrorCode(error);
      if (errCode !== 'ENOENT') {
        safeLog(this.logger, 'warn', 'Ignoring invalid cached manifest', () => ({
          file: this.manifestCacheFile,
          code: errCode,
          error,
        }));
      }
      return null;
    }
  }

  async buildLanguageState(): Promise<LanguageState> {
    const builtInPacks = await this.loadLocaleDirectory(this.builtInLocalesDir, { builtIn: true });
    const installedPacks = await this.loadLocaleDirectory(this.userLocalesDir, { installed: true });
    const localPacks =
      this.isDev && this.localLanguagePacksDir
        ? await this.loadLocaleDirectory(this.localLanguagePacksDir, { installed: true })
        : [];
    const localPacksByCode = new Map(localPacks.map((pack) => [pack.code, pack]));
    const englishBase = builtInPacks.find((pack) => pack.code === 'en');
    const englishBaseStrings: LocaleStringsRecord = englishBase ? englishBase.strings : {};

    const localesAcc: Record<string, LocaleStringsRecord> = Object.create(
      null
    ) as Record<string, LocaleStringsRecord>;
    const seenCodes = new Set<string>();

    for (const pack of builtInPacks) {
      if (!isSafeRecordKey(pack.code)) {
        continue;
      }
      localesAcc[pack.code] = pack.strings;
      seenCodes.add(pack.code);
    }

    const installed: LanguagePackMeta[] = [];
    for (const pack of installedPacks) {
      if (!isSafeRecordKey(pack.code) || seenCodes.has(pack.code)) {
        continue;
      }
      const localOverlay =
        this.isDev && this.localLanguagePacksDir ? localPacksByCode.get(pack.code) : undefined;
      const mergedStrings = mergeLocaleStrings(
        englishBaseStrings,
        pack.strings,
        localOverlay ? localOverlay.strings : undefined
      );
      const { strings: _strings, ...meta } = pack;
      installed.push(meta);
      localesAcc[pack.code] = mergedStrings;
      seenCodes.add(pack.code);
    }

    return {
      repoUrl: this.repoUrl,
      manifestUrl: this.manifestUrl,
      appVersion: this.appVersion,
      builtIn: builtInPacks.map(({ strings: _strings, ...meta }) => meta),
      installed,
      locales: { ...localesAcc },
    };
  }

  async fetchLanguageManifest(
    options?: LanguagePackRequestOptions
  ): Promise<LanguageManifestFetchResult> {
    options?.signal?.throwIfAborted();

    if (this.isDev && this.localManifestFile) {
      const localManifestFile = this.localManifestFile;
      try {
        const content = await this.fs.readFile(localManifestFile);
        const raw: unknown = JSON.parse(content);
        const manifest = normalizeManifest(raw);
        options?.signal?.throwIfAborted();
        return { ok: true, offline: false, source: 'local', manifest, error: null };
      } catch (error: unknown) {
        if (options?.signal?.aborted) {
          throw error;
        }
        const errCode = getErrorCode(error);
        if (errCode !== 'ENOENT') {
          safeLog(this.logger, 'warn', 'Ignoring invalid local dev manifest', () => ({
            file: localManifestFile,
            code: errCode,
            error,
          }));
        }
      }
    }

    const effectiveTimeoutMs = sanitizeTimeoutMs(options?.timeoutMs, this.defaultTimeoutMs);
    let bytes: Uint8Array;
    try {
      options?.signal?.throwIfAborted();
      bytes = await this.downloadBytes(this.manifestUrl, {
        timeoutMs: effectiveTimeoutMs,
        signal: options?.signal,
        maxBytes: this.maxManifestBytes,
      });
    } catch (err: unknown) {
      if (err instanceof I18nError) throw err;
      if (options?.signal?.aborted) throw err;
      if (this.isNetworkLikeError(err)) {
        const cached = await this.readCachedLanguageManifest();
        options?.signal?.throwIfAborted();
        if (cached) {
          return {
            ok: true,
            offline: true,
            source: 'cache',
            manifest: cached,
            error: err instanceof Error ? err.message : String(err),
          };
        }
        throw new I18nError('NETWORK_ERROR', 'Unable to fetch language manifest while offline.', {
          cause: err,
          offline: true,
        });
      }
      throw new I18nError('NETWORK_ERROR', 'Unable to fetch language manifest.', {
        cause: err,
        offline: false,
      });
    }

    const raw = decodeAndParseJsonBytes(
      bytes,
      this.maxManifestBytes,
      'INVALID_MANIFEST',
      'Manifest'
    );
    const manifest = normalizeManifest(raw);
    options?.signal?.throwIfAborted();
    await this.fs.writeFileAtomic(this.manifestCacheFile, JSON.stringify(manifest, null, 2), {
      rootDir: dirnameCrossPlatform(this.manifestCacheFile),
      signal: options?.signal,
    });
    return { ok: true, offline: false, source: 'remote', manifest, error: null };
  }

  private async installLanguagePackFromManifestEntry(
    entry: ManifestPack,
    options?: LanguagePackRequestOptions
  ): Promise<LanguageCode> {
    const validatedCode = parseLanguageCode(entry?.code);
    const minVersion = entry.minAppVersion ?? null;
    if (minVersion && this.compareVersions(this.appVersion, minVersion) < 0) {
      throw new I18nError(
        'MIN_APP_VERSION_UNMET',
        `Language pack '${validatedCode}' requires YumeShelf ${minVersion} or newer.`
      );
    }

    const effectiveTimeoutMs = sanitizeTimeoutMs(options?.timeoutMs, this.defaultTimeoutMs);
    let bytes: Uint8Array | undefined;
    if (this.isDev && this.localLanguagePacksDir) {
      const localPackPath = joinCrossPlatform(this.localLanguagePacksDir, `${validatedCode}.json`);
      try {
        bytes = await this.fs.readFileBytes(localPackPath);
        options?.signal?.throwIfAborted();
      } catch (err: unknown) {
        if (options?.signal?.aborted) {
          throw err;
        }
        if (getErrorCode(err) !== 'ENOENT') {
          throw err;
        }
      }
    }

    if (!bytes) {
      try {
        options?.signal?.throwIfAborted();
        bytes = await this.downloadBytes(entry.downloadUrl, {
          timeoutMs: effectiveTimeoutMs,
          signal: options?.signal,
          maxBytes: this.maxPackBytes,
        });
      } catch (err: unknown) {
        if (err instanceof I18nError) {
          throw err;
        }
        if (options?.signal?.aborted) {
          throw err;
        }
        throw new I18nError(
          'NETWORK_ERROR',
          `Unable to download language pack '${validatedCode}'.`,
          {
            cause: err,
            offline: this.isNetworkLikeError(err),
          }
        );
      }
    }

    if (bytes.byteLength > this.maxPackBytes) {
      throw new I18nError(
        'INVALID_PACK_PAYLOAD',
        `Locale pack payload (${bytes.byteLength} bytes) exceeds maximum allowed size of ${this.maxPackBytes} bytes.`
      );
    }

    options?.signal?.throwIfAborted();
    const rawDigest = await this.sha256Hex(bytes);
    const digest = typeof rawDigest === 'string' ? rawDigest.trim().toLowerCase() : '';
    if (digest !== entry.sha256.toLowerCase()) {
      throw new I18nError(
        'CHECKSUM_MISMATCH',
        `Checksum verification failed for '${validatedCode}'.`
      );
    }

    const raw = decodeAndParseJsonBytes(
      bytes,
      this.maxPackBytes,
      'INVALID_PACK_PAYLOAD',
      'Locale pack'
    );
    const pack = this.normalizeLocalePack(raw, { installed: true });
    if (pack.code !== validatedCode) {
      throw new I18nError(
        'INVALID_PACK_PAYLOAD',
        `Downloaded pack code '${pack.code}' does not match '${validatedCode}'.`
      );
    }
    if (pack.minAppVersion && this.compareVersions(this.appVersion, pack.minAppVersion) < 0) {
      throw new I18nError(
        'MIN_APP_VERSION_UNMET',
        `Language pack '${validatedCode}' requires YumeShelf ${pack.minAppVersion} or newer.`
      );
    }

    const safeRawPack = copySafePlainObject(raw as Record<string, unknown>);
    safeRawPack.strings = { ...pack.strings };

    options?.signal?.throwIfAborted();
    const targetPath = joinCrossPlatform(this.userLocalesDir, `${validatedCode}.json`);
    await this.fs.writeFileAtomic(targetPath, JSON.stringify(safeRawPack, null, 2), {
      rootDir: this.userLocalesDir,
      signal: options?.signal,
    });
    return validatedCode;
  }

  async installLanguagePack(
    code: string,
    options?: LanguagePackRequestOptions
  ): Promise<{ installedCode: LanguageCode; state: LanguageState }> {
    const validatedCode = parseLanguageCode(code);
    const manifestResult = await this.fetchLanguageManifest(options);
    const entry = manifestResult.manifest.packs.find((pack) => pack.code === validatedCode);
    if (!entry) {
      throw new I18nError('PACK_NOT_FOUND', `Language pack '${validatedCode}' was not found.`);
    }

    const installedCode = await this.installLanguagePackFromManifestEntry(entry, options);
    const state = await this.buildLanguageState();
    return { installedCode, state };
  }

  async applyLanguagePackUpdates(
    candidates: readonly LanguagePackUpdateCandidate[],
    options?: LanguagePackRequestOptions
  ): Promise<ApplyLanguagePackUpdatesResult> {
    const installed: LanguagePackUpdateSummary[] = [];
    const failed: LanguagePackUpdateFailure[] = [];

    for (const candidate of candidates) {
      options?.signal?.throwIfAborted();
      try {
        await this.installLanguagePackFromManifestEntry(candidate.manifestEntry, options);
        installed.push(candidate.summary);
      } catch (err: unknown) {
        if (options?.signal?.aborted) {
          throw err;
        }
        if (!(err instanceof I18nError)) {
          const errCode = getErrorCode(err);
          safeLog(this.logger, 'warn', 'Unexpected error applying language pack update', () => ({
            code: candidate.manifestEntry.code,
            ...(errCode ? { errCode } : {}),
            error: err,
          }));
        }
        const { code: languageCode, ...summaryRest } = candidate.summary;
        failed.push({
          ...summaryRest,
          languageCode,
          code: err instanceof I18nError ? err.code : 'NETWORK_ERROR',
          offline:
            err instanceof I18nError ? Boolean(err.offline) : this.isNetworkLikeError(err),
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    options?.signal?.throwIfAborted();
    return {
      installed,
      failed,
      state: installed.length > 0 ? await this.buildLanguageState() : null,
    };
  }

  getLanguagePackUpdateCandidates(
    languageState: LanguageState | null | undefined,
    manifest: LanguageManifest | null | undefined
  ): LanguagePackUpdateCandidate[] {
    if (
      !languageState ||
      !Array.isArray(languageState.installed) ||
      !manifest ||
      !Array.isArray(manifest.packs)
    ) {
      return [];
    }

    const manifestByCode = new Map<string, ManifestPack>(
      manifest.packs.map((pack) => [pack.code, pack])
    );
    const candidates: LanguagePackUpdateCandidate[] = [];
    for (const installedPack of languageState.installed) {
      const manifestEntry = manifestByCode.get(installedPack.code);
      if (!manifestEntry) {
        continue;
      }
      if (
        manifestEntry.minAppVersion &&
        this.compareVersions(this.appVersion, manifestEntry.minAppVersion) < 0
      ) {
        continue;
      }
      if (this.compareVersions(manifestEntry.packVersion, installedPack.packVersion) <= 0) {
        continue;
      }
      candidates.push({
        manifestEntry,
        summary: {
          code: installedPack.code,
          englishName: manifestEntry.englishName,
          nativeName: manifestEntry.nativeName,
          currentPackVersion: installedPack.packVersion,
          nextPackVersion: manifestEntry.packVersion,
          minAppVersion: manifestEntry.minAppVersion,
          reviewedForAppVersion: manifestEntry.reviewedForAppVersion,
        },
      });
    }
    return candidates;
  }
}
