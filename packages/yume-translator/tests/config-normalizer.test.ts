import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BERGAMOT_DEFAULT_CONCURRENCY,
  BERGAMOT_DEFAULT_IDLE_TIMEOUT_MS,
  BERGAMOT_MAX_CONCURRENCY,
  BERGAMOT_MAX_IDLE_TIMEOUT_MS,
  BERGAMOT_MIN_CONCURRENCY,
  BERGAMOT_MIN_IDLE_TIMEOUT_MS,
  VALID_TRANSLATION_PROVIDERS,
  normalizeBergamotConcurrency,
  normalizeSaveEditorTranslationConfig,
} from '../dist/index.js';
import type { TranslationProviderId } from '../dist/index.js';

describe('config-normalizer (@yumeshelf/translator)', () => {
  it('exports all 6 canonical provider IDs in VALID_TRANSLATION_PROVIDERS as ReadonlySet', () => {
    const expected: readonly TranslationProviderId[] = [
      'google-gtx',
      'google-v2',
      'azure',
      'deepl',
      'openai',
      'bergamot',
    ];
    assert.equal(VALID_TRANSLATION_PROVIDERS.size, 6);
    for (const provider of expected) {
      assert.equal(VALID_TRANSLATION_PROVIDERS.has(provider), true);
    }

    // Compile-time ReadonlySet immutability check (never executed at runtime)
    const _assertReadonly = () => {
      // @ts-expect-error ReadonlySet cannot mutate via add
      VALID_TRANSLATION_PROVIDERS.add('custom');
      // @ts-expect-error ReadonlySet cannot mutate via delete
      VALID_TRANSLATION_PROVIDERS.delete('google-v2');
    };
    assert.equal(typeof _assertReadonly, 'function');
  });

  it('defaults absent, null, primitive, array, and unknown-provider inputs to google-v2', () => {
    assert.deepEqual(normalizeSaveEditorTranslationConfig(undefined), { provider: 'google-v2' });
    assert.deepEqual(normalizeSaveEditorTranslationConfig(null), { provider: 'google-v2' });
    assert.deepEqual(normalizeSaveEditorTranslationConfig('invalid'), { provider: 'google-v2' });
    assert.deepEqual(normalizeSaveEditorTranslationConfig(42), { provider: 'google-v2' });
    assert.deepEqual(normalizeSaveEditorTranslationConfig(true), { provider: 'google-v2' });
    assert.deepEqual(normalizeSaveEditorTranslationConfig([]), { provider: 'google-v2' });
    assert.deepEqual(normalizeSaveEditorTranslationConfig({ provider: 'unknown-provider' }), {
      provider: 'google-v2',
    });
    assert.deepEqual(normalizeSaveEditorTranslationConfig({ provider: '   ' }), {
      provider: 'google-v2',
    });
  });

  it('defaults deepl.tier to auto when missing or invalid and preserves free and pro', () => {
    assert.deepEqual(normalizeSaveEditorTranslationConfig({ provider: 'deepl', deepl: {} }), {
      provider: 'deepl',
      deepl: { tier: 'auto' },
    });
    assert.deepEqual(
      normalizeSaveEditorTranslationConfig({ provider: 'deepl', deepl: { tier: 'enterprise' } }),
      { provider: 'deepl', deepl: { tier: 'auto' } }
    );
    assert.deepEqual(
      normalizeSaveEditorTranslationConfig({ provider: 'deepl', deepl: { tier: 'free' } }),
      { provider: 'deepl', deepl: { tier: 'free' } }
    );
    assert.deepEqual(
      normalizeSaveEditorTranslationConfig({ provider: 'deepl', deepl: { tier: 'pro' } }),
      { provider: 'deepl', deepl: { tier: 'pro' } }
    );
  });

  it('defaults and clamps bergamot.idleTimeoutMs matching scanner bounds', () => {
    assert.equal(BERGAMOT_DEFAULT_IDLE_TIMEOUT_MS, 300_000);
    assert.equal(BERGAMOT_MIN_IDLE_TIMEOUT_MS, 60_000);
    assert.equal(BERGAMOT_MAX_IDLE_TIMEOUT_MS, 3_600_000);

    for (const invalid of [undefined, null, 'fast', Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.deepEqual(
        normalizeSaveEditorTranslationConfig({
          provider: 'bergamot',
          bergamot: { idleTimeoutMs: invalid },
        }),
        { provider: 'bergamot', bergamot: { idleTimeoutMs: BERGAMOT_DEFAULT_IDLE_TIMEOUT_MS } }
      );
    }

    for (const belowMin of [59_999, 0, -1]) {
      assert.deepEqual(
        normalizeSaveEditorTranslationConfig({
          provider: 'bergamot',
          bergamot: { idleTimeoutMs: belowMin },
        }),
        { provider: 'bergamot', bergamot: { idleTimeoutMs: BERGAMOT_MIN_IDLE_TIMEOUT_MS } }
      );
    }

    assert.deepEqual(
      normalizeSaveEditorTranslationConfig({
        provider: 'bergamot',
        bergamot: { idleTimeoutMs: 3_600_001 },
      }),
      { provider: 'bergamot', bergamot: { idleTimeoutMs: BERGAMOT_MAX_IDLE_TIMEOUT_MS } }
    );

    assert.deepEqual(
      normalizeSaveEditorTranslationConfig({
        provider: 'bergamot',
        bergamot: { idleTimeoutMs: 120_000.9 },
      }),
      { provider: 'bergamot', bergamot: { idleTimeoutMs: 120_000 } }
    );
  });

  it('omits bergamot.concurrency when undefined and clamps/truncates valid and invalid values', () => {
    assert.equal(BERGAMOT_DEFAULT_CONCURRENCY, 1);
    assert.equal(BERGAMOT_MIN_CONCURRENCY, 1);
    assert.equal(BERGAMOT_MAX_CONCURRENCY, 4);

    assert.equal(normalizeBergamotConcurrency(undefined), 1);
    assert.equal(normalizeBergamotConcurrency(null), 1);
    assert.equal(normalizeBergamotConcurrency('2'), 1);
    assert.equal(normalizeBergamotConcurrency(Number.NaN), 1);
    assert.equal(normalizeBergamotConcurrency(Number.POSITIVE_INFINITY), 1);
    assert.equal(normalizeBergamotConcurrency(Number.NEGATIVE_INFINITY), 1);
    assert.equal(normalizeBergamotConcurrency(0), 1);
    assert.equal(normalizeBergamotConcurrency(-1), 1);
    assert.equal(normalizeBergamotConcurrency(2.7), 2);
    assert.equal(normalizeBergamotConcurrency(4), 4);
    assert.equal(normalizeBergamotConcurrency(99), 4);

    const omitted = normalizeSaveEditorTranslationConfig({
      provider: 'bergamot',
      bergamot: { idleTimeoutMs: 120_000 },
    });
    assert.deepEqual(omitted, { provider: 'bergamot', bergamot: { idleTimeoutMs: 120_000 } });
    assert.equal('concurrency' in omitted.bergamot!, false);

    assert.deepEqual(
      normalizeSaveEditorTranslationConfig({
        provider: 'bergamot',
        bergamot: { idleTimeoutMs: 120_000, concurrency: 0 },
      }),
      { provider: 'bergamot', bergamot: { idleTimeoutMs: 120_000, concurrency: 1 } }
    );
    assert.deepEqual(
      normalizeSaveEditorTranslationConfig({
        provider: 'bergamot',
        bergamot: { idleTimeoutMs: 120_000, concurrency: -1 },
      }),
      { provider: 'bergamot', bergamot: { idleTimeoutMs: 120_000, concurrency: 1 } }
    );
    assert.deepEqual(
      normalizeSaveEditorTranslationConfig({
        provider: 'bergamot',
        bergamot: { idleTimeoutMs: 120_000, concurrency: 2.7 },
      }),
      { provider: 'bergamot', bergamot: { idleTimeoutMs: 120_000, concurrency: 2 } }
    );
    assert.deepEqual(
      normalizeSaveEditorTranslationConfig({
        provider: 'bergamot',
        bergamot: { idleTimeoutMs: 120_000, concurrency: 99 },
      }),
      { provider: 'bergamot', bergamot: { idleTimeoutMs: 120_000, concurrency: 4 } }
    );
    assert.deepEqual(
      normalizeSaveEditorTranslationConfig({
        provider: 'bergamot',
        bergamot: { idleTimeoutMs: 120_000, concurrency: Number.NaN },
      }),
      { provider: 'bergamot', bergamot: { idleTimeoutMs: 120_000, concurrency: 1 } }
    );
  });

  it('strips secret-like keys while preserving valid non-secret fields', () => {
    const normalized = normalizeSaveEditorTranslationConfig({
      provider: 'azure',
      apiKey: 'SECRET_AZ',
      secret: 'SECRET_S',
      token: 'SECRET_T',
      azure: { region: 'eastus', apiKey: 'NESTED_SECRET' },
    });
    assert.deepEqual(normalized, {
      provider: 'azure',
      azure: { region: 'eastus' },
    });
    const record = normalized as unknown as Record<string, unknown>;
    assert.equal(record.apiKey, undefined);
    assert.equal(record.secret, undefined);
    assert.equal(record.token, undefined);
  });

  it('trims valid provider IDs and strips control characters from bounded strings', () => {
    assert.deepEqual(
      normalizeSaveEditorTranslationConfig({
        provider: ' openai ',
        openai: { baseUrl: ' https://api.example.com\r\n ', model: 'gpt-4o\t' },
      }),
      {
        provider: 'openai',
        openai: { baseUrl: 'https://api.example.com', model: 'gpt-4o' },
      }
    );
  });
});
