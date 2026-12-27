import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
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
  ['GameRunnerService', 'function'],
  ['detectInstalledRunners', 'function'],
  ['resolveGameLaunch', 'function'],
  ['determineRunnerMode', 'function'],
  ['ensurePosixExecutablePermissions', 'function'],
  ['isLinuxExecutable', 'function'],
  ['normalizeGlobalRunnerSettings', 'function'],
  ['normalizeGameRunnerConfig', 'function'],
  ['DEFAULT_GLOBAL_RUNNER_SETTINGS', 'object'],
  ['MAX_CUSTOM_RUNNERS', 'number'],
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

  it('forwards access(filePath, mode) on both native and injected fs branches in dist/node.{js,cjs}', async () => {
    const esmNode = (await import('../dist/node.js')) as {
      createNodeLibraryFileSystem: (impl?: Record<string, unknown> | null) => {
        access?: (filePath: string, mode?: number) => Promise<void>;
      };
    };
    const cjsNode = require('../dist/node.cjs') as typeof esmNode;

    for (const [label, mod] of [
      ['ESM', esmNode],
      ['CJS', cjsNode],
    ] as const) {
      const calls: Array<{ args: unknown[] }> = [];
      const injectedFs = mod.createNodeLibraryFileSystem({
        async access(...args: unknown[]) {
          calls.push({ args });
        },
      });
      await injectedFs.access?.('/tmp/probe', fs.constants.X_OK);
      await injectedFs.access?.('/tmp/probe', undefined);
      assert.deepEqual(calls, [
        { args: ['/tmp/probe', fs.constants.X_OK] },
        { args: ['/tmp/probe'] },
      ], `${label} injected access must forward mode only when defined`);

      if (process.platform !== 'win32') {
        const tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'yume-lib-access-'));
        const tmpFile = path.join(tmpDir, 'exec.bin');
        try {
          await fsPromises.writeFile(tmpFile, 'data', { mode: 0o644 });
          const nativeFs = mod.createNodeLibraryFileSystem(null);
          await nativeFs.access?.(tmpFile, undefined);
          await assert.rejects(
            () => nativeFs.access!(tmpFile, fs.constants.X_OK),
            `${label} native access with X_OK must reject on non-executable file`
          );
          await fsPromises.chmod(tmpFile, 0o755);
          await nativeFs.access?.(tmpFile, fs.constants.X_OK);
        } finally {
          await fsPromises.rm(tmpDir, { recursive: true, force: true });
        }
      }
    }
  });

  it('supports clamped 2-argument numeric handle.read(offset, length) in dist/node.{js,cjs}', async () => {
    const esmNode = (await import('../dist/node.js')) as {
      createNodeLibraryFileSystem: (impl?: null) => {
        open: (filePath: string, flags: string) => Promise<{
          read: (offset: number, length: number) => Promise<{ bytesRead: number; buffer: Buffer }>;
          close: () => Promise<void>;
        }>;
      };
    };
    const cjsNode = require('../dist/node.cjs') as typeof esmNode;

    const tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'yume-lib-handle-'));
    const tmpFile = path.join(tmpDir, 'bytes.bin');
    const content = Buffer.from([0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80, 0x90, 0xa0]);
    try {
      await fsPromises.writeFile(tmpFile, content);
      for (const [label, mod] of [
        ['ESM', esmNode],
        ['CJS', cjsNode],
      ] as const) {
        const nodeFs = mod.createNodeLibraryFileSystem(null);
        const handle = await nodeFs.open(tmpFile, 'r');
        try {
          const r0 = await handle.read(0, 8);
          assert.equal(r0.bytesRead, 8, `${label} read(0, 8) bytesRead`);
          assert.deepEqual(
            r0.buffer.subarray(0, r0.bytesRead),
            content.subarray(0, 8),
            `${label} read(0, 8) content`
          );

          const r4 = await handle.read(4, 4);
          assert.equal(r4.bytesRead, 4, `${label} read(4, 4) bytesRead`);
          assert.deepEqual(
            r4.buffer.subarray(0, r4.bytesRead),
            content.subarray(4, 8),
            `${label} read(4, 4) content`
          );

          const rNeg = await handle.read(-1, 4);
          assert.equal(rNeg.bytesRead, 4, `${label} read(-1, 4) bytesRead`);
          assert.deepEqual(
            rNeg.buffer.subarray(0, rNeg.bytesRead),
            content.subarray(0, 4),
            `${label} read(-1, 4) clamps position to 0`
          );

          const rNaN = await handle.read(Number.NaN, 4);
          assert.equal(rNaN.bytesRead, 4, `${label} read(NaN, 4) bytesRead`);
          assert.deepEqual(
            rNaN.buffer.subarray(0, rNaN.bytesRead),
            content.subarray(0, 4),
            `${label} read(NaN, 4) clamps position to 0`
          );
        } finally {
          await handle.close();
        }
      }
    } finally {
      await fsPromises.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
