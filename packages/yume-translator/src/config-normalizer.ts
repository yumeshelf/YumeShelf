import type { SaveEditorTranslationConfig, TranslationProviderId } from './types.js';

export const VALID_TRANSLATION_PROVIDERS: ReadonlySet<TranslationProviderId> = new Set<TranslationProviderId>([
  'google-gtx',
  'google-v2',
  'azure',
  'deepl',
  'openai',
  'bergamot',
]);

export const BERGAMOT_DEFAULT_IDLE_TIMEOUT_MS = 300_000;
export const BERGAMOT_MIN_IDLE_TIMEOUT_MS = 60_000;
export const BERGAMOT_MAX_IDLE_TIMEOUT_MS = 3_600_000;

export const BERGAMOT_DEFAULT_CONCURRENCY = 1;
export const BERGAMOT_MIN_CONCURRENCY = 1;
export const BERGAMOT_MAX_CONCURRENCY = 4;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeBergamotIdleTimeoutMs(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return BERGAMOT_DEFAULT_IDLE_TIMEOUT_MS;
  }
  return Math.min(
    BERGAMOT_MAX_IDLE_TIMEOUT_MS,
    Math.max(BERGAMOT_MIN_IDLE_TIMEOUT_MS, Math.trunc(value))
  );
}

export function normalizeBergamotConcurrency(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return BERGAMOT_DEFAULT_CONCURRENCY;
  }
  return Math.min(
    BERGAMOT_MAX_CONCURRENCY,
    Math.max(BERGAMOT_MIN_CONCURRENCY, Math.trunc(value))
  );
}

function sanitizeBoundedString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\r\n\t\x00-\x1f]/g, '').trim().slice(0, maxLen);
}

export function normalizeSaveEditorTranslationConfig(raw: unknown): SaveEditorTranslationConfig {
  if (!isPlainObject(raw)) {
    return { provider: 'google-v2' };
  }
  const rawProvider = typeof raw.provider === 'string' ? raw.provider.trim() : '';
  const provider: TranslationProviderId = VALID_TRANSLATION_PROVIDERS.has(rawProvider as TranslationProviderId)
    ? (rawProvider as TranslationProviderId)
    : 'google-v2';

  let azure: SaveEditorTranslationConfig['azure'] | undefined;
  if (isPlainObject(raw.azure)) {
    const region = sanitizeBoundedString(raw.azure.region, 64);
    const endpoint = sanitizeBoundedString(raw.azure.endpoint, 1024);
    azure = {
      region,
      ...(endpoint ? { endpoint } : {}),
    };
  }

  let deepl: SaveEditorTranslationConfig['deepl'] | undefined;
  if (isPlainObject(raw.deepl)) {
    const rawTier = raw.deepl.tier;
    const tier: 'auto' | 'free' | 'pro' =
      rawTier === 'free' || rawTier === 'pro' || rawTier === 'auto' ? rawTier : 'auto';
    const endpoint = sanitizeBoundedString(raw.deepl.endpoint, 1024);
    deepl = {
      tier,
      ...(endpoint ? { endpoint } : {}),
    };
  }

  let openai: SaveEditorTranslationConfig['openai'] | undefined;
  if (isPlainObject(raw.openai)) {
    const baseUrl = sanitizeBoundedString(raw.openai.baseUrl, 1024);
    const model = sanitizeBoundedString(raw.openai.model, 256);
    openai = { baseUrl, model };
  }

  let bergamot: SaveEditorTranslationConfig['bergamot'] | undefined;
  if (isPlainObject(raw.bergamot)) {
    bergamot = {
      idleTimeoutMs: normalizeBergamotIdleTimeoutMs(raw.bergamot.idleTimeoutMs),
      ...(raw.bergamot.concurrency !== undefined
        ? { concurrency: normalizeBergamotConcurrency(raw.bergamot.concurrency) }
        : {}),
    };
  }

  return {
    provider,
    ...(azure !== undefined ? { azure } : {}),
    ...(deepl !== undefined ? { deepl } : {}),
    ...(openai !== undefined ? { openai } : {}),
    ...(bergamot !== undefined ? { bergamot } : {}),
  };
}
