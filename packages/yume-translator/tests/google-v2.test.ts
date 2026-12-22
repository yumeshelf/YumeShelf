import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  GoogleV2Provider,
  TranslationError,
  createTranslationProvider,
} from '../dist/index.js';

function makeBatchExecuteBody(translatedSegments: string[]): string {
  const segs = translatedSegments.map((s) => [s, null, null, null, null, null, 'src', 1]);
  const inner = [null, [[[null, null, null, null, null, segs, null, null, null, []]], 'en', 1, 'ja']];
  const outer = [['wrb.fr', 'MkEWBc', JSON.stringify(inner), null, null, null, 'generic']];
  const line = JSON.stringify(outer);
  return `)]}'\n\n${line.length}\n${line}\n25\n[["e",4,null,null,100]]\n`;
}

describe('GoogleV2Provider', () => {
  it('is created by factory with id google-v2', () => {
    const provider = createTranslationProvider({ provider: 'google-v2' });
    assert.equal(provider.id, 'google-v2');
  });

  it('sends MkEWBc POST form body and parses rt=c chunked response', async () => {
    let seenUrl = '';
    let seenMethod = '';
    let seenBody = '';

    const provider = new GoogleV2Provider({
      fetchFn: async (input, init) => {
        seenUrl = String(input);
        seenMethod = init?.method ?? '';
        seenBody = String(init?.body ?? '');
        return new Response(makeBatchExecuteBody(['Hello', '\nThank you']), { status: 200 });
      },
    });

    const out = await provider.translateChunk(['こんにちは', 'ありがとう'], {
      targetLang: 'en',
      signal: new AbortController().signal,
      deadlineMs: Date.now() + 5000,
    });

    assert.match(seenUrl, /batchexecute\?rpcids=MkEWBc/);
    assert.equal(seenMethod, 'POST');
    assert.match(seenBody, /f\.req=/);
    assert.deepEqual(out, ['Hello', 'Thank you']);
  });

  it('marks line count mismatch as bisectCandidate', async () => {
    const provider = new GoogleV2Provider({
      fetchFn: async () => new Response(makeBatchExecuteBody(['Only one line']), { status: 200 }),
    });

    await assert.rejects(
      () =>
        provider.translateChunk(['one', 'two'], {
          targetLang: 'en',
          signal: new AbortController().signal,
          deadlineMs: Date.now() + 5000,
        }),
      (err: unknown) => {
        assert.ok(err instanceof TranslationError);
        assert.equal(err.code, 'INVALID_RESPONSE');
        assert.equal(err.bisectCandidate, true);
        return true;
      }
    );
  });

  it('throws INVALID_RESPONSE when MkEWBc payload is missing', async () => {
    const provider = new GoogleV2Provider({
      fetchFn: async () => new Response(")]}'\n\n10\n[[\"di\",1]]\n", { status: 200 }),
    });

    await assert.rejects(
      () =>
        provider.translateChunk(['hello'], {
          targetLang: 'en',
          signal: new AbortController().signal,
          deadlineMs: Date.now() + 5000,
        }),
      (err: unknown) => err instanceof TranslationError && err.code === 'INVALID_RESPONSE'
    );
  });

  it('supports testConnection probe', async () => {
    const provider = new GoogleV2Provider({
      fetchFn: async () => new Response(makeBatchExecuteBody(['hello']), { status: 200 }),
    });

    const result = await provider.testConnection({ signal: new AbortController().signal });
    assert.equal(result.ok, true);
    assert.equal(typeof result.latencyMs, 'number');
  });
});
