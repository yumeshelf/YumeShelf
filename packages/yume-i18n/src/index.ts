export { I18nError } from './errors.ts';
export type { I18nErrorCode, I18nErrorOptions } from './errors.ts';

export {
  MAX_LANGUAGE_CODE_LENGTH,
  MAX_NORMALIZED_LOCALE_DISPLAY_LENGTH,
  normalizeLanguageCode,
  parseLanguageCode,
  matchLocaleCandidate,
  mergeLocaleStrings,
  resolveLocaleStringsFromState,
} from './locale-code.ts';
export type {
  LanguageCode,
  LocaleCandidateInput,
  LocaleStateInput,
  LocaleStringsRecord,
} from './locale-code.ts';

export { InMemoryI18nFileSystem } from './vfs.ts';
export type {
  I18nDirEntry,
  I18nWriteFileOptions,
  II18nFileSystem,
} from './vfs.ts';

export { compareVersions } from './version.ts';

export { NOOP_LOGGER } from './types.ts';
export type {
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

export { LanguagePackManager } from './language-pack-manager.ts';
