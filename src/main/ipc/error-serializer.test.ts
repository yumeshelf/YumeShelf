import { AddonError, ShimFileCollisionError } from '@yumeshelf/addons';
import { formatSaveVisitLimitError, SaveCodecError } from '@yumeshelf/engine/types';
import { I18nError } from '@yumeshelf/i18n';
import { LibraryError } from '@yumeshelf/library';
import { TranslationError } from '@yumeshelf/translator';
import { describe, expect, it } from 'vitest';
import { formatSaveTooLargeError } from '../../shared/save-size-limit';
import { serializeIpcError } from './error-serializer';
import { IpcIngressError } from './sender-guard';

describe('serializeIpcError', () => {
  it('classifies all 5 package error domains, AbortError, and IpcIngressError', () => {
    expect(serializeIpcError(new SaveCodecError('Invalid key', 'ES3_KEY_INVALID'))).toEqual({
      code: 'ES3_KEY_INVALID',
      domain: 'engine',
      name: 'SaveCodecError',
      message: 'Invalid key',
    });

    expect(
      serializeIpcError(
        new TranslationError('MODEL_MISSING', 'Models missing', {
          missingPairs: ['ja-en', 'en-vi'],
        })
      )
    ).toEqual({
      code: 'MODEL_MISSING',
      domain: 'translator',
      name: 'TranslationError',
      message: 'Models missing',
      meta: { missingPairs: ['ja-en', 'en-vi'] },
    });

    expect(serializeIpcError(new AddonError('CREDENTIAL_MISSING', 'Key missing'))).toEqual({
      code: 'CREDENTIAL_MISSING',
      domain: 'addons',
      name: 'AddonError',
      message: 'Key missing',
    });

    expect(
      serializeIpcError(
        new ShimFileCollisionError(
          ['a', 'b'],
          'C:\\Users\\alice\\Games\\shim.dll Authorization: Bearer secret123',
          'Collision detected'
        )
      )
    ).toEqual({
      code: 'SHIM_FILE_COLLISION',
      domain: 'addons',
      name: 'ShimFileCollisionError',
      message: 'Collision detected',
      meta: {
        collisionPaths: ['<USER_DIR>\\Games\\shim.dll Authorization: [REDACTED]'],
      },
    });

    expect(serializeIpcError(new I18nError('PACK_NOT_FOUND', 'Pack missing'))).toEqual({
      code: 'PACK_NOT_FOUND',
      domain: 'i18n',
      name: 'I18nError',
      message: 'Pack missing',
    });

    expect(serializeIpcError(new LibraryError('NOT_FOUND', 'Game missing'))).toEqual({
      code: 'NOT_FOUND',
      domain: 'library',
      name: 'LibraryError',
      message: 'Game missing',
    });

    expect(serializeIpcError(new DOMException('Cancelled', 'AbortError'))).toEqual({
      code: 'IPC_ABORTED',
      domain: 'ipc',
      name: 'AbortError',
      message: 'Cancelled',
    });

    expect(
      serializeIpcError(new IpcIngressError('IPC_DISALLOWED_SENDER_FRAME', 'disallowed-sender-frame'))
    ).toEqual({
      code: 'IPC_DISALLOWED_SENDER_FRAME',
      domain: 'ipc',
      name: 'IpcIngressError',
      message: 'disallowed-sender-frame',
    });
  });

  it('classifies SAVE_TOO_LARGE with both numeric actualBytes and null (unknown)', () => {
    const numeric = serializeIpcError(
      new SaveCodecError(formatSaveTooLargeError(78_000_000, 67_108_864), 'PARSE_FAILED')
    );
    expect(numeric.code).toBe('SAVE_TOO_LARGE');
    expect(numeric.domain).toBe('engine');
    expect(numeric.meta).toEqual({
      actualBytes: 78_000_000,
      limitBytes: 67_108_864,
    });

    const unknown = serializeIpcError(
      new SaveCodecError(formatSaveTooLargeError(null, 67_108_864), 'PARSE_FAILED')
    );
    expect(unknown.code).toBe('SAVE_TOO_LARGE');
    expect(unknown.domain).toBe('engine');
    expect(unknown.meta).toEqual({
      actualBytes: null,
      limitBytes: 67_108_864,
    });
  });

  it('classifies SAVE_VISIT_LIMIT_EXCEEDED using error.meta with parseSaveVisitLimitError fallback and boundary normalization', () => {
    const withNumericMeta = serializeIpcError(
      new SaveCodecError(
        formatSaveVisitLimitError(154_727, 100_000, 'Generic JSON'),
        'SAVE_VISIT_LIMIT_EXCEEDED',
        { meta: { actualVisits: 154_727, limitVisits: 100_000 } }
      )
    );
    expect(withNumericMeta).toMatchObject({
      code: 'SAVE_VISIT_LIMIT_EXCEEDED',
      domain: 'engine',
      name: 'SaveCodecError',
      meta: { actualVisits: 154_727, limitVisits: 100_000 },
    });

    const withNullMeta = serializeIpcError(
      new SaveCodecError(
        formatSaveVisitLimitError(null, 1_000_000, 'Generic JSON'),
        'SAVE_VISIT_LIMIT_EXCEEDED',
        { meta: { actualVisits: null, limitVisits: 1_000_000 } }
      )
    );
    expect(withNullMeta.meta).toEqual({ actualVisits: null, limitVisits: 1_000_000 });

    // Falls back to parseSaveVisitLimitError when meta is omitted
    const fromMessage = serializeIpcError(
      new SaveCodecError(
        formatSaveVisitLimitError(100_001, 100_000, 'Fungus'),
        'SAVE_VISIT_LIMIT_EXCEEDED'
      )
    );
    expect(fromMessage.meta).toEqual({ actualVisits: 100_001, limitVisits: 100_000 });

    // Invalid limitVisits in meta falls back to parseSaveVisitLimitError
    for (const badLimit of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
      const recovered = serializeIpcError(
        new SaveCodecError(
          formatSaveVisitLimitError(120_000, 100_000, 'Generic JSON'),
          'SAVE_VISIT_LIMIT_EXCEEDED',
          { meta: { actualVisits: 120_000, limitVisits: badLimit } }
        )
      );
      expect(recovered.meta).toEqual({ actualVisits: 120_000, limitVisits: 100_000 });
    }

    // Invalid actualVisits in meta normalizes to null while preserving valid limitVisits
    for (const badActual of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const normalized = serializeIpcError(
        new SaveCodecError('visit limit exceeded', 'SAVE_VISIT_LIMIT_EXCEEDED', {
          meta: { actualVisits: badActual, limitVisits: 50_000 },
        })
      );
      expect(normalized.meta).toEqual({ actualVisits: null, limitVisits: 50_000 });
    }

    // Neither meta nor parseable message omits meta cleanly
    const noMeta = serializeIpcError(
      new SaveCodecError('unstructured limit error', 'SAVE_VISIT_LIMIT_EXCEEDED')
    );
    expect(noMeta.code).toBe('SAVE_VISIT_LIMIT_EXCEEDED');
    expect(noMeta.domain).toBe('engine');
    expect(noMeta).not.toHaveProperty('meta');
  });

  it('preserves outer redacted message over inner cause.message and strips stack/cause', () => {
    const inner = new SaveCodecError('inner secret api_key=abc123', 'ES3_KEY_REQUIRED');
    const outer = new Error('outer wrapper at /Users/alice/save.es3 api_key=outer999', {
      cause: inner,
    });

    const serialized = serializeIpcError(outer);
    expect(serialized).toEqual({
      code: 'ES3_KEY_REQUIRED',
      domain: 'engine',
      name: 'SaveCodecError',
      message: 'outer wrapper at <USER_DIR>/save.es3 api_key=[REDACTED]',
    });
    expect(serialized).not.toHaveProperty('cause');
    expect(serialized).not.toHaveProperty('stack');
  });

  it('terminates on cyclic .cause chains and enforces depth boundary (5 classified vs 6 fallback)', () => {
    const a: Error & { cause?: unknown } = new Error('loop-a');
    const b: Error & { cause?: unknown } = new Error('loop-b', { cause: a });
    a.cause = b;

    expect(serializeIpcError(a).code).toBe('IPC_INTERNAL_ERROR');

    // Depth 5 (5 hops from outer -> inner SaveCodecError) should classify
    let chain5: Error = new SaveCodecError('deep-5', 'ES3_KEY_INVALID');
    for (let i = 0; i < 5; i++) {
      chain5 = new Error(`wrap-${i}`, { cause: chain5 });
    }
    expect(serializeIpcError(chain5).code).toBe('ES3_KEY_INVALID');

    // Depth 6 (6 hops from outer -> inner SaveCodecError) should fall back to IPC_INTERNAL_ERROR
    let chain6: Error = new SaveCodecError('deep-6', 'ES3_KEY_INVALID');
    for (let i = 0; i < 6; i++) {
      chain6 = new Error(`wrap-${i}`, { cause: chain6 });
    }
    expect(serializeIpcError(chain6).code).toBe('IPC_INTERNAL_ERROR');
  });
});
