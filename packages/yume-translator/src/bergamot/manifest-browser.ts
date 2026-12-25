export {
  BERGAMOT_MODEL_MANIFEST,
  getBergamotManifestEntry,
  normalizeLangPrimarySubtag,
  planBergamotRoute,
  type BergamotModelManifestEntry,
  type BergamotRoutePlan,
} from './model-manifest.js';

export interface LanguageAliasMeta {
  readonly code: string;
  readonly englishName: string;
  readonly nativeName: string;
  readonly aliases: readonly string[];
}

export const BERGAMOT_LANGUAGE_META: Readonly<Record<string, LanguageAliasMeta>> = {
  en: {
    code: 'en',
    englishName: 'English',
    nativeName: 'English',
    aliases: ['en', 'english'],
  },
  ja: {
    code: 'ja',
    englishName: 'Japanese',
    nativeName: '日本語',
    aliases: ['ja', 'jp', 'japanese', '日本語', 'nihongo'],
  },
  zh: {
    code: 'zh',
    englishName: 'Chinese',
    nativeName: '中文',
    aliases: ['zh', 'cn', 'chinese', '中文', '汉语', '漢語', 'mandarin'],
  },
  vi: {
    code: 'vi',
    englishName: 'Vietnamese',
    nativeName: 'Tiếng Việt',
    aliases: ['vi', 'vn', 'vietnamese', 'tiếng việt', 'tieng viet'],
  },
  ko: {
    code: 'ko',
    englishName: 'Korean',
    nativeName: '한국어',
    aliases: ['ko', 'kr', 'korean', '한국어', 'hangul'],
  },
  de: {
    code: 'de',
    englishName: 'German',
    nativeName: 'Deutsch',
    aliases: ['de', 'german', 'deutsch'],
  },
  fr: {
    code: 'fr',
    englishName: 'French',
    nativeName: 'Français',
    aliases: ['fr', 'french', 'français', 'francais'],
  },
  es: {
    code: 'es',
    englishName: 'Spanish',
    nativeName: 'Español',
    aliases: ['es', 'spanish', 'español', 'espanol'],
  },
  ru: {
    code: 'ru',
    englishName: 'Russian',
    nativeName: 'Русский',
    aliases: ['ru', 'russian', 'русский', 'russkiy'],
  },
  pt: {
    code: 'pt',
    englishName: 'Portuguese',
    nativeName: 'Português',
    aliases: ['pt', 'br', 'portuguese', 'português', 'portugues'],
  },
};

export const COMMON_CJK_PAIRS = ['ja-en', 'en-ja', 'zh-en', 'en-zh', 'ko-en', 'en-ko'] as const;

export function normalizeBergamotSearchToken(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}

export function getBergamotLanguageMeta(code: string): LanguageAliasMeta {
  const normalized = code.toLowerCase();
  const known = BERGAMOT_LANGUAGE_META[normalized];
  if (known) return known;
  return {
    code: normalized,
    englishName: normalized.toUpperCase(),
    nativeName: normalized.toUpperCase(),
    aliases: [normalized],
  };
}

export function matchesBergamotLanguageQuery(code: string, rawQuery: string): boolean {
  const needle = normalizeBergamotSearchToken(rawQuery);
  if (!needle) return true;
  const meta = getBergamotLanguageMeta(code);
  return meta.aliases.some((alias) => normalizeBergamotSearchToken(alias).includes(needle));
}

export function filterBergamotLanguages(languages: readonly string[], query: string): string[] {
  return languages.filter((code) => matchesBergamotLanguageQuery(code, query));
}

export function planMissingPresetPairIds(
  availablePairIds: ReadonlySet<string> | readonly string[],
  installedPairIds: ReadonlySet<string> | readonly string[],
  presetPairs: readonly string[] = COMMON_CJK_PAIRS
): string[] {
  const availableSet: ReadonlySet<string> =
    availablePairIds instanceof Set ? availablePairIds : new Set(availablePairIds);
  const installedSet: ReadonlySet<string> =
    installedPairIds instanceof Set ? installedPairIds : new Set(installedPairIds);
  const seen = new Set<string>();
  const missing: string[] = [];

  for (const pairId of presetPairs) {
    if (seen.has(pairId)) continue;
    seen.add(pairId);
    if (availableSet.has(pairId) && !installedSet.has(pairId)) {
      missing.push(pairId);
    }
  }

  return missing;
}

export interface BoundedConcurrencyQueueOptions {
  readonly concurrency?: number;
  readonly signal?: AbortSignal;
  readonly shouldStop?: () => boolean;
}

/**
 * Runs `worker` across `items` with bounded concurrency.
 *
 * Returns immediately without invoking `worker` when `items` is empty,
 * `options.signal` is already aborted, or `options.shouldStop()` returns `true`.
 * If a worker throws or rejects, the first error is captured (including falsy
 * values), sibling workers stop dequeuing new items, already-in-flight workers
 * settle via `Promise.all`, and the first error is rethrown once all settle.
 */
export async function runBoundedConcurrencyQueue<T>(
  items: readonly T[],
  worker: (item: T, index: number) => Promise<void>,
  options?: BoundedConcurrencyQueueOptions
): Promise<void> {
  if (
    items.length === 0 ||
    options?.signal?.aborted === true ||
    options?.shouldStop?.() === true
  ) {
    return;
  }

  const rawConcurrency = options?.concurrency ?? 2;
  const boundedConcurrency = Number.isFinite(rawConcurrency)
    ? Math.max(1, Math.trunc(rawConcurrency))
    : 2;
  const workerCount = Math.min(boundedConcurrency, items.length);

  const signal = options?.signal;
  let aborted = false;
  const onAbort = (): void => {
    aborted = true;
  };
  if (signal) {
    signal.addEventListener('abort', onAbort, { once: true });
  }

  let hasError = false;
  let firstError: unknown;
  let cursor = 0;

  const runWorker = async (): Promise<void> => {
    while (cursor < items.length) {
      if (aborted || signal?.aborted || hasError || options?.shouldStop?.()) {
        return;
      }
      const index = cursor++;
      try {
        await worker(items[index], index);
      } catch (err) {
        if (!hasError) {
          hasError = true;
          firstError = err;
        }
        return;
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  } finally {
    if (signal) {
      signal.removeEventListener('abort', onAbort);
    }
  }

  if (hasError) {
    throw firstError;
  }
}
