import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  TranslationError,
  createSaveEditorTranslationOrchestrator,
} from '../dist/index.js';
import type {
  SaveEditorTranslationConfig,
  SaveEditorTranslationOrchestratorOptions,
  SecretPersistenceMode,
  SecretProviderId,
  TranslateBatchRequestOptions,
  TranslationCacheFlushResult,
  TranslationCacheLanguageStats,
  TranslationCacheStats,
  TranslationCacheWithStatsPort,
  TranslationLogger,
  TranslationProvider,
  TranslationSecretStatus,
  TranslationSecretStorePort,
} from '../dist/index.js';

function createMemorySecretStore(): TranslationSecretStorePort {
  const keys = new Map<SecretProviderId, string>();
  const persistenceMode: SecretPersistenceMode = 'os-keychain';
  return {
    async getKey(provider: SecretProviderId) {
      return keys.get(provider);
    },
    async setKey(provider: SecretProviderId, key: string) {
      const trimmed = key.trim();
      if (trimmed.length > 0) {
        keys.set(provider, trimmed);
      } else {
        keys.delete(provider);
      }
    },
    async clearKey(provider: SecretProviderId) {
      keys.delete(provider);
    },
    async getSecretStatus(): Promise<TranslationSecretStatus> {
      return {
        persistenceMode,
        configured: {
          azure: keys.has('azure'),
          deepl: keys.has('deepl'),
          openai: keys.has('openai'),
        },
      };
    },
  };
}

function createMemoryCacheStub(options?: {
  flushImpl?: (lang?: string) => Promise<TranslationCacheFlushResult>;
}): {
  cache: TranslationCacheWithStatsPort;
  entriesByLang: Map<string, Map<string, string>>;
  flushedToDisk: Map<string, Map<string, string>>;
  flushCalls: Array<string | undefined>;
} {
  const entriesByLang = new Map<string, Map<string, string>>();
  const flushedToDisk = new Map<string, Map<string, string>>();
  const flushCalls: Array<string | undefined> = [];

  const cache: TranslationCacheWithStatsPort = {
    async getMany(targetLang: string, keys: readonly string[]) {
      const map = entriesByLang.get(targetLang);
      const out = new Map<string, string>();
      if (!map) return out;
      for (const k of keys) {
        const v = map.get(k);
        if (v !== undefined) out.set(k, v);
      }
      return out;
    },
    async setMany(targetLang: string, entries: ReadonlyMap<string, string>) {
      let map = entriesByLang.get(targetLang);
      if (!map) {
        map = new Map<string, string>();
        entriesByLang.set(targetLang, map);
      }
      for (const [k, v] of entries) {
        map.set(k, v);
      }
    },
    async flush(lang?: string): Promise<TranslationCacheFlushResult> {
      flushCalls.push(lang);
      if (options?.flushImpl) {
        return options.flushImpl(lang);
      }
      if (lang !== undefined) {
        const map = entriesByLang.get(lang);
        if (map) {
          flushedToDisk.set(lang, new Map(map));
        }
      } else {
        for (const [k, v] of entriesByLang) {
          flushedToDisk.set(k, new Map(v));
        }
      }
      return { ok: true };
    },
    async flushAll() {
      await this.flush(undefined);
    },
    async getStats(lang?: string): Promise<TranslationCacheStats> {
      const languages: Record<string, TranslationCacheLanguageStats> = {};
      let totalEntries = 0;
      const targets = lang !== undefined ? [lang] : [...entriesByLang.keys()];
      for (const l of targets) {
        const size = entriesByLang.get(l)?.size ?? 0;
        languages[l] = { entries: size, bytes: size * 16 };
        totalEntries += size;
      }
      return { totalEntries, totalBytes: totalEntries * 16, languages };
    },
    async clearCache(lang?: string) {
      if (lang !== undefined) {
        entriesByLang.delete(lang);
        flushedToDisk.delete(lang);
      } else {
        entriesByLang.clear();
        flushedToDisk.clear();
      }
    },
  };

  return { cache, entriesByLang, flushedToDisk, flushCalls };
}

function createLibraryStateStub(initialConfig?: SaveEditorTranslationConfig) {
  let activeConfig: SaveEditorTranslationConfig | undefined = initialConfig;
  return {
    getActiveConfig: () => activeConfig,
    port: {
      async resolveLibraryConfig() {
        return activeConfig !== undefined ? { saveEditorTranslation: activeConfig } : {};
      },
      async updateLibraryConfig(updates: { saveEditorTranslation?: SaveEditorTranslationConfig }) {
        if (updates.saveEditorTranslation) {
          activeConfig = updates.saveEditorTranslation;
        }
        return { saveEditorTranslation: activeConfig };
      },
    },
  };
}

function createStubProvider(overrides?: {
  translateChunk?: TranslationProvider['translateChunk'];
  testConnection?: TranslationProvider['testConnection'];
}): TranslationProvider {
  return {
    id: 'bergamot',
    limits: {
      maxItemsPerBatch: 1,
      maxCharsPerBatch: 1000,
      maxItemLength: 500,
      maxConcurrency: 1,
      interChunkDelayMs: 0,
      maxRetries429: 0,
      maxRetriesTransient: 0,
    },
    async translateChunk(texts, opts) {
      if (overrides?.translateChunk) {
        return overrides.translateChunk(texts, opts);
      }
      return texts.map((t) => `T_${t}`);
    },
    async testConnection(opts) {
      if (overrides?.testConnection) {
        return overrides.testConnection(opts);
      }
      return { ok: true, latencyMs: 5 };
    },
  };
}

const sanitizeAlice = (msg: string): string => msg.replace(/C:\\Users\\alice/gi, '<USER_DIR>');

describe('SaveEditorTranslationOrchestrator (@yumeshelf/translator)', () => {
  it('flushes partial translations to disk in finally when aborted mid-batch', async () => {
    const lib = createLibraryStateStub({ provider: 'google-gtx' });
    const cacheStub = createMemoryCacheStub();
    const secretStore = createMemorySecretStore();
    const controller = new AbortController();
    let callCount = 0;

    // Google GTX has maxItemsPerBatch=15 and maxConcurrency=1, so 20 items split into 2 sequential chunks.
    const items = Array.from({ length: 20 }, (_, i) => `Label_${i}`);
    const fetchFn: typeof fetch = async () => {
      callCount += 1;
      if (callCount === 1) {
        const lines = Array.from({ length: 15 }, (_, i) => `Translated_${i}`);
        return new Response(
          JSON.stringify([lines.map((t, i) => [i < 14 ? `${t}\n` : t, `Label_${i}`])]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      controller.abort();
      throw new DOMException('Aborted', 'AbortError');
    };

    const orchestrator = createSaveEditorTranslationOrchestrator({
      libraryState: lib.port,
      secretStore,
      translationCache: cacheStub.cache,
      fetchFn,
      sleep: async () => {},
    });

    await assert.rejects(() =>
      orchestrator.translateBatch(items, 'en', { signal: controller.signal })
    );

    assert.equal(cacheStub.flushCalls.includes('en'), true);
    const flushedEn = cacheStub.flushedToDisk.get('en');
    assert.ok(flushedEn);
    assert.equal(flushedEn.get('Label_0'), 'Translated_0');
    assert.equal(flushedEn.get('Label_14'), 'Translated_14');
  });

  it('forwards injected logger to TranslationPipeline on recoverable and terminal failures', async () => {
    const lib = createLibraryStateStub({ provider: 'google-gtx' });
    const cacheStub = createMemoryCacheStub();
    const secretStore = createMemorySecretStore();
    const warns: Array<{ message: string; context?: Readonly<Record<string, unknown>> }> = [];
    const errors: Array<{ message: string; context?: Readonly<Record<string, unknown>> }> = [];
    const logger: TranslationLogger = {
      warn: (message, context) => warns.push({ message, context }),
      error: (message, context) => errors.push({ message, context }),
    };

    let calls = 0;
    const fetchFn: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify([[['OnlyOneLine', 'HP']]]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('Too Many Requests', {
        status: 429,
        headers: { 'retry-after': '1' },
      });
    };

    let tick = 1000;
    const orchestrator = createSaveEditorTranslationOrchestrator({
      libraryState: lib.port,
      secretStore,
      translationCache: cacheStub.cache,
      logger,
      fetchFn,
      now: () => tick,
      sleep: async (ms) => {
        tick += ms;
      },
      random: () => 0.5,
    });

    await assert.rejects(() => orchestrator.translateBatch(['HP', 'MP'], 'en'));
    assert.ok(warns.length > 0);
    assert.ok(errors.length > 0);
  });

  it('redacts draft and stored secrets in testProvider errors and never exposes plaintext in getConfigStatus', async () => {
    const lib = createLibraryStateStub({ provider: 'google-gtx' });
    const cacheStub = createMemoryCacheStub();
    const secretStore = createMemorySecretStore();

    const fetchFn: typeof fetch = async () => new Response('Unauthorized', { status: 401 });

    const orchestrator = createSaveEditorTranslationOrchestrator({
      libraryState: lib.port,
      secretStore,
      translationCache: cacheStub.cache,
      fetchFn,
      sleep: async () => {},
      sanitizeErrorMessage: sanitizeAlice,
    });

    const authResult = await orchestrator.testProvider({
      provider: 'azure',
      azure: { region: 'eastus' },
      apiKey: 'SUPER_SECRET_AZURE_KEY',
    });
    assert.equal(authResult.ok, false);
    assert.equal(JSON.stringify(authResult).includes('SUPER_SECRET_AZURE_KEY'), false);

    const endpointResult = await orchestrator.testProvider({
      provider: 'openai',
      openai: {
        baseUrl: 'http://remote.example.com/C:\\Users\\alice\\SUPER_SECRET_OPENAI_KEY',
        model: 'gpt-4o-mini',
      },
      apiKey: 'SUPER_SECRET_OPENAI_KEY',
    });
    assert.equal(endpointResult.ok, false);
    if (!endpointResult.ok) {
      assert.equal(endpointResult.code, 'INVALID_ENDPOINT');
      assert.equal(endpointResult.error.includes('SUPER_SECRET_OPENAI_KEY'), false);
      assert.equal(endpointResult.error.includes('alice'), false);
    }

    const status = await orchestrator.updateConfig({
      provider: 'azure',
      azure: { region: 'eastus' },
      apiKey: 'SUPER_SECRET_AZURE_KEY',
    });

    assert.deepEqual(status.config, { provider: 'azure', azure: { region: 'eastus' } });
    assert.deepEqual(status.secretStatus, {
      persistenceMode: 'os-keychain',
      configured: { azure: true, deepl: false, openai: false },
    });
    assert.equal(JSON.stringify(status).includes('SUPER_SECRET_AZURE_KEY'), false);
  });

  it('persists bergamot.idleTimeoutMs via updateConfig and propagates normalized timeout to BergamotWorkerHost.setIdleTimeoutMs', async () => {
    const lib = createLibraryStateStub({ provider: 'google-gtx' });
    const cacheStub = createMemoryCacheStub();
    const secretStore = createMemorySecretStore();
    const recordedTimeouts: number[] = [];

    const orchestrator = createSaveEditorTranslationOrchestrator({
      libraryState: lib.port,
      secretStore,
      translationCache: cacheStub.cache,
      bergamotWorkerHost: {
        setIdleTimeoutMs: (ms: number) => recordedTimeouts.push(ms),
      },
    });

    const status = await orchestrator.updateConfig({
      provider: 'bergamot',
      bergamot: { idleTimeoutMs: 120_000 },
    });

    assert.deepEqual(status.config, {
      provider: 'bergamot',
      bergamot: { idleTimeoutMs: 120_000 },
    });
    assert.deepEqual(recordedTimeouts, [120_000]);
  });

  it('merges bergamot keys without clobbering, propagates concurrency on updateConfig/translateBatch, and skips mutation in testProvider', async () => {
    const lib = createLibraryStateStub({
      provider: 'bergamot',
      bergamot: { idleTimeoutMs: 180_000, concurrency: 2 },
    });
    const cacheStub = createMemoryCacheStub();
    const secretStore = createMemorySecretStore();
    const hostConcurrencyCalls: number[] = [];
    const providerConcurrencyCalls: number[] = [];

    const orchestrator = createSaveEditorTranslationOrchestrator({
      libraryState: lib.port,
      secretStore,
      translationCache: cacheStub.cache,
      bergamotProvider: {
        ...createStubProvider(),
        setMaxConcurrency: (c: number) => providerConcurrencyCalls.push(c),
      },
      bergamotWorkerHost: {
        setIdleTimeoutMs: () => {},
        setConcurrency: (c: number) => hostConcurrencyCalls.push(c),
      },
    });

    // Updating concurrency with explicit idleTimeoutMs: undefined preserves idleTimeoutMs
    const s1 = await orchestrator.updateConfig({
      provider: 'bergamot',
      bergamot: { idleTimeoutMs: undefined, concurrency: 4 },
    });
    assert.deepEqual(s1.config, {
      provider: 'bergamot',
      bergamot: { idleTimeoutMs: 180_000, concurrency: 4 },
    });
    assert.deepEqual(hostConcurrencyCalls, [4]);
    assert.deepEqual(providerConcurrencyCalls, [4]);

    // Updating idleTimeoutMs with explicit concurrency: undefined preserves concurrency
    const s2 = await orchestrator.updateConfig({
      provider: 'bergamot',
      bergamot: { idleTimeoutMs: 240_000, concurrency: undefined },
    });
    assert.deepEqual(s2.config, {
      provider: 'bergamot',
      bergamot: { idleTimeoutMs: 240_000, concurrency: 4 },
    });
    assert.deepEqual(hostConcurrencyCalls, [4, 4]);
    assert.deepEqual(providerConcurrencyCalls, [4, 4]);

    // testProvider() with unsaved draft concurrency must NOT mutate live workerHost/provider
    const testRes = await orchestrator.testProvider({
      provider: 'bergamot',
      bergamot: { concurrency: 1 },
    });
    assert.equal(testRes.ok, true);
    assert.deepEqual(hostConcurrencyCalls, [4, 4]);
    assert.deepEqual(providerConcurrencyCalls, [4, 4]);

    // translateBatch applies current persisted concurrency
    await orchestrator.translateBatch(['A'], 'en');
    assert.deepEqual(hostConcurrencyCalls, [4, 4, 4]);
    assert.deepEqual(providerConcurrencyCalls, [4, 4, 4]);

    // Omitted bergamot.concurrency resets host/provider back to 1
    await lib.port.updateLibraryConfig({ saveEditorTranslation: { provider: 'bergamot' } });
    await orchestrator.translateBatch(['B'], 'en');
    assert.deepEqual(hostConcurrencyCalls, [4, 4, 4, 1]);
    assert.deepEqual(providerConcurrencyCalls, [4, 4, 4, 1]);
  });

  it('defaults active config to google-v2 when library config omits saveEditorTranslation', async () => {
    const lib = createLibraryStateStub(undefined);
    const cacheStub = createMemoryCacheStub();
    const secretStore = createMemorySecretStore();

    const orchestrator = createSaveEditorTranslationOrchestrator({
      libraryState: lib.port,
      secretStore,
      translationCache: cacheStub.cache,
    });

    const status = await orchestrator.getConfigStatus();
    assert.deepEqual(status.config, { provider: 'google-v2' });
  });

  it('respects periodicFlushChunks, periodicFlushMs, and clamps invalid values to defaults (10 chunks / 10_000ms)', async () => {
    // 1. Custom periodicFlushChunks: 2 flushes on chunk 2 and in finally
    {
      const lib = createLibraryStateStub({ provider: 'bergamot' });
      const cacheStub = createMemoryCacheStub();
      const secretStore = createMemorySecretStore();
      let nowMs = 1_000;
      const orchestrator = createSaveEditorTranslationOrchestrator({
        libraryState: lib.port,
        secretStore,
        translationCache: cacheStub.cache,
        bergamotProvider: createStubProvider(),
        periodicFlushChunks: 2,
        periodicFlushMs: 999_999,
        now: () => nowMs,
      });

      await orchestrator.translateBatch(['A', 'B', 'C'], 'en');
      assert.equal(cacheStub.flushCalls.length, 2); // 1 periodic at chunk 2 + 1 finally
      nowMs += 1;
    }

    // 2. Custom periodicFlushMs: 500 triggers periodic flush when clock advances
    {
      const lib = createLibraryStateStub({ provider: 'bergamot' });
      const cacheStub = createMemoryCacheStub();
      const secretStore = createMemorySecretStore();
      let nowMs = 1_000;
      const orchestrator = createSaveEditorTranslationOrchestrator({
        libraryState: lib.port,
        secretStore,
        translationCache: cacheStub.cache,
        bergamotProvider: createStubProvider({
          translateChunk: async (texts) => {
            nowMs += 600;
            return texts.map((t) => `T_${t}`);
          },
        }),
        periodicFlushChunks: 100,
        periodicFlushMs: 500,
        now: () => nowMs,
      });

      await orchestrator.translateBatch(['A', 'B', 'C'], 'en');
      assert.equal(cacheStub.flushCalls.length, 3); // chunk 1 (+600ms), chunk 2 (+600ms), finally
    }

    // 3. Invalid periodicFlushMs (0, -1, NaN) and invalid periodicFlushChunks (0, -1, NaN) fall back to 10_000ms / 10 chunks
    for (const invalidVal of [0, -1, Number.NaN]) {
      const lib = createLibraryStateStub({ provider: 'bergamot' });
      const cacheStub = createMemoryCacheStub();
      const secretStore = createMemorySecretStore();
      let nowMs = 1_000;
      const orchestrator = createSaveEditorTranslationOrchestrator({
        libraryState: lib.port,
        secretStore,
        translationCache: cacheStub.cache,
        bergamotProvider: createStubProvider({
          translateChunk: async (texts) => {
            nowMs += 100; // stays well below 10_000ms fallback
            return texts.map((t) => `T_${t}`);
          },
        }),
        periodicFlushChunks: invalidVal,
        periodicFlushMs: invalidVal,
        now: () => nowMs,
      });

      await orchestrator.translateBatch(['A', 'B', 'C'], 'en');
      // Only the finally flush should have run (chunk batching was NOT bypassed)
      assert.equal(
        cacheStub.flushCalls.length,
        1,
        `expected fallback to prevent bypass for invalid threshold ${String(invalidVal)}`
      );
    }
  });

  it('forwards defaultTestTimeoutMs and falls back to 15_000 when <= 0 or NaN', async () => {
    const receivedTimeouts: Array<number | undefined> = [];
    const stubProvider = createStubProvider({
      testConnection: async (opts) => {
        receivedTimeouts.push(opts.timeoutMs);
        return { ok: true, latencyMs: 1 };
      },
    });

    const cases: Array<{ input: number | undefined; expected: number }> = [
      { input: 4_321, expected: 4_321 },
      { input: 4_321.9, expected: 4_321 },
      { input: 0, expected: 15_000 },
      { input: -50, expected: 15_000 },
      { input: Number.NaN, expected: 15_000 },
      { input: undefined, expected: 15_000 },
    ];

    for (const tc of cases) {
      const lib = createLibraryStateStub({ provider: 'bergamot' });
      const cacheStub = createMemoryCacheStub();
      const secretStore = createMemorySecretStore();
      const orchestrator = createSaveEditorTranslationOrchestrator({
        libraryState: lib.port,
        secretStore,
        translationCache: cacheStub.cache,
        bergamotProvider: stubProvider,
        defaultTestTimeoutMs: tc.input,
      });
      await orchestrator.testProvider();
    }

    assert.deepEqual(
      receivedTimeouts,
      cases.map((c) => c.expected)
    );
  });

  it('logs sanitized warnings when periodic flush returns { ok: false, error } or finally flush rejects', async () => {
    // (a) Periodic flush resolves { ok: false, error: 'DISK_FULL' }
    {
      const lib = createLibraryStateStub({ provider: 'bergamot' });
      const warns: Array<{ message: string; context?: Readonly<Record<string, unknown>> }> = [];
      const logger: TranslationLogger = {
        warn: (message, context) => warns.push({ message, context }),
        error: () => {},
      };
      const cacheStub = createMemoryCacheStub({
        flushImpl: async () => ({ ok: false, error: 'DISK_FULL' }),
      });

      const orchestrator = createSaveEditorTranslationOrchestrator({
        libraryState: lib.port,
        secretStore: createMemorySecretStore(),
        translationCache: cacheStub.cache,
        bergamotProvider: createStubProvider(),
        logger,
        periodicFlushChunks: 1,
      });

      const result = await orchestrator.translateBatch(['HP', 'MP'], 'en');
      assert.deepEqual(result, { HP: 'T_HP', MP: 'T_MP' });
      assert.equal(warns.length, 2); // periodic (after chunk 1) + finally
      assert.equal(warns[0].message, 'Failed to flush translation cache');
      assert.equal(warns[0].context?.lang, 'en');
      assert.equal(String(warns[0].context?.error).includes('DISK_FULL'), true);
      assert.equal(warns[1].message, 'Failed to flush translation cache');
      assert.equal(String(warns[1].context?.error).includes('DISK_FULL'), true);
    }

    // (b) Rejected flush() in finally sanitizes host path via sanitizeErrorMessage
    {
      const lib = createLibraryStateStub({ provider: 'bergamot' });
      const warns: Array<{ message: string; context?: Readonly<Record<string, unknown>> }> = [];
      const logger: TranslationLogger = {
        warn: (message, context) => warns.push({ message, context }),
        error: () => {},
      };
      const cacheStub = createMemoryCacheStub({
        flushImpl: async () => {
          throw new Error('ENOSPC at C:\\Users\\alice\\cache.json');
        },
      });

      const orchestrator = createSaveEditorTranslationOrchestrator({
        libraryState: lib.port,
        secretStore: createMemorySecretStore(),
        translationCache: cacheStub.cache,
        bergamotProvider: createStubProvider(),
        logger,
        periodicFlushChunks: 100,
        periodicFlushMs: 100_000,
        sanitizeErrorMessage: sanitizeAlice,
      });

      const result = await orchestrator.translateBatch(['HP'], 'en');
      assert.deepEqual(result, { HP: 'T_HP' });
      assert.equal(warns.length, 1);
      assert.equal(warns[0].message, 'Failed to flush translation cache');
      const errText = String(warns[0].context?.error ?? '');
      assert.equal(errText.includes('<USER_DIR>'), true);
      assert.equal(errText.includes('alice'), false);
    }
  });

  it('applies sanitizeErrorMessage before redactSecrets in testProvider errors', async () => {
    const lib = createLibraryStateStub({ provider: 'bergamot' });
    const cacheStub = createMemoryCacheStub();
    const secretStore = createMemorySecretStore();
    await secretStore.setKey('azure', 'SUPER_SECRET');

    const seenRawMessages: string[] = [];
    const sanitizeSpy = (msg: string): string => {
      seenRawMessages.push(msg);
      return sanitizeAlice(msg);
    };

    const orchestrator = createSaveEditorTranslationOrchestrator({
      libraryState: lib.port,
      secretStore,
      translationCache: cacheStub.cache,
      bergamotProvider: createStubProvider({
        testConnection: async () => {
          throw new TranslationError('UPSTREAM_ERROR', 'C:\\Users\\alice\\SUPER_SECRET');
        },
      }),
      sanitizeErrorMessage: sanitizeSpy,
    });

    const result = await orchestrator.testProvider();
    assert.equal(result.ok, false);
    assert.equal(seenRawMessages.length, 1);
    assert.equal(
      seenRawMessages[0].includes('SUPER_SECRET'),
      true,
      'sanitizeErrorMessage must receive the unredacted raw message before redactSecrets'
    );
    if (!result.ok) {
      assert.equal(result.error.includes('<USER_DIR>'), true);
      assert.equal(result.error.includes('alice'), false);
      assert.equal(result.error.includes('SUPER_SECRET'), false);
    }
  });

  it('enforces strict option bags and readonly DTO/port type compatibility', () => {
    const lib = createLibraryStateStub();
    const cacheStub = createMemoryCacheStub();
    const secretStore = createMemorySecretStore();

    const _checkExcessProps = () => {
      const _badOrchestratorOpts: SaveEditorTranslationOrchestratorOptions = {
        libraryState: lib.port,
        secretStore,
        translationCache: cacheStub.cache,
        // @ts-expect-error excess property must be rejected on strict option bag
        unknownOption: true,
      };
      const _badTranslateOpts: TranslateBatchRequestOptions = {
        // @ts-expect-error excess property must be rejected on strict option bag
        unknownFlag: 123,
      };
      return { _badOrchestratorOpts, _badTranslateOpts };
    };

    const _checkReadonlyDtos = (
      stats: TranslationCacheStats,
      langStats: TranslationCacheLanguageStats,
      flushRes: TranslationCacheFlushResult,
      secretStatus: TranslationSecretStatus
    ) => {
      // @ts-expect-error readonly field
      stats.totalEntries = 0;
      // @ts-expect-error readonly field
      langStats.bytes = 0;
      // @ts-expect-error readonly field
      flushRes.ok = false;
      // @ts-expect-error readonly field
      secretStatus.persistenceMode = 'session-memory';
    };

    assert.equal(typeof _checkExcessProps, 'function');
    assert.equal(typeof _checkReadonlyDtos, 'function');
  });
});
