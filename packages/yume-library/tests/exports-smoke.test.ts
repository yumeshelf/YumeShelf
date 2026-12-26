import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

const EXPECTED_ROOT_EXPORTS: ReadonlyArray<readonly [string, string]> = [
  ['LibraryError', 'function'],
  ['NOOP_LOGGER', 'object'],
  ['isSensitiveLogKey', 'function'],
  ['CategoryStore', 'function'],
  ['CURRENT_SCHEMA_VERSION', 'number'],
  ['MAX_COMMITTED_SESSION_IDS', 'number'],
  ['runStorageMigrations', 'function'],
  ['canonicalizeStoredGames', 'function'],
  ['mergeStoredGameRecords', 'function'],
  ['buildLogicalGameId', 'function'],
  ['buildInstanceId', 'function'],
  ['buildArchiveRestoreMap', 'function'],
  ['buildLogicalGames', 'function'],
  ['normalizeGameRecord', 'function'],
  ['normalizeGameAddons', 'function'],
  ['mergeGameAddons', 'function'],
  ['normalizeLibraryConfigShape', 'function'],
  ['resolveLibraryConfig', 'function'],
  ['setupLibrary', 'function'],
  ['addLibraryPath', 'function'],
  ['removeLibraryPath', 'function'],
  ['changeLibraryPath', 'function'],
  ['updateLibraryConfig', 'function'],
  ['setFolderAlias', 'function'],
  ['resolveLibraryFolderToOpen', 'function'],
  ['loadGamesForConfig', 'function'],
  ['createLibraryStore', 'function'],
  ['renameGame', 'function'],
  ['toggleFavorite', 'function'],
  ['getGameRecord', 'function'],
  ['setSaveFolderOverride', 'function'],
  ['getGameEs3Password', 'function'],
  ['setGameEs3Password', 'function'],
  ['hideGame', 'function'],
  ['unhideGame', 'function'],
  ['listHiddenGames', 'function'],
  ['setGameAddonConfig', 'function'],
  ['removeGameAddonConfig', 'function'],
  ['pruneAddonFromAllGames', 'function'],
  ['addPlaytime', 'function'],
  ['finalizeTrackedSession', 'function'],
  ['addManualGameCore', 'function'],
];

const EXPECTED_DIST_ARTIFACTS: readonly string[] = [
  '../dist/index.d.ts',
  '../dist/index.js',
  '../dist/index.cjs',
  '../dist/identity/index.d.ts',
  '../dist/identity.js',
  '../dist/identity.cjs',
  '../dist/node.d.ts',
  '../dist/node.js',
  '../dist/node.cjs',
];

const NODE_BUILTIN_SPECIFIER_RE =
  /(?:\bfrom\s+['"]|\bimport\s*\(\s*['"]|\brequire\s*\(\s*['"])(?:node:|(?:fs|path|crypto|os|util|stream|buffer|module|events)(?:\/|['"]))/;

describe('@yumeshelf/library exports smoke & browser purity', () => {
  it('emits all 9 required built artifacts', () => {
    for (const relPath of EXPECTED_DIST_ARTIFACTS) {
      const absPath = fileURLToPath(new URL(relPath, import.meta.url));
      assert.equal(fs.existsSync(absPath), true, `Missing required artifact: ${relPath}`);
    }
  });

  it('exposes identical root exports in ESM and CJS with cross-format LibraryError instanceof', async () => {
    const esmExports = (await import('../dist/index.js')) as Record<string, unknown>;
    const cjsExports = require('../dist/index.cjs') as Record<string, unknown>;

    for (const [label, mod] of [
      ['ESM', esmExports],
      ['CJS', cjsExports],
    ] as const) {
      for (const [exportName, expectedType] of EXPECTED_ROOT_EXPORTS) {
        assert.equal(
          typeof mod[exportName],
          expectedType,
          `${label} root export "${exportName}" must be typeof ${expectedType}`
        );
      }
    }

    const EsmLibraryError = esmExports.LibraryError as new (
      code: string,
      message: string
    ) => Error & { code: string };
    const CjsLibraryError = cjsExports.LibraryError as new (
      code: string,
      message: string
    ) => Error & { code: string };

    const esmErr = new EsmLibraryError('IO_ERROR', 'esm boom');
    const cjsErr = new CjsLibraryError('IO_ERROR', 'cjs boom');
    assert.ok(esmErr instanceof CjsLibraryError);
    assert.ok(cjsErr instanceof EsmLibraryError);
  });

  it('exports getExecutableStem from ./identity and createNodeLibraryFileSystem from ./node in both ESM and CJS', async () => {
    const identitySpecifier: string = '../dist/identity.js';
    const esmIdentity = (await import(identitySpecifier)) as Record<string, unknown>;
    const cjsIdentity = require('../dist/identity.cjs') as Record<string, unknown>;
    assert.equal(typeof esmIdentity.getExecutableStem, 'function');
    assert.equal(typeof cjsIdentity.getExecutableStem, 'function');

    const esmNode = (await import('../dist/node.js')) as Record<string, unknown>;
    const cjsNode = require('../dist/node.cjs') as Record<string, unknown>;
    assert.equal(typeof esmNode.createNodeLibraryFileSystem, 'function');
    assert.equal(typeof cjsNode.createNodeLibraryFileSystem, 'function');

    const esmFs = (esmNode.createNodeLibraryFileSystem as (arg: null) => { isNativeNodeFs?: true })(null);
    const cjsFs = (cjsNode.createNodeLibraryFileSystem as (arg: null) => { isNativeNodeFs?: true })(null);
    assert.equal(esmFs.isNativeNodeFs, true);
    assert.equal(cjsFs.isNativeNodeFs, true);
  });

  it('contains zero node:* or bare Node built-in imports in dist/identity.js and dist/identity.cjs', () => {
    for (const relPath of ['../dist/identity.js', '../dist/identity.cjs'] as const) {
      const absPath = fileURLToPath(new URL(relPath, import.meta.url));
      const source = fs.readFileSync(absPath, 'utf8');
      assert.equal(
        NODE_BUILTIN_SPECIFIER_RE.test(source),
        false,
        `${relPath} must not import node:* or bare Node built-in modules`
      );
    }
  });
});
