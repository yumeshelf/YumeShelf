/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AppBundleInspector,
  WRAPPER_DIRECTORY_NAMES,
  collectCandidateDirectories,
  collectGameCandidatesDetailed,
  createConcurrencyLimiter,
  dedupeCandidates,
  isAbortError,
  isAutoHiddenExecutable,
  isDescendantPath,
  isRecognizedExecutable,
  normalizePathForComparison,
  resolveAppBundleExecutable,
  resolveGameTitle,
  resolveRpgMakerTitle,
  resolveUnityTitle,
  type EngineLogger,
  type IFileSystem,
  type ScannerDirEntry,
  type ScannerFileSystem,
  type TitleResolverFileSystem,
} from '../dist/index.js';

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDirEntry(
  name: string,
  opts: { isFile?: boolean; isDirectory?: boolean; isSymbolicLink?: boolean }
): ScannerDirEntry & { isDirectory(): boolean } {
  return {
    name,
    isFile: () => Boolean(opts.isFile),
    isDirectory: () => Boolean(opts.isDirectory),
    isSymbolicLink: () => Boolean(opts.isSymbolicLink),
  };
}

function createVfs(
  tree: Record<string, ReadonlyArray<ScannerDirEntry & { isDirectory(): boolean }>>,
  files: Record<string, string | Buffer> = {}
): ScannerFileSystem &
  TitleResolverFileSystem & { readPaths: string[]; readdirPaths: string[] } {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
  const treeMap = new Map<string, ReadonlyArray<ScannerDirEntry & { isDirectory(): boolean }>>();
  for (const [k, v] of Object.entries(tree)) {
    treeMap.set(norm(k), v);
  }
  const fileMap = new Map<string, string | Buffer>();
  for (const [k, v] of Object.entries(files)) {
    fileMap.set(norm(k), v);
  }
  const readPaths: string[] = [];
  const readdirPaths: string[] = [];
  return {
    readPaths,
    readdirPaths,
    async readdir(dirPath: string) {
      readdirPaths.push(dirPath);
      const entries = treeMap.get(norm(dirPath));
      if (!entries) {
        const err = new Error(`ENOENT: ${dirPath}`) as NodeJS.ErrnoException;
        err.code = 'ENOENT';
        throw err;
      }
      return entries;
    },
    async stat(filePath: string) {
      const key = norm(filePath);
      if (treeMap.has(key)) {
        return { size: 0, mode: 0o040755, isFile: () => false, isDirectory: () => true };
      }
      const file = fileMap.get(key);
      if (file !== undefined) {
        const len = Buffer.isBuffer(file) ? file.length : Buffer.byteLength(file);
        return { size: len, mode: 0o100755, isFile: () => true, isDirectory: () => false };
      }
      const err = new Error(`ENOENT: ${filePath}`) as NodeJS.ErrnoException;
      err.code = 'ENOENT';
      throw err;
    },
    async exists(filePath: string) {
      const key = norm(filePath);
      return treeMap.has(key) || fileMap.has(key);
    },
    async readFile(filePath: string, encoding?: BufferEncoding) {
      readPaths.push(filePath);
      const file = fileMap.get(norm(filePath));
      if (file === undefined) {
        const err = new Error(`ENOENT: ${filePath}`) as NodeJS.ErrnoException;
        err.code = 'ENOENT';
        throw err;
      }
      if (encoding) {
        return Buffer.isBuffer(file) ? file.toString(encoding) : file;
      }
      return Buffer.isBuffer(file) ? file : Buffer.from(file);
    },
  };
}

describe('executable-scanner and title-resolver (@yumeshelf/engine)', () => {
  it('unifies WRAPPER_DIRECTORY_NAMES with canonical entries', () => {
    for (const name of [
      'app',
      'bin',
      'binaries',
      'build',
      'data',
      'game',
      'games',
      'linux',
      'linux64',
      'release',
      'runtime',
      'win32',
      'win64',
      'windows',
      'www',
      'x64',
      'x86',
      'x86_64',
    ]) {
      assert.equal(WRAPPER_DIRECTORY_NAMES.has(name), true, `Missing wrapper name: ${name}`);
    }
  });

  it('tracks wrapped-game engineExePath, isAutoHiddenExecutable, and Linux case-sensitive non-collision', async () => {
    const vfs = createVfs({
      '/Games': [
        makeDirEntry('MyGame', { isDirectory: true }),
        makeDirEntry('mygame', { isDirectory: true }),
      ],
      '/Games/MyGame': [
        makeDirEntry('Launcher.exe', { isFile: true }),
        makeDirEntry('bin', { isDirectory: true }),
      ],
      '/Games/MyGame/bin': [makeDirEntry('Engine.x86_64', { isFile: true })],
      '/Games/mygame': [makeDirEntry('Game.x86_64', { isFile: true })],
    });

    const result = await collectGameCandidatesDetailed(vfs, '/Games', '/Games', 0, 5, 'linux');
    assert.equal(result.hadRootError, false);
    assert.deepEqual(result.unreadableDirs, []);
    assert.equal(result.candidates.length, 2);

    const deduped = dedupeCandidates(result.candidates, 'linux');
    assert.equal(deduped.length, 2);
    assert.notEqual(
      normalizePathForComparison('/Games/MyGame', 'linux'),
      normalizePathForComparison('/Games/mygame', 'linux')
    );

    const wrapped = deduped.find((c) => c.folderPath === '/Games/MyGame');
    assert.ok(wrapped);
    assert.equal(wrapped.exePath, '/Games/MyGame/Launcher.exe');
    assert.equal(wrapped.engineExePath, '/Games/MyGame/bin/Engine.x86_64');

    const vfsWinWrapped = createVfs({
      '/Games': [makeDirEntry('Wrapped', { isDirectory: true })],
      '/Games/Wrapped': [
        makeDirEntry('Launcher.exe', { isFile: true }),
        makeDirEntry('data', { isDirectory: true }),
      ],
      '/Games/Wrapped/data': [makeDirEntry('Core.exe', { isFile: true })],
    });
    const wrappedRes = await collectGameCandidatesDetailed(
      vfsWinWrapped,
      '/Games',
      '/Games',
      0,
      5,
      'win32'
    );
    assert.equal(wrappedRes.candidates.length, 1);
    assert.equal(wrappedRes.candidates[0].exePath.replace(/\\/g, '/'), '/Games/Wrapped/Launcher.exe');
    assert.equal(
      wrappedRes.candidates[0].engineExePath?.replace(/\\/g, '/'),
      '/Games/Wrapped/data/Core.exe'
    );

    assert.equal(isAutoHiddenExecutable('C:\\Games\\Game\\BepInEx\\helper.exe', 'win32'), true);
    assert.equal(isAutoHiddenExecutable('/games/vc_redist.x64.exe', 'linux'), true);
    assert.equal(isAutoHiddenExecutable('/games/Main.x86_64', 'linux'), false);
  });

  it(
    'completes 3-level nested scan with maxScanConcurrency: 1 without deadlock',
    { timeout: 2000 },
    async () => {
      let active = 0;
      let maxActive = 0;
      const base = createVfs({
        '/lib': [makeDirEntry('cat', { isDirectory: true })],
        '/lib/cat': [makeDirEntry('sub', { isDirectory: true })],
        '/lib/cat/sub': [makeDirEntry('mytitle', { isDirectory: true })],
        '/lib/cat/sub/mytitle': [makeDirEntry('Game.x86_64', { isFile: true })],
      });
      const fs: ScannerFileSystem = {
        async readdir(dirPath, options) {
          active++;
          maxActive = Math.max(maxActive, active);
          try {
            await Promise.resolve();
            return await base.readdir(dirPath, options);
          } finally {
            active--;
          }
        },
        stat: base.stat,
      };

      const result = await collectGameCandidatesDetailed(fs, '/lib', '/lib', 0, 5, 'linux', {
        maxScanConcurrency: 1,
      });
      assert.equal(result.candidates.length, 1);
      assert.equal(result.candidates[0].folderPath, '/lib/cat/sub/mytitle');
      assert.ok(maxActive <= 1, `Expected maxActive <= 1, got ${maxActive}`);
    }
  );

  it('bounds concurrent readdir calls using deterministic barrier', async () => {
    let active = 0;
    let maxActive = 0;
    const firstTwoStarted = createDeferred<void>();
    const releaseFirstTwo = createDeferred<void>();
    let entered = 0;

    const tree: Record<string, ReadonlyArray<ScannerDirEntry & { isDirectory(): boolean }>> = {
      '/lib': [
        makeDirEntry('g1', { isDirectory: true }),
        makeDirEntry('g2', { isDirectory: true }),
        makeDirEntry('g3', { isDirectory: true }),
        makeDirEntry('g4', { isDirectory: true }),
      ],
      '/lib/g1': [makeDirEntry('g1.x86_64', { isFile: true })],
      '/lib/g2': [makeDirEntry('g2.x86_64', { isFile: true })],
      '/lib/g3': [makeDirEntry('g3.x86_64', { isFile: true })],
      '/lib/g4': [makeDirEntry('g4.x86_64', { isFile: true })],
    };
    const base = createVfs(tree);
    const fs: ScannerFileSystem = {
      async readdir(dirPath, options) {
        if (dirPath !== '/lib') {
          active++;
          maxActive = Math.max(maxActive, active);
          entered++;
          if (entered === 2) {
            firstTwoStarted.resolve();
          }
          if (entered <= 2) {
            await releaseFirstTwo.promise;
          }
          try {
            return await base.readdir(dirPath, options);
          } finally {
            active--;
          }
        }
        return base.readdir(dirPath, options);
      },
      stat: base.stat,
    };

    const scanPromise = collectGameCandidatesDetailed(fs, '/lib', '/lib', 0, 2, 'linux', {
      maxScanConcurrency: 2,
    });
    await firstTwoStarted.promise;
    assert.equal(active, 2);
    releaseFirstTwo.resolve();
    const res = await scanPromise;
    assert.equal(res.candidates.length, 4);
    assert.equal(maxActive, 2);
  });

  it('rejects aborted queued waiter on createConcurrencyLimiter without leaking permits', async () => {
    const limiter = createConcurrencyLimiter(1);
    const gate = createDeferred<void>();
    const controllerB = new AbortController();

    const taskA = limiter.run(async () => {
      await gate.promise;
      return 'A';
    });

    const taskB = limiter.run(async () => 'B', controllerB.signal);
    const taskC = limiter.run(async () => 'C');

    controllerB.abort(new DOMException('Cancelled B', 'AbortError'));
    await assert.rejects(taskB, (err: unknown) => isAbortError(err));

    gate.resolve();
    assert.equal(await taskA, 'A');
    assert.equal(await taskC, 'C');

    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(
      limiter.run(async () => 'never', preAborted.signal),
      (err: unknown) => isAbortError(err)
    );
  });

  it('rethrows AbortError mid-readdir, stat, and .app probe instead of swallowing', async () => {
    const abortErr = new DOMException('Aborted', 'AbortError');
    const controller1 = new AbortController();

    const abortReaddirFs: ScannerFileSystem = {
      async readdir() {
        controller1.abort(abortErr);
        throw abortErr;
      },
    };
    await assert.rejects(
      collectGameCandidatesDetailed(abortReaddirFs, '/lib', '/lib', 0, 3, 'linux', {
        signal: controller1.signal,
      }),
      (err: unknown) => isAbortError(err, controller1.signal)
    );

    const controller2 = new AbortController();
    const abortStatFs: ScannerFileSystem = {
      async readdir() {
        return [];
      },
      async stat() {
        controller2.abort(abortErr);
        throw abortErr;
      },
    };
    await assert.rejects(
      isRecognizedExecutable(makeDirEntry('linuxbin', { isFile: true }), '/lib', abortStatFs, 'linux', {
        signal: controller2.signal,
      }),
      (err: unknown) => isAbortError(err, controller2.signal)
    );

    const controller3 = new AbortController();
    const abortAppFs: ScannerFileSystem = {
      async readdir() {
        return [];
      },
      async stat() {
        controller3.abort(abortErr);
        throw abortErr;
      },
    };
    await assert.rejects(
      resolveAppBundleExecutable('/lib/Game.app', abortAppFs, 'darwin', controller3.signal),
      (err: unknown) => isAbortError(err, controller3.signal)
    );
  });

  it('skips symlinked dirs, traversal/control-char names, and escaping .app CFBundleExecutable entries', async () => {
    const debugEvents: Array<string> = [];
    const logger: EngineLogger = {
      debug: (msg) => {
        debugEvents.push(msg);
      },
    };
    const vfs = createVfs({
      '/lib': [
        makeDirEntry('cycle_link', { isDirectory: true, isSymbolicLink: true }),
        makeDirEntry('../escape', { isDirectory: true }),
        makeDirEntry('a/b', { isDirectory: true }),
        makeDirEntry('bad\0dir', { isDirectory: true }),
        makeDirEntry('valid', { isDirectory: true }),
      ],
      '/lib/valid': [makeDirEntry('Play.x86_64', { isFile: true })],
    });

    const res = await collectGameCandidatesDetailed(vfs, '/lib', '/lib', 0, 5, 'linux', { logger });
    assert.equal(res.candidates.length, 1);
    assert.equal(res.candidates[0].folderPath, '/lib/valid');
    assert.deepEqual(vfs.readdirPaths, ['/lib', '/lib/valid']);
    assert.ok(debugEvents.includes('skipped_scan_dir_entry'));

    const origFromPath = AppBundleInspector.fromPath;
    try {
      AppBundleInspector.fromPath = async () => ({
        bundlePath: '/lib/Escape.app',
        executablePath: '/etc/passwd',
        executableName: 'passwd',
        bundleIdentifier: null,
        bundleName: null,
        displayName: null,
      });
      const escaped = await resolveAppBundleExecutable(
        '/lib/Escape.app',
        createVfs({ '/lib/Escape.app': [] }),
        'darwin',
        undefined,
        logger
      );
      assert.equal(escaped, null);
    } finally {
      AppBundleInspector.fromPath = origFromPath;
    }

    const symlinkBundle = await isRecognizedExecutable(
      makeDirEntry('Evil.app', { isDirectory: true, isSymbolicLink: true }),
      '/lib',
      vfs,
      'darwin',
      { logger }
    );
    assert.equal(symlinkBundle.isExecutable, false);
  });

  it('rejects traversal and over-length preferredLocale with zero readFile calls outside dir', async () => {
    const dir = '/games/MyRpg';
    const vfs = createVfs(
      {
        [dir]: [makeDirEntry('data', { isDirectory: true })],
      },
      {
        '/etc/System.json': JSON.stringify({ gameTitle: 'DEC_ETC' }),
        '/windows/System.json': JSON.stringify({ gameTitle: 'DEC_WIN' }),
        '/games/secret/System.json': JSON.stringify({ gameTitle: 'DEC_SECRET' }),
      }
    );

    const maliciousLocales = [
      '../../etc',
      '..\\..\\windows',
      'EN/../../secret',
      'en\0',
      'a'.repeat(36),
    ];

    for (const locale of maliciousLocales) {
      vfs.readPaths.length = 0;
      const title = await resolveRpgMakerTitle([dir], locale, vfs, 'linux');
      assert.equal(title, null);
      for (const readPath of vfs.readPaths) {
        assert.equal(
          isDescendantPath(dir, readPath, 'linux'),
          true,
          `Unexpected read outside dir for locale ${JSON.stringify(locale)}: ${readPath}`
        );
      }
    }
  });

  it('blocks symlinked and traversal/control-char Unity *_Data dirs', async () => {
    const targetDir = '/games/UnityTitle';
    const vfs = createVfs(
      {
        [targetDir]: [
          makeDirEntry('evil_Data', { isDirectory: true, isSymbolicLink: true }),
          makeDirEntry('../other_data', { isDirectory: true }),
          makeDirEntry('a/b_data', { isDirectory: true }),
          makeDirEntry('bad\0_data', { isDirectory: true }),
          makeDirEntry('bad\r_data', { isDirectory: true }),
          makeDirEntry('bad\n_data', { isDirectory: true }),
        ],
      },
      {
        '/games/other_data/app.info': 'Studio\nWrongTitle',
        '/games/UnityTitle/evil_Data/app.info': 'Studio\nEvilTitle',
      }
    );

    const title = await resolveUnityTitle([targetDir], vfs, 'linux');
    assert.equal(title, null);
    assert.deepEqual(vfs.readPaths, []);
  });

  it('validates isDescendantPath across empty, control-char, darwin NFC/case, and sibling escapes', () => {
    assert.equal(isDescendantPath('', '/games/a', 'linux'), false);
    assert.equal(isDescendantPath('/games/a', '', 'linux'), false);
    assert.equal(isDescendantPath('/games/a', '/games/a/b\0c', 'linux'), false);
    assert.equal(isDescendantPath('/games/a', '/games/a/b\rc', 'linux'), false);
    assert.equal(isDescendantPath('/games/a', '/games/a/b\nc', 'linux'), false);
    assert.equal(isDescendantPath('/games/a', '/games/a/..foo', 'linux'), true);
    assert.equal(isDescendantPath('/games/a', '/games/ab', 'linux'), false);
    assert.equal(isDescendantPath('/Games/Caf\u00e9', '/games/cafe\u0301/bin/game', 'darwin'), true);
    assert.equal(isDescendantPath('/Games/Caf\u00e9', '/games/cafe\u03012/bin/game', 'darwin'), false);
  });

  it('bounds collectCandidateDirectories climbing, symlinks, and dot-segment names', async () => {
    const minimalFs: TitleResolverFileSystem = {
      async readdir(_dirPath, options) {
        assert.equal(options?.withFileTypes, true);
        return [
          { name: 'v1.0', isDirectory: () => true, isSymbolicLink: () => false },
          { name: 'MyGame.app', isDirectory: () => true, isSymbolicLink: () => false },
          { name: 'sym_dir', isDirectory: () => true, isSymbolicLink: () => true },
          { name: '.', isDirectory: () => true, isSymbolicLink: () => false },
          { name: '..', isDirectory: () => true, isSymbolicLink: () => false },
          { name: '../escape', isDirectory: () => true, isSymbolicLink: () => false },
          { name: 'a\\b', isDirectory: () => true, isSymbolicLink: () => false },
          { name: 'bad\0dir', isDirectory: () => true, isSymbolicLink: () => false },
          { name: 'bad\rdir', isDirectory: () => true, isSymbolicLink: () => false },
          { name: 'bad\ndir', isDirectory: () => true, isSymbolicLink: () => false },
        ];
      },
      async readFile() {
        throw new Error('ENOENT');
      },
    };

    const dirs = await collectCandidateDirectories('/games/AppA', '/other/bin/game', minimalFs, 'linux');
    assert.ok(dirs.includes('/other/bin'));
    assert.ok(!dirs.includes('/other'));
    assert.ok(!dirs.includes('/'));
    assert.ok(dirs.includes('/games/AppA/v1.0'));
    assert.ok(dirs.includes('/games/AppA/MyGame.app'));
    assert.ok(!dirs.some((d) => d.includes('sym_dir')));
    assert.ok(!dirs.some((d) => d.includes('escape')));
    assert.ok(!dirs.some((d) => d.includes('a\\b')));
    assert.ok(!dirs.some((d) => d.includes('\0') || d.includes('\r') || d.includes('\n')));

    const winDirs = await collectCandidateDirectories(
      'C:\\Games\\MyGame',
      'c:\\games\\mygame\\bin\\game.exe',
      minimalFs,
      'win32'
    );
    assert.ok(winDirs.includes('c:/games/mygame/bin'));
    assert.ok(winDirs.includes('c:/games/mygame'));
    assert.ok(!winDirs.includes('c:/games'));
    assert.ok(!winDirs.includes('c:/'));
  });

  it('resolves titles across win32, linux, and darwin and satisfies TitleResolverFileSystem / IFileSystem typing', async () => {
    const minimalFs: TitleResolverFileSystem = {
      async readdir() {
        return [{ name: 'data', isDirectory: () => true, isSymbolicLink: () => false }];
      },
      async readFile(filePath) {
        if (filePath.replace(/\\/g, '/').endsWith('/data/System.json')) {
          return JSON.stringify({ gameTitle: 'Cross Platform Quest' });
        }
        throw new Error('ENOENT');
      },
    };

    const fullFs: IFileSystem = {
      async open() {
        throw new Error('unused');
      },
      readFile: minimalFs.readFile,
      async stat() {
        return { size: 0, isDirectory: () => false, isFile: () => true };
      },
      async readdir() {
        return ['data'];
      },
      async exists() {
        return false;
      },
    };

    const winTitle = await resolveGameTitle({
      folderPath: 'D:\\Games\\CrossQuest',
      exePath: 'D:\\Games\\CrossQuest\\Game.exe',
      targetPlatform: 'win32',
      fs: minimalFs,
    });
    const linuxTitle = await resolveGameTitle({
      folderPath: '/games/CrossQuest',
      exePath: '/games/CrossQuest/Game.x86_64',
      targetPlatform: 'linux',
      fs: minimalFs,
    });
    const darwinTitle = await resolveGameTitle({
      folderPath: '/Applications/CrossQuest.app',
      exePath: '/Applications/CrossQuest.app/Contents/MacOS/CrossQuest',
      targetPlatform: 'darwin',
      fs: fullFs,
    });

    assert.equal(winTitle, 'Cross Platform Quest');
    assert.equal(linuxTitle, 'Cross Platform Quest');
    assert.equal(darwinTitle, 'Cross Platform Quest');
  });
});
