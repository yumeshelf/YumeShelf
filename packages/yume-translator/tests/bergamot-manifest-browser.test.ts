import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import {
  BERGAMOT_LANGUAGE_META,
  BERGAMOT_MODEL_MANIFEST,
  COMMON_CJK_PAIRS,
  filterBergamotLanguages,
  getBergamotLanguageMeta,
  getBergamotManifestEntry,
  matchesBergamotLanguageQuery,
  normalizeBergamotSearchToken,
  normalizeLangPrimarySubtag,
  planBergamotRoute,
  planMissingPresetPairIds,
  runBoundedConcurrencyQueue,
} from '@yumeshelf/translator/bergamot-manifest';

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('@yumeshelf/translator/bergamot-manifest browser-safe exports', () => {
  it('plans routes and accepts widened pairId-only manifest entries', () => {
    assert.ok(BERGAMOT_MODEL_MANIFEST.length > 0);
    assert.equal(getBergamotManifestEntry('ja-en')?.pairId, 'ja-en');
    assert.equal(getBergamotManifestEntry('xx-yy'), undefined);
    assert.equal(normalizeLangPrimarySubtag('  JA-jp '), 'ja');

    const slimManifest = [{ pairId: 'de-en' }, { pairId: 'en-vi' }];
    assert.deepEqual(planBergamotRoute('de', 'vi', ['de-en', 'en-vi'], slimManifest), {
      kind: 'pivot',
      pairs: ['de-en', 'en-vi'],
    });
    assert.deepEqual(planBergamotRoute('de', 'vi', [], slimManifest), {
      kind: 'missing',
      requiredPairs: ['de-en', 'en-vi'],
      missingPairs: ['de-en', 'en-vi'],
      isPivot: true,
    });
    assert.deepEqual(planBergamotRoute('de', 'ja', [], slimManifest), {
      kind: 'unsupported',
      sourceLang: 'de',
      targetLang: 'ja',
    });
    assert.deepEqual(planBergamotRoute('en', 'en', [], slimManifest), { kind: 'noop' });
  });

  it('plans missing preset pairIds preserving order and deduplicating', () => {
    assert.deepEqual(COMMON_CJK_PAIRS, ['ja-en', 'en-ja', 'zh-en', 'en-zh', 'ko-en', 'en-ko']);
    assert.deepEqual(
      planMissingPresetPairIds(
        ['ja-en', 'en-ja', 'zh-en', 'de-en'],
        ['ja-en']
      ),
      ['en-ja', 'zh-en']
    );
    assert.deepEqual(
      planMissingPresetPairIds(
        new Set(['ja-en', 'en-vi', 'en-ja']),
        new Set(['en-ja']),
        ['ja-en', 'en-ja', 'ja-en', 'en-vi', 'missing-pair']
      ),
      ['ja-en', 'en-vi']
    );
  });

  it('exposes the 10-language catalog with NFD and Vietnamese d-stroke normalization', () => {
    assert.deepEqual(Object.keys(BERGAMOT_LANGUAGE_META).sort(), [
      'de',
      'en',
      'es',
      'fr',
      'ja',
      'ko',
      'pt',
      'ru',
      'vi',
      'zh',
    ]);

    assert.equal(normalizeBergamotSearchToken('  Tiếng Việt  '), 'tieng viet');
    assert.equal(normalizeBergamotSearchToken('Đà Nẵng'), 'da nang');
    assert.equal(normalizeBergamotSearchToken('Français'), 'francais');
    assert.equal(normalizeBergamotSearchToken('Español'), 'espanol');

    assert.equal(getBergamotLanguageMeta('vi').nativeName, 'Tiếng Việt');
    assert.deepEqual(getBergamotLanguageMeta('ZZ'), {
      code: 'zz',
      englishName: 'ZZ',
      nativeName: 'ZZ',
      aliases: ['zz'],
    });

    assert.equal(matchesBergamotLanguageQuery('vi', 'tieng viet'), true);
    assert.equal(matchesBergamotLanguageQuery('vi', 'đ'), false);
    assert.equal(matchesBergamotLanguageQuery('ja', '日本語'), true);
    assert.equal(matchesBergamotLanguageQuery('ja', 'jp'), true);
    assert.equal(matchesBergamotLanguageQuery('ko', '한국어'), true);
    assert.equal(matchesBergamotLanguageQuery('de', 'deutsch'), true);
    assert.equal(matchesBergamotLanguageQuery('fr', 'francais'), true);
    assert.equal(matchesBergamotLanguageQuery('es', 'espanol'), true);
    assert.equal(matchesBergamotLanguageQuery('ru', 'russkiy'), true);
    assert.equal(matchesBergamotLanguageQuery('pt', 'portugues'), true);
    assert.equal(matchesBergamotLanguageQuery('en', '   '), true);

    assert.deepEqual(filterBergamotLanguages(['en', 'vi', 'ja', 'de'], 'viet'), ['vi']);
    assert.deepEqual(filterBergamotLanguages(['en', 'vi', 'ja'], ''), ['en', 'vi', 'ja']);
  });

  describe('runBoundedConcurrencyQueue', () => {
    it('returns immediately for empty items, pre-aborted signal, or pre-true shouldStop', async () => {
      let calls = 0;
      const worker = async () => {
        calls += 1;
      };

      await runBoundedConcurrencyQueue([], worker);

      const abortedController = new AbortController();
      abortedController.abort();
      await runBoundedConcurrencyQueue(['a', 'b'], worker, { signal: abortedController.signal });
      assert.equal(getEventListeners(abortedController.signal, 'abort').length, 0);

      await runBoundedConcurrencyQueue(['a', 'b'], worker, { shouldStop: () => true });
      assert.equal(calls, 0);
    });

    it('respects concurrency limits of 1, 2, and 4', async () => {
      for (const limit of [1, 2, 4]) {
        let inFlight = 0;
        let maxInFlight = 0;
        const seen: number[] = [];

        await runBoundedConcurrencyQueue(
          [0, 1, 2, 3, 4, 5],
          async (_item, index) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            seen.push(index);
            await new Promise((resolve) => setTimeout(resolve, 10));
            inFlight -= 1;
          },
          { concurrency: limit }
        );

        assert.equal(seen.length, 6);
        assert.ok(maxInFlight <= limit, `expected maxInFlight ${maxInFlight} <= ${limit}`);
        assert.equal(maxInFlight, Math.min(limit, 6));
      }
    });

    it('clamps/defaults invalid concurrency values without throwing or skipping items', async () => {
      for (const rawConcurrency of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
        const seen: string[] = [];
        await runBoundedConcurrencyQueue(
          ['a', 'b', 'c'],
          async (item) => {
            seen.push(item);
          },
          { concurrency: rawConcurrency }
        );
        assert.deepEqual(seen.sort(), ['a', 'b', 'c']);
      }
    });

    it('stops dequeuing after mid-flight AbortSignal abort and cleans up listener', async () => {
      const controller = new AbortController();
      const started: string[] = [];

      await runBoundedConcurrencyQueue(
        ['a', 'b', 'c', 'd'],
        async (item) => {
          started.push(item);
          if (item === 'a') {
            controller.abort();
          }
          await Promise.resolve();
        },
        { concurrency: 1, signal: controller.signal }
      );

      assert.deepEqual(started, ['a']);
      assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    });

    it('stops dequeuing when shouldStop flips to true mid-flight', async () => {
      let stop = false;
      const started: string[] = [];

      await runBoundedConcurrencyQueue(
        ['a', 'b', 'c'],
        async (item) => {
          started.push(item);
          if (item === 'a') {
            stop = true;
          }
        },
        { concurrency: 1, shouldStop: () => stop }
      );

      assert.deepEqual(started, ['a']);
    });

    it('cleans up AbortSignal listeners after both normal completion and worker rejection', async () => {
      const okController = new AbortController();
      await runBoundedConcurrencyQueue(
        ['a', 'b'],
        async () => {
          await Promise.resolve();
        },
        { concurrency: 2, signal: okController.signal }
      );
      assert.equal(getEventListeners(okController.signal, 'abort').length, 0);

      const errController = new AbortController();
      const boom = new Error('boom');
      await assert.rejects(
        () =>
          runBoundedConcurrencyQueue(
            ['a', 'b'],
            async () => {
              throw boom;
            },
            { concurrency: 2, signal: errController.signal }
          ),
        (err) => err === boom
      );
      assert.equal(getEventListeners(errController.signal, 'abort').length, 0);
    });

    it('stops dequeuing item 2, waits for item 1 to settle, and rethrows err1 deterministically', async () => {
      const d0 = createDeferred();
      const d1 = createDeferred();
      const started: number[] = [];
      let item1Finished = false;
      let queueSettled = false;
      const err1 = new Error('err1');

      const queuePromise = runBoundedConcurrencyQueue(
        [0, 1, 2],
        async (_item, index) => {
          started.push(index);
          if (index === 0) {
            await d0.promise;
            throw err1;
          }
          if (index === 1) {
            await d1.promise;
            item1Finished = true;
          }
        },
        { concurrency: 2 }
      ).finally(() => {
        queueSettled = true;
      });

      assert.deepEqual(started, [0, 1]);

      d0.reject(err1);
      // Let item 0 reject and verify queue waits for item 1
      await new Promise((resolve) => setTimeout(resolve, 15));
      assert.equal(item1Finished, false);
      assert.equal(queueSettled, false);
      assert.deepEqual(started, [0, 1]);

      d1.resolve();

      await assert.rejects(
        () => queuePromise,
        (err) => err === err1
      );
      assert.equal(item1Finished, true);
      assert.deepEqual(started, [0, 1]);
    });

    it('preserves falsy thrown errors', async () => {
      let caught: unknown = Symbol('unset');
      try {
        await runBoundedConcurrencyQueue([0], async () => {
          throw 0;
        });
      } catch (err) {
        caught = err;
      }
      assert.strictEqual(caught, 0);
    });
  });
});
