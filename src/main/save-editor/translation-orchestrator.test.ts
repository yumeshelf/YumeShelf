/// <reference types="node" />
import type * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { SaveEditorTranslationConfig } from '@yumeshelf/translator/types';

vi.mock('electron', () => ({
  app: undefined,
}));

import { createSaveEditorService } from './index';
import { FileTranslationCache, createNodeTranslationCacheFs } from '@yumeshelf/translator/file-cache';
import {
  TranslationSecretStore,
  type SafeStorageLike,
  type SecretStoreFsPromises,
} from './translation-secret-store';
import { createSaveEditorTranslationOrchestrator } from '@yumeshelf/translator';

function makeErrno(code: string, message?: string): NodeJS.ErrnoException {
  const err = new Error(message ?? `${code}: error`) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

function createMemoryFs() {
  const files = new Map<string, Buffer>();
  const dirs = new Set<string>();

  const promises = {
    mkdir: vi.fn(async (p: string) => {
      dirs.add(path.resolve(p));
    }),
    access: vi.fn(async (p: string) => {
      const norm = path.resolve(p);
      if (!files.has(norm) && !dirs.has(norm)) throw makeErrno('ENOENT');
    }),
    readFile: vi.fn(async (p: string, encoding?: BufferEncoding) => {
      const norm = path.resolve(p);
      const buf = files.get(norm);
      if (!buf) throw makeErrno('ENOENT');
      return encoding ? buf.toString(encoding) : Buffer.from(buf);
    }),
    open: vi.fn(async (p: string) => {
      const norm = path.resolve(p);
      let written = Buffer.alloc(0);
      return {
        writeFile: vi.fn(async (data: Buffer | string) => {
          written = Buffer.isBuffer(data) ? Buffer.from(data) : Buffer.from(data, 'utf8');
        }),
        sync: vi.fn(async () => {}),
        close: vi.fn(async () => {
          files.set(norm, written);
        }),
      };
    }),
    rename: vi.fn(async (src: string, dest: string) => {
      const ns = path.resolve(src);
      const nd = path.resolve(dest);
      const buf = files.get(ns);
      if (!buf) throw makeErrno('ENOENT');
      files.delete(ns);
      files.set(nd, buf);
    }),
    unlink: vi.fn(async (p: string) => {
      const norm = path.resolve(p);
      if (!files.has(norm)) throw makeErrno('ENOENT');
      files.delete(norm);
    }),
    stat: vi.fn(async (p: string) => {
      const norm = path.resolve(p);
      const buf = files.get(norm);
      if (!buf) throw makeErrno('ENOENT');
      return { isFile: () => true, size: buf.byteLength, mtimeMs: 0, mode: 0o644 };
    }),
    readdir: vi.fn(async (p: string) => {
      const norm = path.resolve(p);
      if (!dirs.has(norm)) throw makeErrno('ENOENT');
      return [...files.keys()]
        .filter((k) => path.dirname(k) === norm)
        .map((k) => path.basename(k));
    }),
  };

  return { files, dirs, promises };
}

function createFakeSafeStorage(): SafeStorageLike {
  const prefix = Buffer.from('ENCv1:');
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plainText: string) => Buffer.concat([prefix, Buffer.from(plainText, 'utf8')]),
    decryptString: (encrypted: Buffer) => {
      if (!encrypted.subarray(0, prefix.length).equals(prefix)) {
        throw new Error('Invalid ciphertext');
      }
      return encrypted.subarray(prefix.length).toString('utf8');
    },
  };
}

function createTestHarness(initialConfig: SaveEditorTranslationConfig = { provider: 'google-gtx' }) {
  const mem = createMemoryFs();
  const translationsDir = path.resolve('/mock-user-data');
  let activeConfig: SaveEditorTranslationConfig = initialConfig;

  const libraryState = {
    getGameRecord: vi.fn(),
    resolveLibraryConfig: vi.fn(async () => ({ saveEditorTranslation: activeConfig })),
    updateLibraryConfig: vi.fn(async (updates: { saveEditorTranslation?: SaveEditorTranslationConfig }) => {
      if (updates.saveEditorTranslation) {
        activeConfig = updates.saveEditorTranslation;
      }
      return { saveEditorTranslation: activeConfig };
    }),
  };

  const translationCache = new FileTranslationCache({
    translationsDir,
    fileSystem: createNodeTranslationCacheFs(mem.promises as unknown as typeof fs.promises),
    nowProvider: () => 1700000000000,
  });

  const secretStore = new TranslationSecretStore({
    safeStorage: createFakeSafeStorage(),
    secretsFilePath: path.join(translationsDir, 'save_editor_translation_secrets.enc'),
    fsPromises: mem.promises as unknown as SecretStoreFsPromises,
    nowProvider: () => 1700000000000,
  });

  const saveEditorService = createSaveEditorService({
    libraryState,
    saveFolderResolver: { resolveSaveFolder: vi.fn() },
    translationsDir,
    translationCache,
    fsPromises: mem.promises as unknown as typeof fs.promises,
    nowProvider: () => 1700000000000,
  });

  return { mem, translationsDir, libraryState, translationCache, secretStore, saveEditorService };
}

describe('SaveEditorTranslationOrchestrator (Real Pipeline + Cache + SecretStore)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shares FileTranslationCache with SaveEditorService so translateBatch and clearCache stay immediately consistent', async () => {
    const { libraryState, translationCache, secretStore, saveEditorService } = createTestHarness();

    const fetchFn: typeof fetch = vi.fn(async () => {
      return new Response(JSON.stringify([[['Health\n', 'HP'], ['Mana', 'MP']]]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const orchestrator = createSaveEditorTranslationOrchestrator({
      libraryState,
      secretStore,
      translationCache,
      fetchFn,
      sleep: async () => {},
    });

    const result = await orchestrator.translateBatch(['HP', 'MP'], 'en');
    expect(result).toEqual({ HP: 'Health', MP: 'Mana' });

    // Immediately visible to SaveEditorService.loadTranslations()
    expect(await saveEditorService.loadTranslations('en')).toEqual({ HP: 'Health', MP: 'Mana' });

    const stats = await orchestrator.getCacheStats('en');
    expect(stats.totalEntries).toBe(2);

    // clearCache clears what SaveEditorService.loadTranslations() returns
    await orchestrator.clearCache('en');
    expect(await saveEditorService.loadTranslations('en')).toEqual({});
  });
});
