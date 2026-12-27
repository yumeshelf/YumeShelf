import * as fsPromises from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { IEnvironmentPaths } from '@yumeshelf/engine';
import {
  DEFAULT_GLOBAL_RUNNER_SETTINGS,
  GameRunnerService,
  LibraryError,
  MAX_CUSTOM_RUNNERS,
  detectInstalledRunners,
  determineRunnerMode,
  ensurePosixExecutablePermissions,
  isLinuxExecutable,
  normalizeGameRunnerConfig,
  normalizeGlobalRunnerSettings,
  resolveGameLaunch,
  type DetectedRunner,
  type GlobalRunnerSettings,
  type ILibraryFileSystem,
  type ResolvedLaunchParameters,
  type RunnerTargetPlatform,
} from '@yumeshelf/library';
import { createNodeLibraryFileSystem } from '@yumeshelf/library/node';
import { createRecordingLogger } from './helpers/recording-logger.js';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createAbortError(): Error {
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

function createMachO64Header(): Buffer {
  const header = Buffer.alloc(32);
  header.writeUInt32BE(0xcffaedfe, 0);
  header.writeInt32LE(0x0100000c, 4);
  return header;
}

function createMinimalEnvPaths(overrides?: Partial<IEnvironmentPaths>): IEnvironmentPaths {
  return {
    getHomeDir: () => '/home/tester',
    getAppData: () => '/home/tester/.config',
    getLocalAppData: () => '/home/tester/.local/share',
    getDocuments: () => '/home/tester/Documents',
    getSavedGames: () => '/home/tester/Saved Games',
    getAppSupportDir: () => '/Users/tester/Library/Application Support',
    getCachesDir: () => '/Users/tester/Library/Caches',
    getPreferencesDir: () => '/Users/tester/Library/Preferences',
    getAppDataPath: () => '/home/tester/.config',
    getLocalAppDataPath: () => '/home/tester/.local/share',
    getUserProfilePath: () => '/home/tester',
    getDocumentsPath: () => '/home/tester/Documents',
    getSavedGamesPath: () => '/home/tester/Saved Games',
    ...overrides,
  };
}

function createMemoryFs(
  files: Record<string, string | Buffer | true>,
  dirs: Record<string, string[]> = {},
  options?: {
    modes?: Record<string, number>;
    onProbe?: (p: string) => void;
    chmodImpl?: (p: string, mode: number) => Promise<void>;
    accessImpl?: (p: string, mode?: number) => Promise<void>;
  }
): ILibraryFileSystem {
  return {
    writeFile: async () => {},
    exists: async (p: string) => {
      options?.onProbe?.(p);
      return p in files || p in dirs;
    },
    readdir: async (p: string) => {
      options?.onProbe?.(p);
      return dirs[p] ?? [];
    },
    stat: async (p: string) => {
      options?.onProbe?.(p);
      if (p in dirs) {
        return {
          size: 0,
          mode: options?.modes?.[p] ?? 0o755,
          isFile: () => false,
          isDirectory: () => true,
        };
      }
      if (p in files) {
        const val = files[p];
        const size = Buffer.isBuffer(val)
          ? val.length
          : typeof val === 'string'
            ? Buffer.byteLength(val)
            : 16;
        return {
          size,
          mode: options?.modes?.[p] ?? 0o644,
          isFile: () => true,
          isDirectory: () => false,
        };
      }
      const err = Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
      throw err;
    },
    readFile: (async (p: string, encoding?: BufferEncoding) => {
      options?.onProbe?.(p);
      const val = files[p];
      if (val === undefined) {
        throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
      }
      const buf = Buffer.isBuffer(val) ? val : Buffer.from(typeof val === 'string' ? val : '');
      return encoding ? buf.toString(encoding) : buf;
    }) as ILibraryFileSystem['readFile'],
    open: async (p: string) => {
      options?.onProbe?.(p);
      const val = files[p];
      if (val === undefined) {
        throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
      }
      const buf = Buffer.isBuffer(val) ? val : Buffer.from(typeof val === 'string' ? val : '');
      return {
        writeFile: async () => {},
        sync: async () => {},
        close: async () => {},
        read: async (
          offsetOrBuf: number | Uint8Array | Buffer,
          lengthOrOffset?: number,
          length?: number,
          position?: number | null
        ) => {
          if (Buffer.isBuffer(offsetOrBuf)) {
            const pos = position ?? 0;
            const len = Math.min(length ?? offsetOrBuf.length, Math.max(0, buf.length - pos));
            buf.copy(offsetOrBuf, lengthOrOffset ?? 0, pos, pos + len);
            return { bytesRead: len, buffer: offsetOrBuf };
          }
          const pos = typeof offsetOrBuf === 'number' ? Math.max(0, offsetOrBuf) : 0;
          const len = typeof lengthOrOffset === 'number' ? Math.max(0, lengthOrOffset) : 0;
          return buf.subarray(pos, pos + len);
        },
      };
    },
    access:
      options?.accessImpl ??
      (async (p: string, mode?: number) => {
        options?.onProbe?.(p);
        if (!(p in files) && !(p in dirs)) {
          throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
        }
        if (mode === 1) {
          const m = options?.modes?.[p] ?? 0o644;
          if ((m & 0o111) === 0) {
            throw Object.assign(new Error(`EACCES: ${p}`), { code: 'EACCES' });
          }
        }
      }),
    chmod:
      options?.chmodImpl ??
      (async (p: string, mode: number) => {
        if (options?.modes) {
          options.modes[p] = mode;
        }
      }),
  };
}

// Compile-time type contract checks
function _typeContracts(): void {
  const _validPlatform: RunnerTargetPlatform = 'macos';
  void _validPlatform;

  // @ts-expect-error invalid target platform literal
  const _invalidPlatform: RunnerTargetPlatform = 'darwin';
  void _invalidPlatform;

  const _sample: ResolvedLaunchParameters = {
    command: '/Applications/Game.app/Contents/MacOS/Game',
    args: [],
    cwd: '/Applications/Game.app/Contents/MacOS',
    env: {},
    runnerMode: 'native',
    targetPlatform: 'macos',
  };
  void _sample;

  const _badSettings: GlobalRunnerSettings = {
    // @ts-expect-error invalid runner mode literal
    defaultLinuxNativeMode: 'dosbox',
    defaultWindowsExeMode: 'wine',
    defaultWinePrefix: '',
    customRunners: [],
  };
  void _badSettings;
}
void _typeContracts;

describe('@yumeshelf/library MultiOS GameRunnerService', () => {
  it('classifies MultiOS executables via determineRunnerMode and isLinuxExecutable', () => {
    expect(isLinuxExecutable('/games/run.x86_64', 'linux')).toBe(true);
    expect(isLinuxExecutable('/games/run.appimage', 'linux')).toBe(true);
    expect(isLinuxExecutable('/games/start.sh', 'linux')).toBe(true);
    expect(isLinuxExecutable('/games/elfbin', 'linux')).toBe(true);
    expect(isLinuxExecutable('C:\\Games\\Game.exe', 'win32')).toBe(false);
    expect(isLinuxExecutable('/games/elfbin')).toBe(true);

    expect(
      determineRunnerMode({ exePath: '/Applications/Game.app' }, undefined, undefined, [], {
        targetPlatform: 'darwin',
      })
    ).toBe('native');
    expect(
      determineRunnerMode(
        { exePath: '/Applications/Game.app/Contents/MacOS/Game' },
        undefined,
        undefined,
        [],
        { targetPlatform: 'darwin' }
      )
    ).toBe('native');
    expect(
      determineRunnerMode(
        { platform: 'macos', exePath: '/Games/MyGame' },
        undefined,
        undefined,
        [],
        { targetPlatform: 'darwin' }
      )
    ).toBe('native');
    expect(
      determineRunnerMode(
        { exePath: '/Games/MyGame.exe' },
        undefined,
        undefined,
        [{ id: 'mac-wine', name: 'Whisky', mode: 'wine', path: '/opt/whisky/wine64' }],
        { targetPlatform: 'darwin' }
      )
    ).toBe('wine');
    expect(
      determineRunnerMode(
        { exePath: '/Games/MyGame.exe' },
        { mode: 'proton' },
        undefined,
        [],
        { targetPlatform: 'linux' }
      )
    ).toBe('proton');
    // Unmarked extensionless binary on darwin falls back synchronously (detected async via MachOInspector)
    expect(
      determineRunnerMode(
        { exePath: '/Games/Extensionless' },
        undefined,
        undefined,
        [],
        { targetPlatform: 'darwin' }
      )
    ).toBe('wine');
  });

  it('discovers Linux runners honoring custom XDG_DATA_HOME and XDG_CONFIG_HOME without requiring optional envPaths methods', async () => {
    const xdgData = '/custom/xdg/data';
    const xdgConfig = '/custom/xdg/config';
    const fs = createMemoryFs(
      {
        '/usr/bin/wine': true,
        '/usr/bin/umu-run': true,
        [`${xdgData}/Steam/compatibilitytools.d/GE-Proton9/proton`]: true,
        [`${xdgData}/bottles/runners/soda-9/bin/wine`]: true,
        [`${xdgData}/lutris/runners/wine/lutris-ge/bin/wine64`]: true,
        [`${xdgConfig}/heroic/tools/proton/Heroic-Proton/proton`]: true,
        [`${xdgConfig}/heroic/tools/wine/Heroic-Wine/bin/wine`]: true,
      },
      {
        [`${xdgData}/Steam/compatibilitytools.d`]: ['GE-Proton9'],
        [`${xdgData}/bottles/runners`]: ['soda-9'],
        [`${xdgData}/lutris/runners/wine`]: ['lutris-ge'],
        [`${xdgConfig}/heroic/tools/proton`]: ['Heroic-Proton'],
        [`${xdgConfig}/heroic/tools/wine`]: ['Heroic-Wine'],
      }
    );

    const runners = await detectInstalledRunners({
      fs,
      envPaths: createMinimalEnvPaths(),
      targetPlatform: 'linux',
      env: { HOME: '/home/tester', XDG_DATA_HOME: xdgData, XDG_CONFIG_HOME: xdgConfig, PATH: '/usr/bin' },
    });

    expect(runners.some((r) => r.id === 'native-linux')).toBe(true);
    expect(runners.some((r) => r.mode === 'wine' && r.path === '/usr/bin/wine')).toBe(true);
    expect(runners.some((r) => r.mode === 'umu' && r.path === '/usr/bin/umu-run')).toBe(true);
    expect(
      runners.some((r) => r.mode === 'proton' && r.path.includes(`${xdgData}/Steam/compatibilitytools.d/GE-Proton9/proton`))
    ).toBe(true);
    expect(
      runners.some((r) => r.mode === 'wine' && r.path.includes(`${xdgData}/bottles/runners/soda-9/bin/wine`))
    ).toBe(true);
    expect(
      runners.some((r) => r.mode === 'wine' && r.path.includes(`${xdgData}/lutris/runners/wine/lutris-ge/bin/wine64`))
    ).toBe(true);
    expect(
      runners.some((r) => r.mode === 'proton' && r.path.includes(`${xdgConfig}/heroic/tools/proton/Heroic-Proton/proton`))
    ).toBe(true);
    expect(
      runners.some((r) => r.mode === 'wine' && r.path.includes(`${xdgConfig}/heroic/tools/wine/Heroic-Wine/bin/wine`))
    ).toBe(true);
  });

  it('discovers win32 native only, and on darwin discovers Whisky/CrossOver/Homebrew Wine with zero Linux path probes', async () => {
    const winRunners = await detectInstalledRunners({ targetPlatform: 'win32' });
    expect(winRunners).toEqual([
      {
        id: 'native-windows',
        name: 'Native Windows Executable',
        mode: 'native',
        path: '',
        isDefault: true,
      },
    ]);

    const probedPaths: string[] = [];
    const macFs = createMemoryFs(
      {
        '/Users/tester/Library/Application Support/com.isaacmarovitz.Whisky/Libraries/Wine/bin/wine64': true,
        '/Applications/CrossOver.app/Contents/SharedSupport/CrossOver/bin/wine': true,
        '/opt/homebrew/bin/wine64': true,
      },
      {},
      { onProbe: (p) => probedPaths.push(p) }
    );

    const macRunners = await detectInstalledRunners({
      fs: macFs,
      envPaths: createMinimalEnvPaths(),
      targetPlatform: 'darwin',
      env: { HOME: '/Users/tester', PATH: '/opt/homebrew/bin' },
    });

    expect(macRunners.some((r) => r.id === 'native-macos')).toBe(true);
    expect(macRunners.some((r) => r.path.includes('Whisky'))).toBe(true);
    expect(macRunners.some((r) => r.path.includes('CrossOver'))).toBe(true);
    expect(macRunners.some((r) => r.path === '/opt/homebrew/bin/wine64')).toBe(true);
    expect(probedPaths.some((p) => p.startsWith('/usr/bin/wine'))).toBe(false);
    expect(probedPaths.some((p) => p.includes('.steam'))).toBe(false);
    expect(probedPaths.some((p) => p.includes('.var/app'))).toBe(false);
  });

  it('resolves Linux Proton XDG prefix, Wine-to-Proton fallback, and throws typed LibraryError when runners are missing', async () => {
    const protonPath = '/custom/xdg/Steam/compatibilitytools.d/GE-Proton/proton';
    const fs = createMemoryFs({ [protonPath]: true });
    const detected: DetectedRunner[] = [
      { id: 'proton-ge', name: 'GE Proton', mode: 'proton', path: protonPath },
    ];

    const fallback = await resolveGameLaunch(
      { exePath: '/games/win/game.exe', platform: 'windows' },
      { mode: 'wine' },
      DEFAULT_GLOBAL_RUNNER_SETTINGS,
      detected,
      {
        fs,
        envPaths: createMinimalEnvPaths(),
        targetPlatform: 'linux',
        env: { HOME: '/home/tester', XDG_DATA_HOME: '/custom/xdg' },
      }
    );
    expect(fallback.runnerMode).toBe('proton');
    expect(fallback.command).toBe(protonPath);
    expect(fallback.env.STEAM_COMPAT_DATA_PATH).toBe('/custom/xdg/YumeShelf/proton-prefix');

    await expect(
      resolveGameLaunch(
        { exePath: '/games/win/game.exe', platform: 'windows' },
        { mode: 'wine' },
        DEFAULT_GLOBAL_RUNNER_SETTINGS,
        [],
        { fs: createMemoryFs({}), targetPlatform: 'linux', envPaths: createMinimalEnvPaths() }
      )
    ).rejects.toMatchObject({ name: 'LibraryError', code: 'NOT_FOUND' });

    await expect(
      resolveGameLaunch(
        { exePath: '/games/win/game.exe', platform: 'windows' },
        { mode: 'proton' },
        DEFAULT_GLOBAL_RUNNER_SETTINGS,
        [],
        { fs: createMemoryFs({}), targetPlatform: 'linux', envPaths: createMinimalEnvPaths() }
      )
    ).rejects.toMatchObject({ name: 'LibraryError', code: 'NOT_FOUND' });

    await expect(
      resolveGameLaunch(
        { exePath: '/games/win/game.exe', platform: 'windows' },
        { mode: 'custom' },
        DEFAULT_GLOBAL_RUNNER_SETTINGS,
        [],
        { fs: createMemoryFs({}), targetPlatform: 'linux', envPaths: createMinimalEnvPaths() }
      )
    ).rejects.toMatchObject({ name: 'LibraryError', code: 'INVALID_ARGUMENT' });
  });

  it('resolves macOS .app bundles (outer & inner), throws NOT_FOUND when empty, and launches Windows .exe via macOS Wine', async () => {
    const appInner = '/Applications/MyGame.app/Contents/MacOS/MyGame';
    const fs = createMemoryFs(
      {
        [appInner]: createMachO64Header(),
        '/Applications/Empty.app/Contents/Info.plist': '<plist></plist>',
        '/games/win/setup.exe': true,
      },
      {
        '/Applications/MyGame.app': ['Contents'],
        '/Applications/MyGame.app/Contents': ['MacOS'],
        '/Applications/MyGame.app/Contents/MacOS': ['MyGame'],
        '/Applications/Empty.app': ['Contents'],
      },
      { modes: { [appInner]: 0o755 } }
    );

    const fromOuter = await resolveGameLaunch(
      { exePath: '/Applications/MyGame.app' },
      undefined,
      DEFAULT_GLOBAL_RUNNER_SETTINGS,
      [],
      { fs, targetPlatform: 'darwin', envPaths: createMinimalEnvPaths() }
    );
    expect(fromOuter.command).toBe(appInner);
    expect(fromOuter.cwd).toBe('/Applications/MyGame.app/Contents/MacOS');
    expect(fromOuter.runnerMode).toBe('native');
    expect(fromOuter.targetPlatform).toBe('macos');

    const fromInner = await resolveGameLaunch(
      { exePath: appInner },
      undefined,
      DEFAULT_GLOBAL_RUNNER_SETTINGS,
      [],
      { fs, targetPlatform: 'darwin', envPaths: createMinimalEnvPaths() }
    );
    expect(fromInner.command).toBe(appInner);
    expect(fromInner.runnerMode).toBe('native');
    expect(fromInner.targetPlatform).toBe('macos');

    await expect(
      resolveGameLaunch(
        { exePath: '/Applications/Empty.app' },
        undefined,
        DEFAULT_GLOBAL_RUNNER_SETTINGS,
        [],
        { fs, targetPlatform: 'darwin', envPaths: createMinimalEnvPaths() }
      )
    ).rejects.toMatchObject({ name: 'LibraryError', code: 'NOT_FOUND' });

    const macWin = await resolveGameLaunch(
      { exePath: '/games/win/setup.exe', platform: 'windows' },
      undefined,
      DEFAULT_GLOBAL_RUNNER_SETTINGS,
      [{ id: 'whisky', name: 'Whisky', mode: 'wine', path: '/opt/whisky/bin/wine64' }],
      { fs, targetPlatform: 'darwin', envPaths: createMinimalEnvPaths() }
    );
    expect(macWin.runnerMode).toBe('wine');
    expect(macWin.command).toBe('/opt/whisky/bin/wine64');
    expect(macWin.targetPlatform).toBe('windows');

    await expect(
      resolveGameLaunch(
        { exePath: '/games/win/setup.exe', platform: 'windows' },
        { mode: 'wine' },
        DEFAULT_GLOBAL_RUNNER_SETTINGS,
        [],
        { fs, targetPlatform: 'darwin', envPaths: createMinimalEnvPaths() }
      )
    ).rejects.toMatchObject({ name: 'LibraryError', code: 'NOT_FOUND' });
  });

  it('detects standalone Mach-O binaries from Buffer, Uint8Array, short-read handles, and real filesystem via createNodeLibraryFileSystem', async () => {
    const machoHeader = createMachO64Header();
    const target = '/Games/StandaloneMachO';

    const variants: Array<{
      label: string;
      read: NonNullable<ILibraryFileSystem['open']> extends (
        ...args: never[]
      ) => Promise<infer H>
        ? H extends { read?: infer R }
          ? NonNullable<R>
          : never
        : never;
    }> = [
      {
        label: 'Buffer',
        read: async () => machoHeader,
      },
      {
        label: 'Uint8Array',
        read: (async () => new Uint8Array(machoHeader)) as unknown as typeof variants[number]['read'],
      },
      {
        label: 'short-read { bytesRead, buffer }',
        read: async () => {
          const larger = Buffer.alloc(4096);
          machoHeader.copy(larger, 0);
          return { bytesRead: machoHeader.length, buffer: larger };
        },
      },
    ];

    for (const variant of variants) {
      const fs: ILibraryFileSystem = {
        writeFile: async () => {},
        stat: async () => ({
          size: machoHeader.length,
          mode: 0o755,
          isFile: () => true,
          isDirectory: () => false,
        }),
        open: async () => ({
          writeFile: async () => {},
          sync: async () => {},
          close: async () => {},
          read: variant.read,
        }),
        access: async () => {},
      };
      const resolved = await resolveGameLaunch(
        { exePath: target },
        undefined,
        DEFAULT_GLOBAL_RUNNER_SETTINGS,
        [],
        { fs, targetPlatform: 'darwin', envPaths: createMinimalEnvPaths() }
      );
      expect(resolved.runnerMode, variant.label).toBe('native');
      expect(resolved.targetPlatform, variant.label).toBe('macos');
    }

    // Real-filesystem temp file Mach-O detection
    const tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'yume-runner-macho-'));
    const realMachO = path.join(tmpDir, 'MyMacBinary');
    try {
      await fsPromises.writeFile(realMachO, machoHeader);
      const resolved = await resolveGameLaunch(
        { exePath: realMachO },
        undefined,
        DEFAULT_GLOBAL_RUNNER_SETTINGS,
        [],
        {
          fs: createNodeLibraryFileSystem(null),
          targetPlatform: 'darwin',
          envPaths: createMinimalEnvPaths(),
        }
      );
      expect(resolved.runnerMode).toBe('native');
      expect(resolved.targetPlatform).toBe('macos');
    } finally {
      await fsPromises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('applies least-privilege chmod (stat.mode | 0o100) and logs EROFS/EACCES warnings cleanly without throwing', async () => {
    const logger = createRecordingLogger();
    const chmodSpy = vi.fn(async () => {
      throw Object.assign(new Error('Read-only file system'), { code: 'EROFS' });
    });
    const fs = createMemoryFs(
      { '/Volumes/Game/bin': true },
      {},
      { modes: { '/Volumes/Game/bin': 0o640 }, chmodImpl: chmodSpy }
    );

    await ensurePosixExecutablePermissions('/Volumes/Game/bin', {
      fs,
      targetPlatform: 'darwin',
      logger,
    });
    expect(chmodSpy).toHaveBeenCalledWith('/Volumes/Game/bin', 0o740);
    expect(logger.warnCalls.length).toBe(1);
    expect(logger.warnCalls[0].context?.reason).toBe('EROFS');
  });

  it('propagates AbortSignal cleanly during darwin Mach-O probe and chmod without fallback or warn logs', async () => {
    // 1. Mid-probe cancellation during darwin Mach-O stat/open
    const ac1 = new AbortController();
    let wineProbed = false;
    const abortFs: ILibraryFileSystem = {
      writeFile: async () => {},
      stat: async () => {
        ac1.abort(createAbortError());
        throw new Error('non-abort masking error');
      },
      exists: async (p: string) => {
        if (p.toLowerCase().includes('wine')) wineProbed = true;
        return false;
      },
    };
    await expect(
      resolveGameLaunch(
        { exePath: '/Games/Extensionless' },
        undefined,
        DEFAULT_GLOBAL_RUNNER_SETTINGS,
        [],
        {
          fs: abortFs,
          targetPlatform: 'darwin',
          envPaths: createMinimalEnvPaths(),
          signal: ac1.signal,
        }
      )
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(wineProbed).toBe(false);

    // 2. Cancellation during ensurePosixExecutablePermissions access/stat/chmod emits zero warn entries
    const ac2 = new AbortController();
    const logger = createRecordingLogger();
    const chmodAbortFs: ILibraryFileSystem = {
      writeFile: async () => {},
      access: async () => {
        throw Object.assign(new Error('not executable'), { code: 'EACCES' });
      },
      stat: async () => ({
        size: 10,
        mode: 0o644,
        isFile: () => true,
        isDirectory: () => false,
      }),
      chmod: async () => {
        ac2.abort(createAbortError());
        throw Object.assign(new Error('read-only'), { code: 'EROFS' });
      },
    };
    await expect(
      ensurePosixExecutablePermissions('/Games/run.sh', {
        fs: chmodAbortFs,
        targetPlatform: 'linux',
        signal: ac2.signal,
        logger,
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(logger.warnCalls).toHaveLength(0);
  });

  it('enforces adversarial ingress sanitization and safe diagnostic envKey logging', () => {
    const logger = createRecordingLogger();
    const badEnv: Record<string, unknown> = {
      OK_KEY: 'safe-value',
      WINEDLLOVERRIDES: 'dinput8=n,b',
      '': 'empty',
      '   ': 'whitespace',
      'FOO=BAR': 'SUPER_SECRET_KEY_VALUE',
      'MY_API_TOKEN=SUPER_SECRET_KEY_VALUE': 'val',
      'BAD\x01KEY': 'SUPER_SECRET_KEY_VALUE',
      'BAD\x1fKEY': 'SUPER_SECRET_KEY_VALUE',
      'BAD\x7fKEY': 'SUPER_SECRET_KEY_VALUE',
      __proto__: 'SUPER_SECRET_KEY_VALUE',
      constructor: 'SUPER_SECRET_KEY_VALUE',
      prototype: 'SUPER_SECRET_KEY_VALUE',
      ld_preload: '/evil.so',
      Ld_Library_Path: '/evil/lib',
      LD_AUDIT: '/evil/audit.so',
      DYLD_INSERT_LIBRARIES: '/evil.dylib',
      dyld_library_path: '/evil/dyld',
      DYLD_FALLBACK_LIBRARY_PATH: '/evil/fb',
      DYLD_FRAMEWORK_PATH: '/evil/fw',
      node_options: '--require /evil.js',
      ELECTRON_RUN_AS_NODE: '1',
      NUL_VAL: 'a\0SUPER_SECRET_KEY_VALUE',
      CR_VAL: 'a\rSUPER_SECRET_KEY_VALUE',
      LF_VAL: 'a\nSUPER_SECRET_KEY_VALUE',
    };

    const cfg = normalizeGameRunnerConfig(
      {
        mode: 'wine',
        customRunnerPath: '/opt/../etc/wine',
        winePrefixPath: 'relative/wine',
        protonPath: 'C:\\a\\..\\b\\proton.exe',
        customArgs: ['--ok', '--bad\0arg', '--bad\rarg', '--bad\narg', 123],
        customEnv: badEnv,
      },
      logger
    );

    expect(cfg.mode).toBe('wine');
    expect(cfg.customRunnerPath).toBeUndefined();
    expect(cfg.winePrefixPath).toBeUndefined();
    expect(cfg.protonPath).toBeUndefined();
    expect(cfg.customArgs).toEqual(['--ok']);
    expect(cfg.customEnv).toEqual({
      OK_KEY: 'safe-value',
      WINEDLLOVERRIDES: 'dinput8=n,b',
    });

    // Safe rejected key includes envKey
    const ldPreloadWarn = logger.warnCalls.find(
      (entry) => entry.context?.envKey === 'ld_preload'
    );
    expect(ldPreloadWarn).toBeDefined();
    expect(ldPreloadWarn?.context?.field).toBe('customEnv');
    expect(ldPreloadWarn?.context?.reason).toBe('blocked-injection-env-key');

    // Unsafe keys (= or control chars) omit envKey
    const serialized = JSON.stringify(logger.warnCalls);
    expect(serialized.includes('SUPER_SECRET_KEY_VALUE')).toBe(false);
    expect(serialized.includes('FOO=BAR')).toBe(false);
    expect(serialized.includes('BAD\x01KEY')).toBe(false);
    expect(serialized.includes('BAD\x1fKEY')).toBe(false);
    expect(serialized.includes('BAD\x7fKEY')).toBe(false);

    const eqWarns = logger.warnCalls.filter(
      (entry) => entry.context?.reason === 'forbidden-char-in-env-key'
    );
    expect(eqWarns.length).toBeGreaterThanOrEqual(5);
    for (const w of eqWarns) {
      expect('envKey' in (w.context ?? {})).toBe(false);
    }

    // Valid POSIX & Windows paths vs invalid paths + DetectedRunner allowlist + dedup + cap
    const manyValid = Array.from({ length: MAX_CUSTOM_RUNNERS + 1 }, (_, i) => ({
      id: `runner-${i}`,
      name: `Runner ${i}`,
      mode: 'wine' as const,
      path: i % 2 === 0 ? `/opt/wine-${i}/bin/wine` : `C:\\Wine\\r${i}\\wine.exe`,
      extraSecret: 'strip-me',
    }));

    const settings = normalizeGlobalRunnerSettings({
      defaultWinePrefix: '.\\wine',
      customRunners: [
        'not-an-object',
        { id: '__proto__', name: 'Bad', mode: 'wine', path: '/opt/wine' },
        { id: 'constructor', name: 'Bad', mode: 'wine', path: '/opt/wine' },
        { id: 'prototype', name: 'Bad', mode: 'wine', path: '/opt/wine' },
        { id: '   ', name: 'Bad', mode: 'wine', path: '/opt/wine' },
        { id: 'bad-path', name: 'Bad', mode: 'wine', path: '/opt/../etc/wine' },
        { id: 'bad-mode', name: 'Bad', mode: 'invalid', path: '/opt/wine' },
        { id: 'bad-name', name: 'Bad\nName', mode: 'wine', path: '/opt/wine' },
        {
          id: 'runner-0',
          name: 'First Wins',
          mode: 'wine',
          path: '/opt/wine-first/bin/wine',
          version: '1.0\nbad',
          isDefault: 'true',
          unknownKey: 'dropped',
        },
        ...manyValid,
      ],
    });

    expect(settings.defaultWinePrefix).toBe('');
    expect(settings.customRunners).toHaveLength(MAX_CUSTOM_RUNNERS);
    expect(settings.customRunners[0]).toEqual({
      id: 'runner-0',
      name: 'First Wins',
      mode: 'wine',
      path: '/opt/wine-first/bin/wine',
    });
  });

  it('handles persistence, cache invalidation, cold updateSettings hydration preservation, syncSettings, and all 3 monotonic settingsVersion races', async () => {
    const protonBin = '/opt/proton/proton';
    const fs = createMemoryFs({ [protonBin]: true });
    const detectedProton: DetectedRunner = {
      id: 'proton-1',
      name: 'Proton 1',
      mode: 'proton',
      path: protonBin,
    };

    // 1. Cold-service updateSettings preserves committed state and skips stale loadSettings
    const coldLoadSpy = vi.fn(async () => ({ defaultWindowsExeMode: 'wine' as const }));
    const coldService = new GameRunnerService({
      fs,
      targetPlatform: 'linux',
      envPaths: createMinimalEnvPaths(),
      persistence: { loadSettings: coldLoadSpy },
    });
    await coldService.updateSettings({
      defaultWindowsExeMode: 'proton',
      customRunners: [detectedProton],
    });
    const runnersAfterColdUpdate = await coldService.getDetectedRunners();
    const resolvedAfterColdUpdate = await coldService.resolveLaunch({
      exePath: '/games/test.exe',
      platform: 'windows',
    });
    expect(coldLoadSpy).not.toHaveBeenCalled();
    expect(coldService.getSettings().defaultWindowsExeMode).toBe('proton');
    expect(runnersAfterColdUpdate.some((r) => r.id === 'proton-1')).toBe(true);
    expect(resolvedAfterColdUpdate.runnerMode).toBe('proton');

    // Deep-clone isolation from getSettings()
    const snapshot = coldService.getSettings();
    snapshot.customRunners.push({ id: 'mut', name: 'Mut', mode: 'wine', path: '/opt/mut' });
    expect(coldService.getSettings().customRunners).toHaveLength(1);

    // 2. Failed persistence write leaves in-memory state and cache intact
    const failingService = new GameRunnerService({
      fs,
      targetPlatform: 'linux',
      envPaths: createMinimalEnvPaths(),
      initialSettings: { defaultWindowsExeMode: 'wine' },
      persistence: {
        saveSettings: async () => {
          throw new Error('disk full');
        },
      },
    });
    await failingService.getDetectedRunners();
    await expect(
      failingService.updateSettings({
        defaultWindowsExeMode: 'proton',
        customRunners: [detectedProton],
      })
    ).rejects.toThrow('disk full');
    expect(failingService.getSettings().defaultWindowsExeMode).toBe('wine');
    expect(failingService.getSettings().customRunners).toHaveLength(0);

    // 3. syncSettings(undefined) resets to defaults without calling saveSettings or overwriting via loadSettings
    const syncSaveSpy = vi.fn(async () => {});
    const syncLoadSpy = vi.fn(async () => ({ defaultWindowsExeMode: 'proton' as const }));
    const syncService = new GameRunnerService({
      fs,
      targetPlatform: 'linux',
      envPaths: createMinimalEnvPaths(),
      initialSettings: { defaultWindowsExeMode: 'proton' },
      persistence: { saveSettings: syncSaveSpy, loadSettings: syncLoadSpy },
    });
    syncService.syncSettings(undefined);
    expect(syncService.getSettings()).toEqual(DEFAULT_GLOBAL_RUNNER_SETTINGS);
    expect(syncSaveSpy).not.toHaveBeenCalled();
    await syncService.getDetectedRunners();
    expect(syncLoadSpy).not.toHaveBeenCalled();

    // 4. Race (a): concurrent updateSettings (slow d1 vs fast d2 -> d2 wins)
    const d1 = createDeferred<GlobalRunnerSettings>();
    const d2 = createDeferred<GlobalRunnerSettings>();
    let saveCall = 0;
    const raceServiceA = new GameRunnerService({
      fs,
      targetPlatform: 'linux',
      envPaths: createMinimalEnvPaths(),
      persistence: {
        saveSettings: () => {
          saveCall += 1;
          return saveCall === 1 ? d1.promise : d2.promise;
        },
      },
    });
    const p1 = raceServiceA.updateSettings({ defaultWindowsExeMode: 'wine' });
    const p2 = raceServiceA.updateSettings({ defaultWindowsExeMode: 'proton' });
    d2.resolve({
      defaultLinuxNativeMode: 'native',
      defaultWindowsExeMode: 'proton',
      defaultWinePrefix: '',
      customRunners: [],
    });
    await p2;
    d1.resolve({
      defaultLinuxNativeMode: 'native',
      defaultWindowsExeMode: 'wine',
      defaultWinePrefix: '',
      customRunners: [],
    });
    const p1Result = await p1;
    expect(raceServiceA.getSettings().defaultWindowsExeMode).toBe('proton');
    expect(p1Result.defaultWindowsExeMode).toBe('proton');

    // 5. Race (b): updateSettings vs syncSettings (slow d1 vs sync -> sync wins)
    const dSync = createDeferred<GlobalRunnerSettings>();
    const raceServiceB = new GameRunnerService({
      fs,
      targetPlatform: 'linux',
      envPaths: createMinimalEnvPaths(),
      persistence: { saveSettings: () => dSync.promise },
    });
    const slowUpdate = raceServiceB.updateSettings({ defaultWindowsExeMode: 'wine' });
    raceServiceB.syncSettings({ defaultWindowsExeMode: 'umu' });
    dSync.resolve({
      defaultLinuxNativeMode: 'native',
      defaultWindowsExeMode: 'wine',
      defaultWinePrefix: '',
      customRunners: [],
    });
    const slowResult = await slowUpdate;
    expect(raceServiceB.getSettings().defaultWindowsExeMode).toBe('umu');
    expect(slowResult.defaultWindowsExeMode).toBe('umu');

    // 6. Race (c): in-flight loadSettings hydration vs syncSettings (sync wins)
    const dLoad = createDeferred<Partial<GlobalRunnerSettings> | undefined>();
    const raceServiceC = new GameRunnerService({
      fs,
      targetPlatform: 'linux',
      envPaths: createMinimalEnvPaths(),
      persistence: { loadSettings: () => dLoad.promise },
    });
    const inflight = raceServiceC.getDetectedRunners();
    raceServiceC.syncSettings({ defaultWindowsExeMode: 'proton' });
    dLoad.resolve({ defaultWindowsExeMode: 'wine' });
    await inflight;
    expect(raceServiceC.getSettings().defaultWindowsExeMode).toBe('proton');
  });

  it('enforces acyclic layering: zero ../catalog/ imports in runner/ and zero ../schema/types.js imports in runner/types.ts', async () => {
    const runnerDir = path.resolve(import.meta.dirname, '..', 'src', 'runner');
    const files = await fsPromises.readdir(runnerDir);
    for (const file of files) {
      if (!file.endsWith('.ts')) continue;
      const source = await fsPromises.readFile(path.join(runnerDir, file), 'utf8');
      expect(source.includes('../catalog/'), `${file} must not import ../catalog/*`).toBe(false);
      expect(/\bfsSync\b/.test(source), `${file} must not use fsSync`).toBe(false);
      expect(/\bconsole\./.test(source), `${file} must not use console.*`).toBe(false);
      if (file === 'types.ts') {
        expect(source.includes('../schema/types.js')).toBe(false);
      }
    }
    // Verify LibraryError import is used and live
    expect(new LibraryError('NOT_FOUND', 'missing').code).toBe('NOT_FOUND');
  });
});
