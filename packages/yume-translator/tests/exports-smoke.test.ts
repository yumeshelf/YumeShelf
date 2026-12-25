import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import * as rootEsm from '@yumeshelf/translator';
import * as typesEsm from '../dist/types.js';
import * as bergamotEsm from '@yumeshelf/translator/bergamot';
import * as bergamotManifestEsm from '@yumeshelf/translator/bergamot-manifest';
import * as fileCacheEsm from '@yumeshelf/translator/file-cache';

import type {
  SecretPersistenceMode,
  SecretProviderId,
  TranslationCacheFlushResult,
  TranslationCacheLanguageStats,
  TranslationCacheStats,
  TranslationCacheWithStatsPort,
  TranslationSecretStatus,
  TranslationSecretStorePort,
} from '@yumeshelf/translator';
import type { FileTranslationCache } from '@yumeshelf/translator/file-cache';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');

const NODE_BUILTIN_IMPORT_PATTERN =
  /(?:from\s+|import\s*\(|require\s*\()\s*['"](?:node:[^'"]+|fs|fs\/promises|path|crypto|events|os|http|https|stream|buffer|util|child_process|worker_threads|net|tls|url|zlib)['"]/;

describe('@yumeshelf/translator exports smoke & subpath purity', () => {
  it('declares all 5 subpaths with types first and generates required declaration files', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8')) as {
      exports: Record<string, Record<string, string> | string>;
    };

    const expectedSubpaths = ['.', './types', './bergamot', './bergamot-manifest', './file-cache'];
    for (const subpath of expectedSubpaths) {
      const entry = pkg.exports[subpath];
      assert.ok(entry && typeof entry === 'object', `missing export object for ${subpath}`);
      assert.equal(
        Object.keys(entry)[0],
        'types',
        `expected "types" to be first key in exports["${subpath}"]`
      );
      assert.ok(fs.existsSync(path.join(pkgRoot, entry.types)), `missing ${entry.types}`);
      assert.ok(fs.existsSync(path.join(pkgRoot, entry.import)), `missing ${entry.import}`);
      assert.ok(fs.existsSync(path.join(pkgRoot, entry.require)), `missing ${entry.require}`);
    }

    assert.equal(pkg.exports['./package.json'], './package.json');
    assert.ok(fs.existsSync(path.join(pkgRoot, 'dist/bergamot/manifest-browser.d.ts')));
    assert.ok(fs.existsSync(path.join(pkgRoot, 'dist/file-cache/index.d.ts')));
  });

  it('maintains ESM and CJS export key parity across all 5 subpaths', () => {
    const subpaths: Array<{ name: string; esm: Record<string, unknown>; cjsPath: string }> = [
      { name: '.', esm: rootEsm, cjsPath: '../dist/index.cjs' },
      { name: './types', esm: typesEsm, cjsPath: '../dist/types.cjs' },
      { name: './bergamot', esm: bergamotEsm, cjsPath: '../dist/bergamot.cjs' },
      {
        name: './bergamot-manifest',
        esm: bergamotManifestEsm,
        cjsPath: '../dist/bergamot-manifest.cjs',
      },
      { name: './file-cache', esm: fileCacheEsm, cjsPath: '../dist/file-cache.cjs' },
    ];

    for (const { name, esm, cjsPath } of subpaths) {
      const cjs = require(cjsPath) as Record<string, unknown>;
      const esmKeys = Object.keys(esm).sort();
      const cjsKeys = Object.keys(cjs)
        .filter((k) => k !== '__esModule')
        .sort();
      assert.deepEqual(
        cjsKeys,
        esmKeys,
        `ESM/CJS export mismatch on subpath "${name}"`
      );
    }
  });

  it('contains zero node: or bare Node builtin imports in browser-safe dist bundles', () => {
    const files = [
      'dist/index.js',
      'dist/index.cjs',
      'dist/bergamot-manifest.js',
      'dist/bergamot-manifest.cjs',
    ];

    for (const relPath of files) {
      const content = fs.readFileSync(path.join(pkgRoot, relPath), 'utf8');
      assert.equal(
        NODE_BUILTIN_IMPORT_PATTERN.test(content),
        false,
        `${relPath} must not import/require Node builtins`
      );
    }
  });

  it('preserves compile-time assignability for relocated readonly DTOs and ports', async () => {
    const providerId: SecretProviderId = 'azure';
    const mode: SecretPersistenceMode = 'os-keychain';
    const status: TranslationSecretStatus = {
      persistenceMode: mode,
      configured: { azure: true, deepl: false, openai: false },
    };
    const langStats: TranslationCacheLanguageStats = { entries: 3, bytes: 128 };
    const stats: TranslationCacheStats = {
      totalEntries: 3,
      totalBytes: 128,
      languages: { en: langStats },
    };
    const flushResult: TranslationCacheFlushResult = { ok: true };

    const checkReadonlyTypes = () => {
      // @ts-expect-error readonly property mutation
      status.persistenceMode = 'session-memory';
      // @ts-expect-error readonly property mutation
      langStats.entries = 4;
      // @ts-expect-error readonly property mutation
      stats.totalBytes = 0;
      // @ts-expect-error readonly property mutation
      flushResult.ok = false;
    };
    void checkReadonlyTypes;

    const assertCachePort = (cache: FileTranslationCache): TranslationCacheWithStatsPort => cache;
    const mockSecretStore: TranslationSecretStorePort = {
      getKey: async () => undefined,
      setKey: async () => {},
      clearKey: async () => {},
      getSecretStatus: async () => status,
    };

    assert.equal(providerId, 'azure');
    assert.equal((await mockSecretStore.getSecretStatus()).persistenceMode, 'os-keychain');
    void assertCachePort;
  });
});
