import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  YumeEngine,
  profileToEngineType,
  resolveGameSaveFolder,
  StandardEnvironmentPaths,
  type EngineLogger,
} from '../dist/index.js';
// @ts-ignore
import { MockFileSystemProvider } from './fixtures/mock-fs-provider.ts';

function createMockFs(
  files: Record<string, string | Buffer>,
  directories: string[] = [],
  options: Record<string, unknown> = {}
): MockFileSystemProvider {
  const fs = new MockFileSystemProvider(options);
  for (const [filePath, content] of Object.entries(files)) {
    fs.writeFile(filePath, content);
  }
  for (const dir of directories) {
    fs.mkdir(dir);
  }
  return fs;
}

describe('Save Folder Discovery & Engine Taxonomy (@yumeshelf/engine)', () => {
  it('resolves user override path directly', async () => {
    const fs = createMockFs({}, ['C:/CustomSaves/MyGame']);
    const result = await resolveGameSaveFolder('C:/Games/MyGame/game.exe', {
      saveFolderOverride: 'C:/CustomSaves/MyGame',
      fileSystem: fs,
    });
    assert.deepEqual(result, {
      path: 'C:/CustomSaves/MyGame',
      engine: 'user-override',
      confidence: 'high',
      source: 'override',
    });
    assert.equal(result.overrideMissing, undefined);
  });

  const windowsEngineCases: Array<{
    name: string;
    exe: string;
    files: Record<string, string>;
    dirs: string[];
    options?: Record<string, unknown>;
    expectedEngine: string;
    expectedPath: string;
  }> = [
    {
      name: 'RPG Maker MV/MZ',
      exe: 'C:/Games/RPGGame/Game.exe',
      files: { 'C:/Games/RPGGame/www/js/main.js': '' },
      dirs: ['C:/Games/RPGGame/www/save'],
      expectedEngine: 'rpg-mv-mz',
      expectedPath: 'C:/Games/RPGGame/www/save',
    },
    {
      name: 'RenPy',
      exe: 'C:/Games/VisualNovel/VisualNovel.exe',
      files: { 'C:/Games/VisualNovel/game/script.rpy': '' },
      dirs: ['C:/Users/TestUser/AppData/Roaming/RenPy/VisualNovel-123456'],
      options: { appDataPath: 'C:/Users/TestUser/AppData/Roaming' },
      expectedEngine: 'renpy',
      expectedPath: 'C:/Users/TestUser/AppData/Roaming/RenPy/VisualNovel-123456',
    },
    {
      name: 'Unity via app.info',
      exe: 'C:/Games/UnityGame/UnityGame.exe',
      files: {
        'C:/Games/UnityGame/UnityPlayer.dll': '',
        'C:/Games/UnityGame/UnityGame_Data/app.info': 'MyStudio\nMyCoolGame',
      },
      dirs: ['C:/Users/TestUser/AppData/LocalLow/MyStudio/MyCoolGame'],
      options: { userProfilePath: 'C:/Users/TestUser' },
      expectedEngine: 'unity',
      expectedPath: 'C:/Users/TestUser/AppData/LocalLow/MyStudio/MyCoolGame',
    },
    {
      name: 'Godot',
      exe: 'C:/Games/GodotGame/GodotGame.exe',
      files: { 'C:/Games/GodotGame/game.pck': '' },
      dirs: ['C:/Users/TestUser/AppData/Roaming/Godot/app_userdata/GodotGame'],
      options: { appDataPath: 'C:/Users/TestUser/AppData/Roaming' },
      expectedEngine: 'godot',
      expectedPath: 'C:/Users/TestUser/AppData/Roaming/Godot/app_userdata/GodotGame',
    },
    {
      name: 'TyranoBuilder',
      exe: 'C:/Games/TyranoGame/Game.exe',
      files: {},
      dirs: ['C:/Games/TyranoGame/tyrano', 'C:/Games/TyranoGame/tyrano/savedata'],
      expectedEngine: 'tyranobuilder',
      expectedPath: 'C:/Games/TyranoGame/tyrano/savedata',
    },
  ];

  for (const tc of windowsEngineCases) {
    it(`detects and resolves ${tc.name} save folder`, async () => {
      const fs = createMockFs({ [tc.exe]: '', ...tc.files }, tc.dirs, tc.options);
      const result = await resolveGameSaveFolder(tc.exe, { fileSystem: fs });
      assert.equal(result.engine, tc.expectedEngine);
      assert.equal(result.confidence, 'high');
      assert.equal(result.path, tc.expectedPath);
    });
  }

  function createMacFixture(options: {
    name: string;
    appName: string;
    exeName?: string;
    resourceFile?: { path: string; content?: string };
    saveDir: string;
    saveFile?: { path: string; content?: string };
    expectedEngine: string;
  }) {
    const exe = `/Applications/${options.appName}.app/Contents/MacOS/${options.exeName || options.appName}`;
    const files: Record<string, string> = { [exe]: '' };
    if (options.resourceFile) {
      files[`/Applications/${options.appName}.app/Contents/Resources/${options.resourceFile.path}`] =
        options.resourceFile.content || '';
    }
    if (options.saveFile) {
      files[options.saveFile.path] = options.saveFile.content || '';
    }
    return {
      name: options.name,
      exe,
      files,
      dirs: [options.saveDir],
      options: { macApplicationSupportHome: '/Users/MacUser/Library/Application Support' },
      expectedEngine: options.expectedEngine,
      expectedPath: options.saveDir,
    };
  }

  const macEngineCases = [
    createMacFixture({
      name: 'RenPy (macOS Application Support)',
      appName: 'Tsukihime',
      resourceFile: { path: 'autorun.py' },
      saveFile: {
        path: '/Users/MacUser/Library/Application Support/RenPy/Tsukihime-100200/auto-1.save',
        content: 'save',
      },
      saveDir: '/Users/MacUser/Library/Application Support/RenPy/Tsukihime-100200',
      expectedEngine: 'renpy',
    }),
    createMacFixture({
      name: 'Godot (macOS Application Support)',
      appName: 'GodotGame',
      resourceFile: { path: 'game.pck' },
      saveFile: {
        path: '/Users/MacUser/Library/Application Support/Godot/app_userdata/GodotGame/save.dat',
        content: 'data',
      },
      saveDir: '/Users/MacUser/Library/Application Support/Godot/app_userdata/GodotGame',
      expectedEngine: 'godot',
    }),
    createMacFixture({
      name: 'RPG Maker MV/MZ (macOS In-Bundle)',
      appName: 'RPGMGame',
      exeName: 'Game',
      resourceFile: { path: 'app.nw/js/rmmz_core.js' },
      saveFile: {
        path: '/Applications/RPGMGame.app/Contents/Resources/app.nw/save/file1.rmmzsave',
        content: 'save',
      },
      saveDir: '/Applications/RPGMGame.app/Contents/Resources/app.nw/save',
      expectedEngine: 'rpg-mv-mz',
    }),
    createMacFixture({
      name: 'RPG Maker MV/MZ (macOS WebStorage)',
      appName: 'WebRPG',
      exeName: 'Game',
      resourceFile: { path: 'app.nw/package.json', content: '{"name":"WebRPGGame"}' },
      saveFile: {
        path: '/Users/MacUser/Library/Application Support/WebRPGGame/Default/Local Storage/leveldb/000003.log',
        content: 'log',
      },
      saveDir: '/Users/MacUser/Library/Application Support/WebRPGGame/Default/Local Storage/leveldb',
      expectedEngine: 'rpg-mv-mz',
    }),
    createMacFixture({
      name: 'Unity (macOS bundle app.info)',
      appName: 'UnityMac',
      resourceFile: { path: 'Data/app.info', content: 'IndieDev\nSpaceGame\n' },
      saveFile: {
        path: '/Users/MacUser/Library/Application Support/IndieDev/SpaceGame/save.dat',
        content: 'data',
      },
      saveDir: '/Users/MacUser/Library/Application Support/IndieDev/SpaceGame',
      expectedEngine: 'unity',
    }),
    createMacFixture({
      name: 'Unreal (macOS Application Support Epic)',
      appName: 'UnrealGame',
      exeName: 'UnrealGame-Mac-Shipping',
      resourceFile: { path: 'UE5' },
      saveFile: {
        path: '/Users/MacUser/Library/Application Support/Epic/UnrealGame/Saved/SaveGames/SaveSlot.sav',
        content: 'sav',
      },
      saveDir: '/Users/MacUser/Library/Application Support/Epic/UnrealGame/Saved/SaveGames',
      expectedEngine: 'unreal',
    }),
  ];

  for (const tc of macEngineCases) {
    it(`detects and resolves ${tc.name} save folder`, async () => {
      const fs = createMockFs(tc.files, tc.dirs, tc.options);
      const result = await resolveGameSaveFolder(tc.exe, { fileSystem: fs });
      assert.equal(result.engine, tc.expectedEngine);
      assert.equal(result.confidence, 'high');
      assert.equal(result.path, tc.expectedPath);
    });
  }

  it('falls back to heuristic scan when engine deterministic path is not found', async () => {
    const fs = createMockFs({
      'C:/Games/UnknownGame/savedata/save01.sav': '',
    });
    const result = await resolveGameSaveFolder('C:/Games/UnknownGame/Game.exe', {
      fileSystem: fs,
    });
    assert.equal(result.engine, 'unknown');
    assert.equal(result.confidence, 'high');
    assert.equal(result.source, 'heuristic');
    assert.equal(result.path, 'C:/Games/UnknownGame/savedata');
  });

  it('logs diagnostic warning via EngineLogger and returns graceful fallback when inspection throws', async (t) => {
    const warnings: Array<{ message: string; context?: Record<string, unknown> }> = [];
    const logger: EngineLogger = {
      warn: (message, context) => warnings.push({ message, context }),
    };
    const mockFs = new MockFileSystemProvider();
    t.mock.method(YumeEngine, 'inspectExecutable', async () => {
      throw new Error('Corrupt binary inspection failed');
    });

    const result = await resolveGameSaveFolder('/games/BrokenGame/game.exe', {
      fileSystem: mockFs,
      logger,
    });
    assert.deepEqual(result, {
      path: null,
      engine: null,
      confidence: 'none',
      source: 'none',
    });
    assert.ok(warnings.some((w) => w.message === '[ERROR]'));
  });

  it('logs diagnostic warning via EngineLogger when resolveSaveDirectory throws', async (t) => {
    const warnings: Array<{ message: string; context?: Record<string, unknown> }> = [];
    const logger: EngineLogger = {
      warn: (message, context) => warnings.push({ message, context }),
    };
    const mockFs = new MockFileSystemProvider();
    t.mock.method(YumeEngine, 'resolveSaveDirectory', async () => {
      throw new Error('Save directory resolution crashed');
    });

    const result = await resolveGameSaveFolder('/games/BrokenGame/game.exe', {
      fileSystem: mockFs,
      logger,
    });
    assert.deepEqual(result, {
      path: null,
      engine: null,
      confidence: 'none',
      source: 'none',
    });
    assert.ok(warnings.some((w) => w.message === '[ERROR]'));
  });

  it('returns overrideMissing: true immediately when user override does not exist without running inspectExecutable', async (t) => {
    let inspectCalled = false;
    t.mock.method(YumeEngine, 'inspectExecutable', async () => {
      inspectCalled = true;
      return null as never;
    });

    const fs = createMockFs({}, []);
    const result = await resolveGameSaveFolder('C:/Games/MyGame/game.exe', {
      saveFolderOverride: 'C:/Missing/Folder',
      fileSystem: fs,
    });
    assert.deepEqual(result, {
      path: 'C:/Missing/Folder',
      engine: 'user-override',
      confidence: 'none',
      source: 'override',
      overrideMissing: true,
    });
    assert.equal(inspectCalled, false);
  });

  it('returns overrideMissing: true when resolveSaveDirectory throws for override', async (t) => {
    let inspectCalled = false;
    t.mock.method(YumeEngine, 'inspectExecutable', async () => {
      inspectCalled = true;
      return null as never;
    });
    t.mock.method(YumeEngine, 'resolveSaveDirectory', async () => {
      throw new Error('Filesystem disconnected');
    });

    const fs = createMockFs({}, []);
    const result = await resolveGameSaveFolder('C:/Games/MyGame/game.exe', {
      saveFolderOverride: 'D:/External/Saves',
      fileSystem: fs,
    });
    assert.deepEqual(result, {
      path: 'D:/External/Saves',
      engine: 'user-override',
      confidence: 'none',
      source: 'override',
      overrideMissing: true,
    });
    assert.equal(inspectCalled, false);
  });

  it('restores auto-detection without overrideMissing when override is empty, whitespace, undefined, or null', async () => {
    const fs = createMockFs(
      {
        'C:/Games/RPGGame/Game.exe': '',
        'C:/Games/RPGGame/www/js/main.js': '',
      },
      ['C:/Games/RPGGame/www/save']
    );

    for (const emptyOverride of ['', '   ', undefined, null]) {
      const result = await resolveGameSaveFolder('C:/Games/RPGGame/Game.exe', {
        saveFolderOverride: emptyOverride,
        fileSystem: fs,
      });
      assert.deepEqual(result, {
        path: 'C:/Games/RPGGame/www/save',
        engine: 'rpg-mv-mz',
        confidence: 'high',
        source: 'deterministic',
      });
      assert.equal(result.overrideMissing, undefined);
    }
  });

  it('profileToEngineType maps all GameEngineProfile families including null', () => {
    assert.equal(profileToEngineType({ family: 'unity', variant: 'mono', arch: 'x64', tag: 'Unity', runtime: 'mono', saveStrategy: 'custom', detectedBy: 'test' }), 'unity');
    assert.equal(profileToEngineType({ family: 'rpg-maker', variant: 'mv', arch: 'x64', tag: 'RPGM', runtime: 'nwjs', saveStrategy: 'rpg-maker-mv-mz', detectedBy: 'test' }), 'rpg-mv-mz');
    assert.equal(profileToEngineType({ family: 'rpg-maker', variant: 'vx-ace', arch: 'x86', tag: 'RPGM', runtime: 'native', saveStrategy: 'rpg-maker-rgss', detectedBy: 'test' }), 'rpg-vxace');
    assert.equal(profileToEngineType({ family: 'renpy', variant: 'standard', arch: 'x64', tag: "Ren'Py", runtime: 'python', saveStrategy: 'renpy-pickle', detectedBy: 'test' }), 'renpy');
    assert.equal(profileToEngineType({ family: 'wolf-rpg', variant: 'standard', arch: 'x86', tag: 'Wolf RPG', runtime: 'native', saveStrategy: 'wolf-sav', detectedBy: 'test' }), 'wolf-rpg');
    assert.equal(profileToEngineType({ family: 'unreal', variant: 'ue4-ue5', arch: 'x64', tag: 'Unreal Engine', runtime: 'native', saveStrategy: 'unreal-sav', detectedBy: 'test' }), 'unreal');
    assert.equal(profileToEngineType({ family: 'godot', variant: 'standard', arch: 'x64', tag: 'Godot', runtime: 'native', saveStrategy: 'godot', detectedBy: 'test' }), 'godot');
    assert.equal(profileToEngineType({ family: 'flash', variant: 'swf', arch: 'x86', tag: 'Flash', runtime: 'flash', saveStrategy: 'custom', detectedBy: 'test' }), 'flash');
    assert.equal(profileToEngineType({ family: 'gamemaker', variant: 'studio', arch: 'x86', tag: 'Others', runtime: 'native', saveStrategy: 'gamemaker-appdata', detectedBy: 'test' }), 'gamemaker');
    assert.equal(profileToEngineType({ family: 'tyranobuilder', variant: 'standard', arch: 'x64', tag: 'Others', runtime: 'nwjs', saveStrategy: 'custom', detectedBy: 'test' }), 'tyranobuilder');
    assert.equal(profileToEngineType({ family: 'native', variant: 'standard', arch: 'x64', tag: 'Others', runtime: 'native', saveStrategy: 'unknown', detectedBy: 'test' }), null);
    assert.equal(profileToEngineType(null), null);
  });

  it('uses real stat().size for Mach-O inspection and positional open().read without calling readFile for binary header', async () => {
    const machoHeader = Buffer.alloc(64);
    machoHeader.writeUInt32BE(0xcffaedfe, 0); // MH_MAGIC_64_LE
    machoHeader.writeUInt32LE(0x0100000c, 4); // CPU_TYPE_ARM64

    const readCalls: Array<{ offset: number; length: number }> = [];
    let fullReadCalled = false;

    const fs = new MockFileSystemProvider();
    fs.writeFile('/games/MacBin/app', machoHeader);
    const origOpen = fs.open.bind(fs);
    fs.open = async (p: string) => {
      const h = await origOpen(p);
      return {
        read: async (offset: number, length: number) => {
          readCalls.push({ offset, length });
          return h.read(offset, length);
        },
        close: () => h.close(),
      };
    };
    const origReadFile = fs.readFile.bind(fs);
    fs.readFile = async (p: string, enc?: BufferEncoding) => {
      if (p === '/games/MacBin/app') {
        fullReadCalled = true;
      }
      return origReadFile(p, enc);
    };

    const profile = await YumeEngine.inspectExecutable('/games/MacBin/app', fs);
    assert.equal(profile.detectedBy, 'Mach-O Binary');
    assert.equal(profile.arch, 'arm64');
    assert.equal(fullReadCalled, false);
    assert.ok(readCalls.length > 0);
    assert.ok(readCalls.every((c) => c.offset === 0 && c.length <= 8192));
  });

  it('discovers canonical <prefix> roots and filters system users in <prefix>/drive_c/users via StandardEnvironmentPaths', async () => {
    const dirs = new Set([
      '/home/gamer/.wine',
      '/home/gamer/.wine/drive_c',
      '/home/gamer/.wine/drive_c/users',
      '/home/gamer/.wine/drive_c/users/steamuser/AppData/Roaming',
      '/home/gamer/.wine/drive_c/users/steamuser/AppData/Local',
      '/home/gamer/.wine/drive_c/users/steamuser/AppData/LocalLow',
      '/home/gamer/.wine/drive_c/users/Public/AppData/Roaming',
      '/home/gamer/.wine/drive_c/users/Default/AppData/Roaming',
      '/home/gamer/.wine/drive_c/users/All Users/AppData/Roaming',
      '/home/gamer/.wine/drive_c/users/default user/AppData/Roaming',
    ]);
    const dirEntries: Record<string, string[]> = {
      '/home/gamer/.wine/drive_c/users': ['steamuser', 'Public', 'Default', 'All Users', 'default user'],
    };

    const envPaths = new StandardEnvironmentPaths({
      platform: 'linux',
      homeDir: '/home/gamer',
      env: {},
      fileSystem: {
        exists: async (p) => dirs.has(p),
        readdir: async (p) => dirEntries[p] ?? [],
      },
    });

    const prefixes = await envPaths.getWinePrefixRoots();
    assert.deepEqual(prefixes, ['/home/gamer/.wine']);

    assert.deepEqual(await envPaths.getWineAppDataPaths('/home/gamer/.wine', 'Roaming'), [
      '/home/gamer/.wine/drive_c/users/steamuser/AppData/Roaming',
    ]);
    assert.deepEqual(await envPaths.getWineAppDataPaths('/home/gamer/.wine', 'Local'), [
      '/home/gamer/.wine/drive_c/users/steamuser/AppData/Local',
    ]);
    assert.deepEqual(await envPaths.getWineAppDataPaths('/home/gamer/.wine', 'LocalLow'), [
      '/home/gamer/.wine/drive_c/users/steamuser/AppData/LocalLow',
    ]);
  });
});
