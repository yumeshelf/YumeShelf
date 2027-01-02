import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  appDataFuzzyMatch,
  mapStrategyToEngineType,
  resolveSaveDirectory,
  type FileSystemProvider,
  type GameEngineProfile,
} from '../dist/index.js';
import { MockFileSystemProvider } from './fixtures/mock-fs-provider.ts';

function createWindowsMockFs(overrides?: {
  userProfilePath?: string;
  appDataPath?: string;
  localAppDataPath?: string;
}): MockFileSystemProvider {
  return new MockFileSystemProvider({
    userProfilePath: overrides?.userProfilePath ?? 'C:/Users/Sayu',
    appDataPath: overrides?.appDataPath ?? 'C:/Users/Sayu/AppData/Roaming',
    localAppDataPath: overrides?.localAppDataPath ?? 'C:/Users/Sayu/AppData/Local',
    documentsPath: 'C:/Users/Sayu/Documents',
    savedGamesPath: 'C:/Users/Sayu/Saved Games',
    xdgDataHome: '',
    xdgConfigHome: '',
    macApplicationSupportHome: '',
    macPreferencesHome: '',
    cachesDir: '',
    winePrefixRoots: [],
  });
}

describe('appDataFuzzyMatch hardened pipeline & flat Roaming discovery', () => {
  it('resolves kissa_grind.exe to flat %APPDATA%\\KissaGrind with generic-appdata and unknown engine mapping', async () => {
    const fs = createWindowsMockFs();
    fs.writeFile('C:/Users/Sayu/AppData/Roaming/KissaGrind/save_slot_01.json', '{"slot":1}');
    fs.writeFile('C:/Users/Sayu/AppData/Roaming/KissaGrind/save_slot_02.json', '{"slot":2}');
    fs.writeFile('C:/Users/Sayu/AppData/Roaming/KissaGrind/pre_shop_save.json', '{"slot":0}');
    fs.writeFile('C:/Users/Sayu/AppData/Roaming/KissaGrind/settings_full.cfg', '[audio]\nvol=1');

    const match = await appDataFuzzyMatch('D:/Games/KissaGrind', 'kissa_grind', fs);
    assert.ok(match);
    assert.equal(match.path, 'C:/Users/Sayu/AppData/Roaming/KissaGrind');
    assert.equal(match.source, 'appdata');
    assert.equal(match.matchedStrategy, 'generic-appdata');
    assert.deepEqual(
      match.files?.slice().sort(),
      ['pre_shop_save.json', 'save_slot_01.json', 'save_slot_02.json']
    );
    assert.equal(mapStrategyToEngineType('generic-appdata', null), 'unknown');
  });

  describe('denylist enforcement', () => {
    const deniedCases = [
      { folder: 'YumeShelf', exeStem: 'YumeShelf' },
      { folder: 'YumeShelf-Desktop', exeStem: 'YumeShelf-Desktop' },
      { folder: 'Code', exeStem: 'Code' },
      { folder: 'VS Code', exeStem: 'VS Code' },
      { folder: 'Discord', exeStem: 'Discord' },
      { folder: 'Google Chrome', exeStem: 'Google Chrome' },
      { folder: 'Brave-Browser', exeStem: 'Brave-Browser' },
      { folder: 'Obsidian', exeStem: 'Obsidian' },
      { folder: 'Microsoft', exeStem: 'Microsoft' },
      { folder: 'Chrome', exeStem: 'Chrome' },
      { folder: 'Google Chrome', exeStem: 'GoogleChromeGame' },
      { folder: 'YumeShelf', exeStem: 'YumeShelfExtra' },
    ];

    for (const tc of deniedCases) {
      it(`rejects denied Roaming folder "${tc.folder}" for stem "${tc.exeStem}"`, async () => {
        const fs = createWindowsMockFs();
        fs.writeFile(`C:/Users/Sayu/AppData/Roaming/${tc.folder}/save_slot_01.json`, '{"ok":true}');

        const match = await appDataFuzzyMatch(`D:/Games/${tc.exeStem}`, tc.exeStem, fs);
        assert.equal(match, null);
      });
    }
  });

  describe('non-denied real game titles', () => {
    const allowedTitles = [
      'Code Vein',
      'SteamWorld',
      'Edge of Eternity',
      'Epic Battle Fantasy',
      'Bravely Default',
      'Signalis',
      'GodotVenture',
    ];

    for (const title of allowedTitles) {
      it(`allows real game title "${title}" when populated with save files`, async () => {
        const fs = createWindowsMockFs();
        fs.writeFile(`C:/Users/Sayu/AppData/Roaming/${title}/save_slot_01.json`, '{"ok":true}');

        const match = await appDataFuzzyMatch(`D:/Games/${title}`, title, fs);
        assert.ok(match);
        assert.equal(match.path, `C:/Users/Sayu/AppData/Roaming/${title}`);
        assert.equal(match.source, 'appdata');
        assert.equal(match.matchedStrategy, 'generic-appdata');
      });
    }
  });

  describe('flat Roaming save-file evidence', () => {
    const rejectedEvidenceCases: { label: string; files: string[] }[] = [
      { label: 'empty directory', files: [] },
      { label: 'config.json only', files: ['config.json'] },
      { label: 'settings.json only', files: ['settings.json'] },
      { label: 'preferences.json only', files: ['preferences.json'] },
      { label: 'package.json only', files: ['package.json'] },
      { label: 'manifest.json only', files: ['manifest.json'] },
      { label: 'state.bin only', files: ['state.bin'] },
      { label: 'autoupdate.json only', files: ['autoupdate.json'] },
      { label: 'autofill.json only', files: ['autofill.json'] },
      { label: 'profiler.json only', files: ['profiler.json'] },
      { label: 'log/ini/cfg only', files: ['runtime.log', 'settings.ini', 'settings_full.cfg'] },
    ];

    for (const tc of rejectedEvidenceCases) {
      it(`rejects flat Roaming folder with ${tc.label}`, async () => {
        const fs = createWindowsMockFs();
        const dir = 'C:/Users/Sayu/AppData/Roaming/SomeGame';
        fs.mkdir(dir);
        for (const file of tc.files) {
          fs.writeFile(`${dir}/${file}`, 'data');
        }

        const match = await appDataFuzzyMatch('D:/Games/SomeGame', 'SomeGame', fs);
        assert.equal(match, null);
      });
    }

    const acceptedEvidenceCases = [
      'slot1.sav',
      'SaveFile.es3',
      'file1.rpgsave',
      'save_slot_01.json',
      'profile.json',
      'profile1.json',
      'autosave.bin',
      'slot_1.dat',
      'checkpoint.dat',
      'player-data.json',
    ];

    for (const file of acceptedEvidenceCases) {
      it(`accepts flat Roaming folder containing "${file}"`, async () => {
        const fs = createWindowsMockFs();
        fs.writeFile(`C:/Users/Sayu/AppData/Roaming/SomeGame/${file}`, 'data');

        const match = await appDataFuzzyMatch('D:/Games/SomeGame', 'SomeGame', fs);
        assert.ok(match);
        assert.equal(match.path, 'C:/Users/Sayu/AppData/Roaming/SomeGame');
        assert.equal(match.matchedStrategy, 'generic-appdata');
      });
    }
  });

  it('outranks an empty Unity LocalLow directory with a populated flat Roaming match', async () => {
    const fs = createWindowsMockFs();
    fs.mkdir('C:/Users/Sayu/AppData/LocalLow/Studio/StarQuest');
    fs.writeFile('C:/Users/Sayu/AppData/Roaming/StarQuest/save_slot_01.json', '{"lv":5}');

    const match = await appDataFuzzyMatch('D:/Games/StarQuest', 'StarQuest', fs);
    assert.ok(match);
    assert.equal(match.path, 'C:/Users/Sayu/AppData/Roaming/StarQuest');
    assert.equal(match.matchedStrategy, 'generic-appdata');
    assert.equal(match.source, 'appdata');
  });

  it('breaks equal-file-count ties via scoreBonus regardless of readdir order', async () => {
    const fs = createWindowsMockFs();
    // Seed substring candidate lexicographically BEFORE exact candidate
    fs.writeFile('C:/Users/Sayu/AppData/Roaming/a_kissagrind_demo/save_slot_01.json', '{"demo":true}');
    fs.writeFile('C:/Users/Sayu/AppData/Roaming/KissaGrind/save_slot_01.json', '{"full":true}');

    const match = await appDataFuzzyMatch('D:/Games/KissaGrind', 'kissa_grind', fs);
    assert.ok(match);
    assert.equal(match.path, 'C:/Users/Sayu/AppData/Roaming/KissaGrind');
  });

  it('prefers exact-unicode (30) over exact-ascii (20) at equal file counts when ascii sorts first', async () => {
    const fs = createWindowsMockFs();
    // 'MyGame' sorts before 'MyGame!' in ASCII; both have 1 file
    fs.writeFile('C:/Users/Sayu/AppData/Roaming/MyGame/save_slot_01.json', '{"a":1}');
    fs.writeFile('C:/Users/Sayu/AppData/Roaming/MyGame!/save_slot_01.json', '{"b":2}');

    const match = await appDataFuzzyMatch('D:/Games/MyGame!', 'MyGame!', fs);
    assert.ok(match);
    assert.equal(match.path, 'C:/Users/Sayu/AppData/Roaming/MyGame!');
  });

  it('matches pure-CJK exeStem via unicodeExactStem even when ASCII effectiveStem is empty', async () => {
    const fs = createWindowsMockFs();
    fs.writeFile('C:/Users/Sayu/AppData/Roaming/喫茶グリンド/save_slot_01.json', '{"jp":true}');

    const match = await appDataFuzzyMatch('D:/Games/喫茶グリンド EN', '喫茶グリンド', fs);
    assert.ok(match);
    assert.equal(match.path, 'C:/Users/Sayu/AppData/Roaming/喫茶グリンド');
    assert.equal(match.source, 'appdata');
    assert.equal(match.matchedStrategy, 'generic-appdata');
  });

  describe('cross-platform roots and Wine scoping', () => {
    it('resolves Linux XDG_DATA_HOME flat folder', async () => {
      const fs = new MockFileSystemProvider({
        userProfilePath: '/home/sayu',
        appDataPath: '',
        localAppDataPath: '',
        documentsPath: '/home/sayu/Documents',
        savedGamesPath: '',
        xdgDataHome: '/home/sayu/.local/share',
        xdgConfigHome: '/home/sayu/.config',
        macApplicationSupportHome: '',
        macPreferencesHome: '',
        cachesDir: '',
        winePrefixRoots: [],
      });
      fs.writeFile('/home/sayu/.local/share/KissaGrind/save_slot_01.json', '{"linux":true}');

      const match = await appDataFuzzyMatch('/games/KissaGrind', 'kissa_grind', fs);
      assert.ok(match);
      assert.equal(match.path, '/home/sayu/.local/share/KissaGrind');
      assert.equal(match.source, 'appdata');
      assert.equal(match.matchedStrategy, 'generic-appdata');
    });

    it('resolves macOS Application Support flat folder', async () => {
      const fs = new MockFileSystemProvider({
        userProfilePath: '/Users/sayu',
        appDataPath: '',
        localAppDataPath: '',
        documentsPath: '/Users/sayu/Documents',
        savedGamesPath: '',
        xdgDataHome: '',
        xdgConfigHome: '',
        macApplicationSupportHome: '/Users/sayu/Library/Application Support',
        macPreferencesHome: '/Users/sayu/Library/Preferences',
        cachesDir: '/Users/sayu/Library/Caches',
        winePrefixRoots: [],
      });
      fs.writeFile('/Users/sayu/Library/Application Support/KissaGrind/save_slot_01.json', '{"mac":true}');

      const match = await appDataFuzzyMatch('/Applications/KissaGrind', 'kissa_grind', fs);
      assert.ok(match);
      assert.equal(match.path, '/Users/sayu/Library/Application Support/KissaGrind');
      assert.equal(match.source, 'appdata');
      assert.equal(match.matchedStrategy, 'generic-appdata');
    });

    it('reports source: wine for prefix-scoped Wine Roaming matches when exeDir is inside /drive_c/', async () => {
      const fs = new MockFileSystemProvider({
        userProfilePath: '/home/mockuser',
        appDataPath: '',
        localAppDataPath: '',
        documentsPath: '',
        savedGamesPath: '',
        xdgDataHome: '',
        xdgConfigHome: '',
        macApplicationSupportHome: '',
        macPreferencesHome: '',
        cachesDir: '',
        winePrefixRoots: ['/home/mockuser/.wine'],
        wineAppDataPaths: ['/home/mockuser/.wine/drive_c/users/mockuser/AppData/Roaming'],
      });
      fs.writeFile(
        '/home/mockuser/.wine/drive_c/users/mockuser/AppData/Roaming/KissaGrind/save_slot_01.json',
        '{"wine":true}'
      );

      const match = await appDataFuzzyMatch(
        '/home/mockuser/.wine/drive_c/Games/KissaGrind',
        'kissa_grind',
        fs
      );
      assert.ok(match);
      assert.equal(
        match.path,
        '/home/mockuser/.wine/drive_c/users/mockuser/AppData/Roaming/KissaGrind'
      );
      assert.equal(match.source, 'wine');
      assert.equal(match.matchedStrategy, 'generic-appdata');

      const profile: GameEngineProfile = {
        tag: 'Others',
        family: 'unknown',
        arch: 'x64',
        runtime: 'native',
        saveStrategy: 'unknown',
        detectedBy: 'fallback',
      };
      const resolved = await resolveSaveDirectory(
        profile,
        '/home/mockuser/.wine/drive_c/Games/KissaGrind/kissa_grind.exe',
        fs
      );
      assert.ok(resolved);
      assert.equal(
        resolved.path,
        '/home/mockuser/.wine/drive_c/users/mockuser/AppData/Roaming/KissaGrind'
      );
      assert.equal(resolved.source, 'wine');
    });

    it('omits unscoped Wine Roaming when exeDir is outside /drive_c/', async () => {
      const fs = new MockFileSystemProvider({
        userProfilePath: '/home/mockuser',
        appDataPath: '',
        localAppDataPath: '',
        documentsPath: '',
        savedGamesPath: '',
        xdgDataHome: '',
        xdgConfigHome: '',
        macApplicationSupportHome: '',
        macPreferencesHome: '',
        cachesDir: '',
        winePrefixRoots: ['/home/mockuser/.wine'],
        wineAppDataPaths: ['/home/mockuser/.wine/drive_c/users/mockuser/AppData/Roaming'],
      });
      fs.writeFile(
        '/home/mockuser/.wine/drive_c/users/mockuser/AppData/Roaming/KissaGrind/save_slot_01.json',
        '{"wine":true}'
      );

      const match = await appDataFuzzyMatch('/games/KissaGrind', 'kissa_grind', fs);
      assert.equal(match, null);
    });
  });

  describe('symlink containment, denied sibling aliases, and realpath errors', () => {
    const rejectedSymlinkCases = [
      {
        label: 'Roaming symlink escaping outside root',
        setup: (fs: MockFileSystemProvider) => {
          fs.writeFile('C:/Users/Sayu/AppData/Roaming/MyGame/save_slot_01.json', '{"x":1}');
          fs.setSymlink('C:/Users/Sayu/AppData/Roaming/MyGame', 'C:/Outside/SecretSaves');
        },
      },
      {
        label: 'Roaming symlink aliasing Discord inside same root',
        setup: (fs: MockFileSystemProvider) => {
          fs.writeFile('C:/Users/Sayu/AppData/Roaming/MyGame/save_slot_01.json', '{"x":1}');
          fs.setSymlink(
            'C:/Users/Sayu/AppData/Roaming/MyGame',
            'C:/Users/Sayu/AppData/Roaming/Discord'
          );
        },
      },
      {
        label: 'Roaming symlink aliasing Code inside same root',
        setup: (fs: MockFileSystemProvider) => {
          fs.writeFile('C:/Users/Sayu/AppData/Roaming/MyGame/save_slot_01.json', '{"x":1}');
          fs.setSymlink(
            'C:/Users/Sayu/AppData/Roaming/MyGame',
            'C:/Users/Sayu/AppData/Roaming/Code'
          );
        },
      },
      {
        label: 'Roaming symlink aliasing YumeShelf inside same root',
        setup: (fs: MockFileSystemProvider) => {
          fs.writeFile('C:/Users/Sayu/AppData/Roaming/MyGame/save_slot_01.json', '{"x":1}');
          fs.setSymlink(
            'C:/Users/Sayu/AppData/Roaming/MyGame',
            'C:/Users/Sayu/AppData/Roaming/YumeShelf'
          );
        },
      },
      {
        label: 'Roaming symlink aliasing uppercase DISCORD on case-insensitive root',
        setup: (fs: MockFileSystemProvider) => {
          fs.writeFile('C:/Users/Sayu/AppData/Roaming/MyGame/save_slot_01.json', '{"x":1}');
          fs.setSymlink(
            'C:/Users/Sayu/AppData/Roaming/MyGame',
            'C:/Users/Sayu/AppData/Roaming/DISCORD'
          );
        },
      },
      {
        label: 'Unity symlink resolving company segment to denied Discord',
        setup: (fs: MockFileSystemProvider) => {
          fs.writeFile('C:/Users/Sayu/AppData/LocalLow/LinkCo/MyGame/save1.sav', 'save');
          fs.setSymlink(
            'C:/Users/Sayu/AppData/LocalLow/LinkCo/MyGame',
            'C:/Users/Sayu/AppData/LocalLow/Discord/MyGame'
          );
        },
      },
      {
        label: 'Unity symlink resolving product segment to denied Discord',
        setup: (fs: MockFileSystemProvider) => {
          fs.writeFile('C:/Users/Sayu/AppData/LocalLow/MyStudio/MyGame/save1.sav', 'save');
          fs.setSymlink(
            'C:/Users/Sayu/AppData/LocalLow/MyStudio/MyGame',
            'C:/Users/Sayu/AppData/LocalLow/MyStudio/Discord'
          );
        },
      },
      {
        label: 'Unreal Saved/SaveGames symlink escaping root',
        setup: (fs: MockFileSystemProvider) => {
          fs.writeFile('C:/Users/Sayu/AppData/Local/MyGame/Saved/SaveGames/slot1.sav', 'save');
          fs.setSymlink(
            'C:/Users/Sayu/AppData/Local/MyGame/Saved/SaveGames',
            'C:/Outside/EscapedSaves'
          );
        },
      },
    ];

    for (const tc of rejectedSymlinkCases) {
      it(`rejects ${tc.label}`, async () => {
        const fs = createWindowsMockFs();
        tc.setup(fs);
        const match = await appDataFuzzyMatch('D:/Games/MyGame', 'MyGame', fs);
        assert.equal(match, null);
      });
    }

    it('allows a valid non-denied in-root symlink (positive control)', async () => {
      const fs = createWindowsMockFs();
      fs.writeFile('C:/Users/Sayu/AppData/Roaming/MyGame/save_slot_01.json', '{"ok":true}');
      fs.setSymlink(
        'C:/Users/Sayu/AppData/Roaming/MyGame',
        'C:/Users/Sayu/AppData/Roaming/MyGameData'
      );

      const match = await appDataFuzzyMatch('D:/Games/MyGame', 'MyGame', fs);
      assert.ok(match);
      assert.equal(match.path, 'C:/Users/Sayu/AppData/Roaming/MyGame');
    });

    const realpathErrors = ['EACCES', 'ELOOP', 'ENOENT'] as const;

    for (const code of realpathErrors) {
      it(`fails closed when fs.realpath throws ${code} on root.path`, async () => {
        const fs = createWindowsMockFs();
        fs.writeFile('C:/Users/Sayu/AppData/Roaming/MyGame/save_slot_01.json', '{"ok":true}');
        fs.setRealpathError(
          'C:/Users/Sayu/AppData/Roaming',
          Object.assign(new Error(`${code}: realpath failed`), { code })
        );

        const match = await appDataFuzzyMatch('D:/Games/MyGame', 'MyGame', fs);
        assert.equal(match, null);
      });

      it(`fails closed when fs.realpath throws ${code} on candidate matchedPath`, async () => {
        const fs = createWindowsMockFs();
        fs.writeFile('C:/Users/Sayu/AppData/Roaming/MyGame/save_slot_01.json', '{"ok":true}');
        fs.setRealpathError(
          'C:/Users/Sayu/AppData/Roaming/MyGame',
          Object.assign(new Error(`${code}: realpath failed`), { code })
        );

        const match = await appDataFuzzyMatch('D:/Games/MyGame', 'MyGame', fs);
        assert.equal(match, null);
      });
    }

    it('skips a candidate whose realpath fails while preserving a valid sibling candidate', async () => {
      const fs = createWindowsMockFs();
      fs.writeFile('C:/Users/Sayu/AppData/Roaming/MyGame/save_slot_01.json', '{"bad":true}');
      fs.writeFile('C:/Users/Sayu/AppData/Roaming/MyGameBackup/save_slot_01.json', '{"good":true}');
      fs.setRealpathError(
        'C:/Users/Sayu/AppData/Roaming/MyGame',
        Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
      );

      const match = await appDataFuzzyMatch('D:/Games/MyGame', 'MyGame', fs);
      assert.ok(match);
      assert.equal(match.path, 'C:/Users/Sayu/AppData/Roaming/MyGameBackup');
    });
  });

  describe('generic-exe parent-folder fallback (non-tautological)', () => {
    it('falls back to baseName(exeDir) for both CJK and ASCII generic stems while ignoring Game/games decoys', async () => {
      const fs = createWindowsMockFs();
      fs.writeFile('C:/Users/Sayu/AppData/Roaming/Game/save_slot_01.json', '{"decoy":1}');
      fs.writeFile('C:/Users/Sayu/AppData/Roaming/games/save_slot_01.json', '{"decoy":2}');
      fs.writeFile('C:/Users/Sayu/AppData/Roaming/魔法少女/save_slot_01.json', '{"jp":true}');
      fs.writeFile('C:/Users/Sayu/AppData/Roaming/MyGame/save_slot_01.json', '{"en":true}');

      const cjkMatch = await appDataFuzzyMatch('/games/魔法少女', 'Game', fs);
      assert.ok(cjkMatch);
      assert.equal(cjkMatch.path, 'C:/Users/Sayu/AppData/Roaming/魔法少女');

      const asciiMatch = await appDataFuzzyMatch('/games/MyGame', 'Game', fs);
      assert.ok(asciiMatch);
      assert.equal(asciiMatch.path, 'C:/Users/Sayu/AppData/Roaming/MyGame');
    });

    it('does not match grandparent games or ryuugames folders when Game.exe lives inside MyNovel/', async () => {
      const fs = createWindowsMockFs();
      fs.writeFile('C:/Users/Sayu/AppData/Roaming/games/save_slot_01.json', '{"decoy":1}');
      fs.writeFile('C:/Users/Sayu/AppData/Roaming/ryuugames/save_slot_01.json', '{"decoy":2}');

      const match = await appDataFuzzyMatch(
        'D:/Games/H Games/[Ryuugames] RY-RJ01739708_EN/MyNovel',
        'Game',
        fs
      );
      assert.equal(match, null);
    });
  });

  it('falls back cleanly to lexical containment when optional fs.realpath is omitted', async () => {
    const baseFs = createWindowsMockFs();
    baseFs.writeFile('C:/Users/Sayu/AppData/Roaming/KissaGrind/save_slot_01.json', '{"ok":true}');

    const minimalFs: FileSystemProvider = {
      open: (p) => baseFs.open(p),
      readFile: (p, enc) => baseFs.readFile(p, enc),
      stat: (p) => baseFs.stat(p),
      readdir: (p) => baseFs.readdir(p),
      exists: (p) => baseFs.exists(p),
      getHomeDir: () => baseFs.getHomeDir(),
      getAppData: () => baseFs.getAppData(),
      getLocalAppData: () => baseFs.getLocalAppData(),
      getDocuments: () => baseFs.getDocuments(),
      getSavedGames: () => baseFs.getSavedGames(),
      getAppSupportDir: () => baseFs.getAppSupportDir(),
      getCachesDir: () => baseFs.getCachesDir(),
      getPreferencesDir: () => baseFs.getPreferencesDir(),
      getAppDataPath: () => baseFs.getAppDataPath(),
      getLocalAppDataPath: () => baseFs.getLocalAppDataPath(),
      getUserProfilePath: () => baseFs.getUserProfilePath(),
      getDocumentsPath: () => baseFs.getDocumentsPath(),
      getSavedGamesPath: () => baseFs.getSavedGamesPath(),
    };
    assert.equal('realpath' in minimalFs, false);

    const match = await appDataFuzzyMatch('D:/Games/KissaGrind', 'kissa_grind', minimalFs);
    assert.ok(match);
    assert.equal(match.path, 'C:/Users/Sayu/AppData/Roaming/KissaGrind');
    assert.equal(match.source, 'appdata');
    assert.equal(match.matchedStrategy, 'generic-appdata');
  });

  it('scans each matched candidate directory via readdir at most once', async () => {
    const fs = createWindowsMockFs();
    const candidateA = 'C:/Users/Sayu/AppData/Roaming/KissaGrind';
    const candidateB = 'C:/Users/Sayu/AppData/Roaming/KissaGrindDemo';
    fs.writeFile(`${candidateA}/save_slot_01.json`, '{"a":1}');
    fs.writeFile(`${candidateB}/save_slot_01.json`, '{"b":1}');

    const readdirCounts = new Map<string, number>();
    const origReaddir = fs.readdir.bind(fs);
    fs.readdir = async (p: string): Promise<string[]> => {
      const key = p.replace(/\\/g, '/').toLowerCase();
      readdirCounts.set(key, (readdirCounts.get(key) ?? 0) + 1);
      return origReaddir(p);
    };

    const match = await appDataFuzzyMatch('D:/Games/KissaGrind', 'kissa_grind', fs);
    assert.ok(match);
    assert.equal(match.path, candidateA);
    assert.equal(readdirCounts.get(candidateA.toLowerCase()), 1);
    assert.equal(readdirCounts.get(candidateB.toLowerCase()), 1);
  });
});
