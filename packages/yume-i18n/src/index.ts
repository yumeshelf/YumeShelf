export { I18nError } from './errors.ts';
export type { I18nErrorCode, I18nErrorOptions } from './errors.ts';

export {
  MAX_LANGUAGE_CODE_LENGTH,
  MAX_NORMALIZED_LOCALE_DISPLAY_LENGTH,
  normalizeLanguageCode,
  parseLanguageCode,
  matchLocaleCandidate,
  mergeLocaleStrings,
} from './locale-code.ts';
export type { LanguageCode, LocaleStringsRecord } from './locale-code.ts';

export { InMemoryI18nFileSystem } from './vfs.ts';
export type {
  I18nDirEntry,
  I18nWriteFileOptions,
  II18nFileSystem,
} from './vfs.ts';
