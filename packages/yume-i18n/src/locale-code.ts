import { I18nError } from './errors.ts';

export type LanguageCode = string & { readonly __brand: 'LanguageCode' };
export type LocaleStringsRecord = Readonly<Record<string, unknown>>;

export const MAX_LANGUAGE_CODE_LENGTH = 64;
export const MAX_NORMALIZED_LOCALE_DISPLAY_LENGTH = 256;

const LANGUAGE_CODE_RE = /^[a-z0-9]{2,8}(?:-[a-z0-9]{1,12})*$/;
const WINDOWS_RESERVED_BASENAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/;
const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isSafeRecordKey(key: unknown): key is string {
  return typeof key === 'string' && key.length > 0 && !FORBIDDEN_RECORD_KEYS.has(key);
}

/**
 * Display/alias-lookup only. NEVER use for filesystem paths, manifest validation, or IPC writes.
 */
export function normalizeLanguageCode(raw: string): string {
  if (typeof raw !== 'string' || raw.length > MAX_NORMALIZED_LOCALE_DISPLAY_LENGTH) {
    return '';
  }
  return raw.trim().normalize('NFC').replaceAll('_', '-').toLowerCase();
}

export function parseLanguageCode(raw: unknown): LanguageCode {
  if (typeof raw !== 'string') {
    throw new I18nError('INVALID_LANGUAGE_CODE', 'Language code must be a string.');
  }
  if (raw.length > MAX_LANGUAGE_CODE_LENGTH) {
    throw new I18nError(
      'INVALID_LANGUAGE_CODE',
      `Language code exceeds maximum length of ${MAX_LANGUAGE_CODE_LENGTH} characters.`
    );
  }
  const normalized = raw.trim().normalize('NFC').replaceAll('_', '-').toLowerCase();
  if (
    normalized.length === 0 ||
    FORBIDDEN_RECORD_KEYS.has(normalized) ||
    WINDOWS_RESERVED_BASENAME_RE.test(normalized) ||
    !LANGUAGE_CODE_RE.test(normalized)
  ) {
    throw new I18nError('INVALID_LANGUAGE_CODE', 'Invalid language code.');
  }
  return normalized as LanguageCode;
}

export function matchLocaleCandidate<
  T extends { readonly code: string; readonly aliases?: readonly string[] }
>(locales: readonly T[], requestedCode: string): T | null {
  const normalizedRequested = normalizeLanguageCode(requestedCode);
  if (!normalizedRequested) {
    return null;
  }

  const codeMap = new Map<string, T>();
  const aliasMap = new Map<string, T>();

  for (const locale of locales) {
    const normalizedCode = normalizeLanguageCode(locale.code);
    if (normalizedCode && !codeMap.has(normalizedCode)) {
      codeMap.set(normalizedCode, locale);
    }
    if (locale.aliases) {
      for (const alias of locale.aliases) {
        const normalizedAlias = normalizeLanguageCode(alias);
        if (normalizedAlias && !aliasMap.has(normalizedAlias)) {
          aliasMap.set(normalizedAlias, locale);
        }
      }
    }
  }

  const exactMatch = codeMap.get(normalizedRequested) ?? aliasMap.get(normalizedRequested);
  if (exactMatch) {
    return exactMatch;
  }

  const baseSubtag = normalizedRequested.split('-')[0];
  if (baseSubtag && baseSubtag !== normalizedRequested) {
    return codeMap.get(baseSubtag) ?? aliasMap.get(baseSubtag) ?? null;
  }

  return null;
}

function applyLocaleEntries(
  target: Record<string, unknown>,
  source: LocaleStringsRecord,
  isOverride: boolean
): void {
  for (const [key, value] of Object.entries(source)) {
    if (!isSafeRecordKey(key)) {
      continue;
    }
    if (isOverride) {
      if (key === 'placeholders') {
        if (Array.isArray(value) && value.length > 0) {
          target[key] = value;
        }
        continue;
      }
      if (key === 'no_results') {
        if (typeof value === 'string' && value.length > 0) {
          target[key] = value;
        }
        continue;
      }
    }
    target[key] = value;
  }
}

export function mergeLocaleStrings(
  base: LocaleStringsRecord,
  ...overrides: readonly (LocaleStringsRecord | undefined)[]
): Record<string, unknown> {
  const acc: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  if (isPlainObject(base)) {
    applyLocaleEntries(acc, base, false);
  }
  for (const override of overrides) {
    if (override === undefined || !isPlainObject(override)) {
      continue;
    }
    applyLocaleEntries(acc, override, true);
  }
  return { ...acc };
}
