import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UiStorageAdapter } from './ui-runtime-state';
import {
  readVersionedStringList,
  readVersionedStringListWithStatus,
  writeVersionedStringList,
} from './versioned-string-list';

function createMockStorage(
  initial: Record<string, string> = {}
): UiStorageAdapter & { data: Map<string, string> } {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem: vi.fn((key: string) => (data.has(key) ? data.get(key)! : null)),
    setItem: vi.fn((key: string, value: string) => {
      data.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      data.delete(key);
    }),
  };
}

describe('versioned-string-list', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('readVersionedStringListWithStatus', () => {
    it.each([
      {
        label: 'missing when key absent',
        raw: undefined,
        allowLegacyArray: true,
        expected: { status: 'missing', items: [] },
        mutates: false,
      },
      {
        label: 'missing when value is empty string',
        raw: '',
        allowLegacyArray: true,
        expected: { status: 'missing', items: [] },
        mutates: false,
      },
      {
        label: 'valid v1 envelope with filtering',
        raw: JSON.stringify({ schemaVersion: 1, order: ['a', '', '  ', 123, null, 'b'] }),
        allowLegacyArray: false,
        expected: { status: 'valid', items: ['a', 'b'], schemaVersion: 1 },
        mutates: false,
      },
      {
        label: 'legacy raw array when allowLegacyArray is true',
        raw: JSON.stringify(['a', '   ', 42, 'b']),
        allowLegacyArray: true,
        expected: { status: 'legacy', items: ['a', 'b'] },
        mutates: false,
      },
      {
        label: 'quarantined raw array when allowLegacyArray is false',
        raw: JSON.stringify(['a', 'b']),
        allowLegacyArray: false,
        expected: { status: 'quarantined', items: [] },
        mutates: true,
      },
      {
        label: 'future integer schemaVersion > 1',
        raw: JSON.stringify({ schemaVersion: 2, order: ['a'] }),
        allowLegacyArray: false,
        expected: { status: 'future', items: [], schemaVersion: 2 },
        mutates: false,
      },
      {
        label: 'quarantined malformed JSON',
        raw: '{bad',
        allowLegacyArray: false,
        expected: { status: 'quarantined', items: [] },
        mutates: true,
      },
      {
        label: 'quarantined non-integer schemaVersion (1.5)',
        raw: JSON.stringify({ schemaVersion: 1.5, order: ['a'] }),
        allowLegacyArray: false,
        expected: { status: 'quarantined', items: [] },
        mutates: true,
      },
      {
        label: 'quarantined non-finite schemaVersion (Infinity via 1e309)',
        raw: '{"schemaVersion":1e309,"order":["a"]}',
        allowLegacyArray: false,
        expected: { status: 'quarantined', items: [] },
        mutates: true,
      },
      {
        label: 'quarantined error on storage.getItem throw',
        raw: undefined,
        throwOnGet: true,
        allowLegacyArray: true,
        expected: { status: 'error', items: [] },
        mutates: false,
      },
    ])('$label', ({ raw, throwOnGet, allowLegacyArray, expected, mutates }) => {
      const key = 'yumeshelf_custom_order';
      const storage = createMockStorage(raw !== undefined ? { [key]: raw } : {});
      if (throwOnGet) {
        const err = new Error('Read failed at C:\\Users\\alice\\AppData\\Local\\yumeshelf');
        err.stack = 'Error: Read failed at C:\\Users\\alice\\AppData\\Local\\yumeshelf\n  at test';
        vi.mocked(storage.getItem).mockImplementation(() => {
          throw err;
        });
      }

      const result = readVersionedStringListWithStatus(
        storage,
        key,
        { payloadField: 'order', allowLegacyArray, logPrefix: '[TEST]' },
        () => 1700000000000
      );

      expect(result).toEqual(expected);

      if (mutates) {
        expect(storage.setItem).toHaveBeenCalledWith(`${key}_corrupt_1700000000000`, raw);
        expect(storage.removeItem).toHaveBeenCalledWith(key);
        expect(storage.data.has(key)).toBe(false);
      } else {
        expect(storage.setItem).not.toHaveBeenCalled();
        expect(storage.removeItem).not.toHaveBeenCalled();
      }

      if (throwOnGet) {
        expect(console.warn).toHaveBeenCalledWith(
          '[TEST] Failed to read custom order from storage:',
          expect.objectContaining({
            key,
            error: expect.stringContaining('<USER_DIR>'),
            stack: expect.stringContaining('<USER_DIR>'),
          })
        );
        const logged = vi.mocked(console.warn).mock.calls[0][1] as {
          key: string;
          error: string;
          stack?: string;
        };
        expect(logged.error).not.toContain('alice');
        expect(logged.stack).not.toContain('alice');
      }
    });

    it.each([
      { warnOnNewerVersion: false, expectsWarn: false },
      { warnOnNewerVersion: true, expectsWarn: true },
    ])('respects warnOnNewerVersion=$warnOnNewerVersion for future schemaVersion', ({
      warnOnNewerVersion,
      expectsWarn,
    }) => {
      const storage = createMockStorage({
        yumeshelf_collapsed_folders: JSON.stringify({ schemaVersion: 4, collapsed: ['a'] }),
      });

      const result = readVersionedStringListWithStatus(storage, 'yumeshelf_collapsed_folders', {
        payloadField: 'collapsed',
        warnOnNewerVersion,
        logPrefix: '[FolderAccordion]',
      });

      expect(result).toEqual({ status: 'future', items: [], schemaVersion: 4 });
      if (expectsWarn) {
        expect(console.warn).toHaveBeenCalledWith(
          '[FolderAccordion] Ignoring collapsed folders with newer schemaVersion:',
          { schemaVersion: 4 }
        );
      } else {
        expect(console.warn).not.toHaveBeenCalled();
      }
    });

    it('returns quarantined and logs sanitized warning when removeItem throws in finally', () => {
      const key = 'yumeshelf_collapsed_folders';
      const storage = createMockStorage({ [key]: '{bad' });
      vi.mocked(storage.removeItem).mockImplementation(() => {
        throw new Error('Remove denied at /Users/bob/Library/Application Support');
      });

      const result = readVersionedStringListWithStatus(
        storage,
        key,
        { payloadField: 'collapsed', logPrefix: '[FolderAccordion]' },
        () => 555
      );

      expect(result).toEqual({ status: 'quarantined', items: [] });
      expect(storage.setItem).toHaveBeenCalledWith(`${key}_corrupt_555`, '{bad');
      expect(console.warn).toHaveBeenCalledWith(
        '[FolderAccordion] Failed to remove corrupt collapsed folders key:',
        expect.objectContaining({
          error: expect.stringContaining('<USER_DIR>'),
        })
      );
      const logged = vi.mocked(console.warn).mock.calls[1][1] as { error: string };
      expect(logged.error).not.toContain('bob');
    });

    it('readVersionedStringList returns only items array', () => {
      const storage = createMockStorage({
        yumeshelf_custom_order: JSON.stringify({ schemaVersion: 1, order: ['x', 'y'] }),
      });
      expect(
        readVersionedStringList(storage, 'yumeshelf_custom_order', { payloadField: 'order' })
      ).toEqual(['x', 'y']);
    });
  });

  describe('writeVersionedStringList', () => {
    it('returns true and writes canonical v1 envelope', () => {
      const storage = createMockStorage();
      const ok = writeVersionedStringList(storage, 'yumeshelf_custom_order', ['a', ' ', 'b'], {
        payloadField: 'order',
        logPrefix: '[TEST]',
      });

      expect(ok).toBe(true);
      expect(JSON.parse(storage.data.get('yumeshelf_custom_order')!)).toEqual({
        schemaVersion: 1,
        order: ['a', 'b'],
      });
    });

    it('returns false and preserves storage when existing integer schemaVersion > 1', () => {
      const future = JSON.stringify({ schemaVersion: 3, order: ['future'] });
      const storage = createMockStorage({ yumeshelf_custom_order: future });

      const ok = writeVersionedStringList(storage, 'yumeshelf_custom_order', ['a'], {
        payloadField: 'order',
        logPrefix: '[TEST]',
      });

      expect(ok).toBe(false);
      expect(storage.setItem).not.toHaveBeenCalled();
      expect(storage.data.get('yumeshelf_custom_order')).toBe(future);
    });

    it.each([
      { label: '1.5', raw: JSON.stringify({ schemaVersion: 1.5, order: ['x'] }) },
      { label: 'Infinity (1e309)', raw: '{"schemaVersion":1e309,"order":["x"]}' },
    ])('overwrites malformed non-integer/non-finite schemaVersion ($label) instead of aborting write', ({
      raw,
    }) => {
      const storage = createMockStorage({ yumeshelf_custom_order: raw });

      const ok = writeVersionedStringList(storage, 'yumeshelf_custom_order', ['fixed'], {
        payloadField: 'order',
        logPrefix: '[TEST]',
      });

      expect(ok).toBe(true);
      expect(JSON.parse(storage.data.get('yumeshelf_custom_order')!)).toEqual({
        schemaVersion: 1,
        order: ['fixed'],
      });
      expect(console.warn).not.toHaveBeenCalled();
    });

    it('returns false and logs sanitized warning when setItem throws', () => {
      const storage = createMockStorage();
      vi.mocked(storage.setItem).mockImplementation(() => {
        throw new Error('Quota failed at C:\\Users\\carol\\AppData');
      });

      const ok = writeVersionedStringList(storage, 'yumeshelf_custom_order', ['a'], {
        payloadField: 'order',
        logPrefix: '[TEST]',
      });

      expect(ok).toBe(false);
      expect(console.warn).toHaveBeenCalledWith(
        '[TEST] Failed to persist custom order:',
        expect.objectContaining({
          error: expect.stringContaining('<USER_DIR>'),
        })
      );
      const logged = vi.mocked(console.warn).mock.calls[0][1] as { error: string };
      expect(logged.error).not.toContain('carol');
    });
  });
});
