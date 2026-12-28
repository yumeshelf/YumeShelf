import { normalizeBergamotConcurrency } from './config-normalizer.js';
import { TranslationError, redactSecrets } from './errors.js';
import { createTranslationProvider } from './factory.js';
import { TranslationPipeline } from './pipeline.js';
import type {
  SaveEditorTranslationConfig,
  SecretProviderId,
  TranslationCacheStats,
  TranslationCacheWithStatsPort,
  TranslationLogger,
  TranslationProgressEvent,
  TranslationProvider,
  TranslationProviderSecrets,
  TranslationSecretStatus,
} from './types.js';

export interface TranslationSecretStorePort {
  getKey(provider: SecretProviderId): Promise<string | undefined>;
  setKey(provider: SecretProviderId, key: string): Promise<void>;
  clearKey(provider: SecretProviderId): Promise<void>;
  getSecretStatus(): Promise<TranslationSecretStatus>;
}

export interface SaveEditorTranslationOrchestratorLibraryPort {
  resolveLibraryConfig(): Promise<{ saveEditorTranslation?: SaveEditorTranslationConfig } | null | undefined>;
  updateLibraryConfig(updates: { saveEditorTranslation?: SaveEditorTranslationConfig }): Promise<unknown>;
}

export interface SaveEditorTranslationOrchestratorOptions {
  readonly libraryState: SaveEditorTranslationOrchestratorLibraryPort;
  readonly secretStore: TranslationSecretStorePort;
  readonly translationCache: TranslationCacheWithStatsPort;
  readonly bergamotProvider?: TranslationProvider & { setMaxConcurrency?(concurrency: number): void };
  readonly bergamotWorkerHost?: {
    setIdleTimeoutMs(idleTimeoutMs: number): void;
    setConcurrency?(concurrency: number): void;
  };
  readonly logger?: TranslationLogger;
  readonly fetchFn?: typeof fetch;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly random?: () => number;
  readonly periodicFlushChunks?: number;
  readonly periodicFlushMs?: number;
  readonly defaultTestTimeoutMs?: number;
  /**
   * Optional sanitizer applied to error messages before secret redaction and
   * cache flush warning logs. Omitting it leaves host filesystem paths
   * unsanitized in returned error strings.
   */
  readonly sanitizeErrorMessage?: (msg: string) => string;
}

export interface TranslateBatchRequestOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly onProgress?: (event: TranslationProgressEvent) => void;
}

export interface TranslationConfigStatus {
  readonly config: SaveEditorTranslationConfig;
  readonly secretStatus: TranslationSecretStatus;
}

export interface UpdateTranslationConfigPatch {
  readonly provider?: SaveEditorTranslationConfig['provider'];
  readonly azure?: SaveEditorTranslationConfig['azure'];
  readonly deepl?: SaveEditorTranslationConfig['deepl'];
  readonly openai?: SaveEditorTranslationConfig['openai'];
  readonly bergamot?: SaveEditorTranslationConfig['bergamot'];
  readonly apiKey?: string;
  readonly clearApiKey?: boolean;
}

export type TestProviderResult =
  | { readonly ok: true; readonly latencyMs: number }
  | { readonly ok: false; readonly code?: string; readonly error: string };

const DEFAULT_PERIODIC_FLUSH_CHUNKS = 10;
const DEFAULT_PERIODIC_FLUSH_MS = 10_000;
const DEFAULT_TEST_TIMEOUT_MS = 15_000;

function normalizePositiveIntThreshold(raw: number | undefined, fallback: number): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 1 ? Math.trunc(raw) : fallback;
}

function isSecretProvider(provider: SaveEditorTranslationConfig['provider']): provider is SecretProviderId {
  return provider === 'azure' || provider === 'deepl' || provider === 'openai';
}

function mergeConfig(
  current: SaveEditorTranslationConfig,
  patch?: UpdateTranslationConfigPatch
): SaveEditorTranslationConfig {
  if (!patch) {
    return current;
  }
  const provider = patch.provider ?? current.provider;
  const azure = patch.azure !== undefined ? patch.azure : current.azure;
  const deepl = patch.deepl !== undefined ? patch.deepl : current.deepl;
  const openai = patch.openai !== undefined ? patch.openai : current.openai;
  const bergamot =
    patch.bergamot !== undefined
      ? {
          ...current.bergamot,
          ...(patch.bergamot.idleTimeoutMs !== undefined
            ? { idleTimeoutMs: patch.bergamot.idleTimeoutMs }
            : {}),
          ...(patch.bergamot.concurrency !== undefined
            ? { concurrency: patch.bergamot.concurrency }
            : {}),
        }
      : current.bergamot;
  return {
    provider,
    ...(azure !== undefined ? { azure } : {}),
    ...(deepl !== undefined ? { deepl } : {}),
    ...(openai !== undefined ? { openai } : {}),
    ...(bergamot !== undefined ? { bergamot } : {}),
  };
}

export class SaveEditorTranslationOrchestrator {
  private readonly libraryState: SaveEditorTranslationOrchestratorLibraryPort;
  private readonly secretStore: TranslationSecretStorePort;
  private readonly translationCache: TranslationCacheWithStatsPort;
  private readonly bergamotProvider?: TranslationProvider & { setMaxConcurrency?(concurrency: number): void };
  private readonly bergamotWorkerHost?: {
    setIdleTimeoutMs(idleTimeoutMs: number): void;
    setConcurrency?(concurrency: number): void;
  };
  private readonly logger?: TranslationLogger;
  private readonly fetchFn?: typeof fetch;
  private readonly now: () => number;
  private readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly random?: () => number;
  private readonly periodicFlushChunks: number;
  private readonly periodicFlushMs: number;
  private readonly defaultTestTimeoutMs: number;
  private readonly sanitizeErrorMessage: (msg: string) => string;

  constructor(options: SaveEditorTranslationOrchestratorOptions) {
    this.libraryState = options.libraryState;
    this.secretStore = options.secretStore;
    this.translationCache = options.translationCache;
    this.bergamotProvider = options.bergamotProvider;
    this.bergamotWorkerHost = options.bergamotWorkerHost;
    this.logger = options.logger;
    this.fetchFn = options.fetchFn;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep;
    this.random = options.random;
    this.periodicFlushChunks = normalizePositiveIntThreshold(
      options.periodicFlushChunks,
      DEFAULT_PERIODIC_FLUSH_CHUNKS
    );
    this.periodicFlushMs = normalizePositiveIntThreshold(
      options.periodicFlushMs,
      DEFAULT_PERIODIC_FLUSH_MS
    );
    this.defaultTestTimeoutMs = normalizePositiveIntThreshold(
      options.defaultTestTimeoutMs,
      DEFAULT_TEST_TIMEOUT_MS
    );
    this.sanitizeErrorMessage = options.sanitizeErrorMessage ?? ((msg: string) => msg);
  }

  private async resolveActiveConfig(): Promise<SaveEditorTranslationConfig> {
    const resolved = await this.libraryState.resolveLibraryConfig();
    return resolved?.saveEditorTranslation ?? { provider: 'google-v2' };
  }

  private async loadStoredSecrets(): Promise<TranslationProviderSecrets> {
    const [azureApiKey, deeplApiKey, openaiApiKey] = await Promise.all([
      this.secretStore.getKey('azure'),
      this.secretStore.getKey('deepl'),
      this.secretStore.getKey('openai'),
    ]);
    return {
      azureApiKey,
      deeplApiKey,
      openaiApiKey,
    };
  }

  private applyBergamotRuntimeConfig(config: SaveEditorTranslationConfig): void {
    if (config.bergamot?.idleTimeoutMs !== undefined) {
      this.bergamotWorkerHost?.setIdleTimeoutMs(config.bergamot.idleTimeoutMs);
    }
    const concurrency = normalizeBergamotConcurrency(config.bergamot?.concurrency);
    this.bergamotWorkerHost?.setConcurrency?.(concurrency);
    this.bergamotProvider?.setMaxConcurrency?.(concurrency);
  }

  private buildProvider(
    config: SaveEditorTranslationConfig,
    secrets: TranslationProviderSecrets,
    applyRuntimeConfig = true
  ) {
    if (config.provider === 'bergamot') {
      if (!this.bergamotProvider) {
        throw new TranslationError(
          'INVALID_ENDPOINT',
          'Bergamot offline translation provider is not configured'
        );
      }
      if (applyRuntimeConfig) {
        this.applyBergamotRuntimeConfig(config);
      }
      return this.bergamotProvider;
    }
    return createTranslationProvider(config, secrets, {
      fetchFn: this.fetchFn,
      retryDeps: {
        now: this.now,
        sleep: this.sleep,
        random: this.random,
      },
    });
  }

  private flushCacheWithWarning(targetLang: string): Promise<void> {
    return this.translationCache.flush(targetLang).then(
      (res) => {
        if (!res.ok) {
          this.logger?.warn('Failed to flush translation cache', {
            lang: targetLang,
            error: res.error !== undefined ? this.sanitizeErrorMessage(res.error) : undefined,
          });
        }
      },
      (err: unknown) => {
        const rawError = err instanceof Error ? err.message : String(err);
        this.logger?.warn('Failed to flush translation cache', {
          lang: targetLang,
          error: this.sanitizeErrorMessage(rawError),
        });
      }
    );
  }

  async translateBatch(
    texts: readonly string[],
    targetLang: string,
    options: TranslateBatchRequestOptions = {}
  ): Promise<Record<string, string>> {
    const [config, secrets] = await Promise.all([this.resolveActiveConfig(), this.loadStoredSecrets()]);
    const provider = this.buildProvider(config, secrets);

    const pipeline = new TranslationPipeline({
      provider,
      cache: this.translationCache,
      logger: this.logger,
      now: this.now,
      sleep: this.sleep,
    });

    let chunksSinceFlush = 0;
    let lastFlushAt = this.now();
    let flushInFlight: Promise<void> | null = null;

    const wrappedOnProgress = (event: TranslationProgressEvent) => {
      options.onProgress?.(event);
      if (event.status === 'translating') {
        chunksSinceFlush += 1;
        const currentNow = this.now();
        if (
          (chunksSinceFlush >= this.periodicFlushChunks ||
            currentNow - lastFlushAt >= this.periodicFlushMs) &&
          flushInFlight === null
        ) {
          chunksSinceFlush = 0;
          lastFlushAt = currentNow;
          flushInFlight = this.flushCacheWithWarning(targetLang).finally(() => {
            flushInFlight = null;
          });
        }
      }
    };

    try {
      return await pipeline.translateBatch(texts, {
        targetLang,
        signal: options.signal,
        timeoutMs: options.timeoutMs,
        onProgress: wrappedOnProgress,
      });
    } finally {
      if (flushInFlight !== null) {
        await flushInFlight;
      }
      await this.flushCacheWithWarning(targetLang);
    }
  }

  async getConfigStatus(): Promise<TranslationConfigStatus> {
    const [config, secretStatus] = await Promise.all([
      this.resolveActiveConfig(),
      this.secretStore.getSecretStatus(),
    ]);
    return { config, secretStatus };
  }

  async updateConfig(patch: UpdateTranslationConfigPatch): Promise<TranslationConfigStatus> {
    const current = await this.resolveActiveConfig();
    const nextConfig = mergeConfig(current, patch);

    await this.libraryState.updateLibraryConfig({ saveEditorTranslation: nextConfig });

    if (isSecretProvider(nextConfig.provider)) {
      if (patch.clearApiKey === true) {
        await this.secretStore.clearKey(nextConfig.provider);
      } else if (typeof patch.apiKey === 'string' && patch.apiKey.trim().length > 0) {
        await this.secretStore.setKey(nextConfig.provider, patch.apiKey.trim());
      }
    }

    const status = await this.getConfigStatus();
    this.applyBergamotRuntimeConfig(status.config);
    return status;
  }

  async testProvider(
    draftPatch?: UpdateTranslationConfigPatch,
    options?: { readonly signal?: AbortSignal; readonly timeoutMs?: number }
  ): Promise<TestProviderResult> {
    const [savedConfig, storedSecrets] = await Promise.all([
      this.resolveActiveConfig(),
      this.loadStoredSecrets(),
    ]);
    const mergedConfig = mergeConfig(savedConfig, draftPatch);

    const draftKey =
      draftPatch && typeof draftPatch.apiKey === 'string' && draftPatch.apiKey.trim().length > 0
        ? draftPatch.apiKey.trim()
        : undefined;

    const mergedSecrets: TranslationProviderSecrets = {
      azureApiKey:
        mergedConfig.provider === 'azure' && draftPatch?.clearApiKey
          ? undefined
          : mergedConfig.provider === 'azure' && draftKey
            ? draftKey
            : storedSecrets.azureApiKey,
      deeplApiKey:
        mergedConfig.provider === 'deepl' && draftPatch?.clearApiKey
          ? undefined
          : mergedConfig.provider === 'deepl' && draftKey
            ? draftKey
            : storedSecrets.deeplApiKey,
      openaiApiKey:
        mergedConfig.provider === 'openai' && draftPatch?.clearApiKey
          ? undefined
          : mergedConfig.provider === 'openai' && draftKey
            ? draftKey
            : storedSecrets.openaiApiKey,
    };

    const secretsToRedact = [
      draftKey,
      storedSecrets.azureApiKey,
      storedSecrets.deeplApiKey,
      storedSecrets.openaiApiKey,
    ].filter((s): s is string => typeof s === 'string' && s.length > 0);

    const controller = new AbortController();
    const signal = options?.signal ?? controller.signal;

    try {
      const provider = this.buildProvider(mergedConfig, mergedSecrets, false);
      return await provider.testConnection({
        signal,
        timeoutMs: options?.timeoutMs ?? this.defaultTestTimeoutMs,
      });
    } catch (err: unknown) {
      const code = err instanceof TranslationError ? err.code : undefined;
      const rawMessage = err instanceof Error ? err.message : String(err);
      const safeError = redactSecrets(this.sanitizeErrorMessage(rawMessage), secretsToRedact);
      return {
        ok: false,
        ...(code ? { code } : {}),
        error: safeError,
      };
    }
  }

  getCacheStats(lang?: string): Promise<TranslationCacheStats> {
    return this.translationCache.getStats(lang);
  }

  clearCache(lang?: string): Promise<void> {
    return this.translationCache.clearCache(lang);
  }

  flushCache(): Promise<void> {
    return this.translationCache.flushAll();
  }
}

export function createSaveEditorTranslationOrchestrator(
  options: SaveEditorTranslationOrchestratorOptions
): SaveEditorTranslationOrchestrator {
  return new SaveEditorTranslationOrchestrator(options);
}
