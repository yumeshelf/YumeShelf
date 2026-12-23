import type { I18nErrorCode } from './errors.ts';
import type { LanguageCode, LocaleStringsRecord } from './locale-code.ts';
import type { II18nFileSystem } from './vfs.ts';

export interface I18nLogger {
  debug?(message: string, meta?: Readonly<Record<string, unknown>>): void;
  info?(message: string, meta?: Readonly<Record<string, unknown>>): void;
  warn?(message: string, meta?: Readonly<Record<string, unknown>>): void;
  error?(message: string, meta?: Readonly<Record<string, unknown>>): void;
}

export const NOOP_LOGGER: I18nLogger = Object.freeze({});

export function safeLog(
  logger: I18nLogger | undefined,
  level: keyof I18nLogger,
  message: string,
  getMeta?: () => Readonly<Record<string, unknown>>
): void {
  if (!logger || logger === NOOP_LOGGER) return;
  const fn = logger[level];
  if (typeof fn !== 'function') return;
  try {
    const meta = getMeta ? getMeta() : undefined;
    fn.call(logger, message, meta);
  } catch {
    // Logger failures must never crash domain logic
  }
}

export type LanguagePackSource = 'built-in' | 'downloaded' | 'remote';

export interface LanguagePackMeta {
  readonly code: LanguageCode;
  readonly bcp47: string | null;
  readonly englishName: string;
  readonly nativeName: string;
  readonly packVersion: string;
  readonly minAppVersion: string | null;
  readonly reviewedForAppVersion: string | null;
  readonly aliases: readonly string[];
  readonly keywords: readonly string[];
  readonly source: LanguagePackSource;
}

export interface LanguagePack extends LanguagePackMeta {
  readonly strings: LocaleStringsRecord;
}

export interface ManifestPack {
  readonly code: LanguageCode;
  readonly bcp47: string | null;
  readonly englishName: string;
  readonly nativeName: string;
  readonly packVersion: string;
  readonly minAppVersion: string | null;
  readonly reviewedForAppVersion: string | null;
  readonly aliases: readonly string[];
  readonly keywords: readonly string[];
  readonly downloadUrl: string;
  readonly sha256: string;
}

export interface LanguageManifest {
  readonly schemaVersion: number;
  readonly generatedAt: string | null;
  readonly packs: readonly ManifestPack[];
}

export interface LanguageState {
  readonly repoUrl: string;
  readonly manifestUrl: string;
  readonly appVersion: string;
  readonly builtIn: readonly LanguagePackMeta[];
  readonly installed: readonly LanguagePackMeta[];
  readonly locales: Readonly<Record<string, LocaleStringsRecord>>;
}

export interface LanguagePackRequestOptions {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface LanguagePackManagerOptions {
  readonly appVersion: string;
  readonly isDev?: boolean;
  readonly builtInLocalesDir: string;
  readonly userLocalesDir: string;
  readonly manifestCacheFile: string;
  readonly localManifestFile?: string | null;
  readonly localLanguagePacksDir?: string | null;
  readonly repoUrl?: string;
  readonly manifestUrl?: string;
  readonly defaultTimeoutMs?: number;
  readonly maxManifestBytes?: number; // default 2 * 1024 * 1024; downloaded Uint8Array ceiling
  readonly maxPackBytes?: number; // default 4 * 1024 * 1024; downloaded Uint8Array ceiling
  readonly fs: II18nFileSystem;
  readonly downloadBytes: (
    url: string,
    options: { timeoutMs: number; signal?: AbortSignal; maxBytes?: number }
  ) => Promise<Uint8Array>;
  readonly sha256Hex: (bytes: Uint8Array) => Promise<string> | string;
  readonly isNetworkLikeError?: (error: unknown) => boolean; // defaults to () => false
  readonly compareVersions?: (
    left: string | null | undefined,
    right: string | null | undefined
  ) => number;
  readonly logger?: I18nLogger;
}

export interface LanguageManifestFetchResult {
  readonly ok: true;
  readonly offline: boolean;
  readonly source: 'local' | 'remote' | 'cache';
  readonly manifest: LanguageManifest;
  readonly error: string | null;
}

export interface LanguagePackUpdateSummary {
  readonly code: LanguageCode;
  readonly englishName: string;
  readonly nativeName: string;
  readonly currentPackVersion: string | null;
  readonly nextPackVersion: string | null;
  readonly minAppVersion: string | null;
  readonly reviewedForAppVersion: string | null;
}

export interface LanguagePackUpdateCandidate {
  readonly summary: LanguagePackUpdateSummary;
  readonly manifestEntry: ManifestPack;
}

export interface LanguagePackUpdateFailure extends Omit<LanguagePackUpdateSummary, 'code'> {
  readonly languageCode: LanguageCode;
  readonly code: I18nErrorCode;
  readonly offline: boolean;
  readonly error: string;
}

export interface ApplyLanguagePackUpdatesResult {
  readonly installed: LanguagePackUpdateSummary[];
  readonly failed: LanguagePackUpdateFailure[];
  readonly state: LanguageState | null;
}
