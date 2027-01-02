import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePath,
  joinPaths,
  dirName,
  getExeStem,
  normalizeForSearch,
  normalizeUnicodeExact,
  sanitizePathComponent,
  isStrictlyContained,
  collectAppDataRoots,
  hasRealSaveFiles,
  scanDirectoryForSaveFiles,
  deepenSaveFolder,
  rankSaveCandidates,
  heuristicSaveScan,
  appDataFuzzyMatch,
  resolveRenPySave,
  resolveUnitySave,
  resolveUnrealSave,
} from '../dist/index.js';
import { MockFileSystemProvider } from './fixtures/mock-fs-provider.ts';

describe('path-utils normalization, UNC preservation, and containment', () => {
  describe('normalizeForSearch and normalizeUnicodeExact', () => {
    const asciiCases = [
      { input: 'Novel', expected: 'novel' },
      { input: 'Seven', expected: 'seven' },
      { input: 'Love', expected: 'love' },
      { input: 'My_Game-Title.v2', expected: 'mygametitlev2' },
      { input: '', expected: '' },
      { input: null, expected: '' },
      { input: undefined, expected: '' },
    ];

    for (const tc of asciiCases) {
      it(`normalizeForSearch(${JSON.stringify(tc.input)}) === ${JSON.stringify(tc.expected)}`, () => {
        assert.equal(normalizeForSearch(tc.input), tc.expected);
      });
    }

    const unicodeCases = [
      { input: '喫茶グリンド EN', expected: '喫茶グリンドen' },
      { input: 'Café_Noir-01', expected: 'cafénoir01' },
      { input: 'e\u0301clair', expected: 'éclair' },
      { input: '', expected: '' },
      { input: null, expected: '' },
      { input: undefined, expected: '' },
    ];

    for (const tc of unicodeCases) {
      it(`normalizeUnicodeExact(${JSON.stringify(tc.input)}) === ${JSON.stringify(tc.expected)}`, () => {
        assert.equal(normalizeUnicodeExact(tc.input), tc.expected);
      });
    }
  });

  describe('getExeStem version stripping', () => {
    const stemCases = [
      { exe: 'C:/Games/kissa_grind_1.0.2.exe', expected: 'kissa_grind' },
      { exe: 'C:/Games/MyGame_v2.1.exe', expected: 'MyGame' },
      { exe: 'C:/Games/MyGame-1.0.exe', expected: 'MyGame' },
      { exe: 'C:/Games/MyGame 1.0.2.exe', expected: 'MyGame' },
      { exe: 'C:/Games/MyGame.1.0.2.exe', expected: 'MyGame' },
      { exe: 'C:/Games/2048.exe', expected: '2048' },
      { exe: 'C:/Games/2048_1.0.0.exe', expected: '2048' },
      { exe: 'C:/Games/1984_remastered.exe', expected: '1984_remastered' },
      { exe: 'C:/Games/kissa_grind_1.0.2_en.exe', expected: 'kissa_grind_en' },
    ];

    for (const tc of stemCases) {
      it(`getExeStem(${JSON.stringify(tc.exe)}) === ${JSON.stringify(tc.expected)}`, () => {
        assert.equal(getExeStem(tc.exe), tc.expected);
      });
    }
  });

  describe('UNC path preservation in normalizePath, joinPaths, and dirName', () => {
    it('preserves leading UNC // prefix and collapses repeated internal slashes', () => {
      assert.equal(normalizePath('\\\\server\\share\\AppData'), '//server/share/AppData');
      assert.equal(normalizePath('\\\\server\\share\\\\AppData\\'), '//server/share/AppData');
      assert.equal(normalizePath('///posix/path'), '/posix/path');
      assert.equal(normalizePath('//server'), '//server');
      assert.equal(normalizePath('//'), '//');
    });

    it('guards degenerate UNC roots in joinPaths and dirName', () => {
      assert.equal(joinPaths('//', 'server', 'share', 'AppData'), '//server/share/AppData');
      assert.equal(joinPaths('//', '/server'), '//server');
      assert.equal(joinPaths('//server/share', 'AppData'), '//server/share/AppData');
      assert.equal(dirName('\\\\server'), '//server');
      assert.equal(dirName('//'), '//');
      assert.equal(dirName('\\\\server\\share\\AppData'), '//server/share');
    });
  });

  describe('sanitizePathComponent adversarial inputs', () => {
    const cases = [
      { input: '.', expected: '' },
      { input: '..', expected: '' },
      { input: '...', expected: '' },
      { input: '../.', expected: '' },
      { input: './', expected: '' },
      { input: '.:.', expected: '' },
      { input: '\x01foo', expected: 'foo' },
      { input: '%00bar', expected: 'bar' },
      { input: 'foo:bar', expected: 'foobar' },
      { input: 'a/b\\c:d', expected: 'abcd' },
      { input: '  ...  ', expected: '' },
      { input: 'Valid_Game 01', expected: 'Valid_Game 01' },
    ];

    for (const tc of cases) {
      it(`sanitizePathComponent(${JSON.stringify(tc.input)}) === ${JSON.stringify(tc.expected)}`, () => {
        assert.equal(sanitizePathComponent(tc.input), tc.expected);
      });
    }
  });

  describe('isStrictlyContained hardening', () => {
    const cases = [
      {
        label: 'allows UNC child inside UNC base',
        resolved: '\\\\server\\share\\AppData\\Game',
        base: '//server/share/AppData',
        expected: true,
      },
      {
        label: 'rejects POSIX path against UNC base collision',
        resolved: '/server/share/AppData/Game',
        base: '//server/share/AppData',
        expected: false,
      },
      {
        label: 'rejects UNC path against POSIX / root',
        resolved: '//server/share',
        base: '/',
        expected: false,
      },
      {
        label: 'rejects UNC self-equality',
        resolved: '//server/share/AppData',
        base: '//server/share/AppData',
        expected: false,
      },
      {
        label: 'rejects Windows device namespace //./ on resolved',
        resolved: '//./C:/Users/alice/Game',
        base: '//./C:/Users/alice',
        expected: false,
      },
      {
        label: 'rejects Windows device namespace //?/ on resolved',
        resolved: '//?/C:/Users/alice/Game',
        base: 'C:/Users/alice',
        expected: false,
      },
      {
        label: 'rejects Windows device namespace //?/ on base',
        resolved: '//?/C:/Users/alice/Game',
        base: '//?/C:/Users/alice',
        expected: false,
      },
      {
        label: 'rejects trailing single-dot segment',
        resolved: 'C:/Users/alice/AppData/Roaming/.',
        base: 'C:/Users/alice/AppData/Roaming',
        expected: false,
      },
      {
        label: 'rejects dot-dot-dot-slash-dot-slash segment',
        resolved: 'C:/Users/alice/AppData/Roaming/..././',
        base: 'C:/Users/alice/AppData/Roaming',
        expected: false,
      },
      {
        label: 'rejects dot-dot segment inside baseDir',
        resolved: '/tmp/a/b',
        base: '/tmp/x/../a',
        expected: false,
      },
      {
        label: 'rejects single-dot segment inside baseDir',
        resolved: '/tmp/a/b',
        base: '/tmp/./a',
        expected: false,
      },
      {
        label: 'allows valid segment containing double dots',
        resolved: '/tmp/a/foo..bar',
        base: '/tmp/a',
        expected: true,
      },
    ];

    for (const tc of cases) {
      it(tc.label, () => {
        assert.equal(isStrictlyContained(tc.resolved, tc.base), tc.expected);
      });
    }
  });
});

describe('collectAppDataRoots', () => {
  it('deduplicates Windows/UNC paths case-insensitively while preserving distinct-case POSIX paths', async () => {
    const winFs = new MockFileSystemProvider({
      appDataPath: '\\\\SERVER\\Share\\AppData',
      localAppDataPath: 'C:/Users/Alice/AppData/Local',
      userProfilePath: 'C:/Users/Alice',
      xdgDataHome: '\\\\server\\share\\appdata',
      xdgConfigHome: 'c:/users/alice/appdata/local',
      macApplicationSupportHome: '',
      winePrefixRoots: [],
    });

    const winRoots = await collectAppDataRoots('C:/Games/MyGame', winFs);
    const roamingUnc = winRoots.roaming.filter((r) => r.path.toLowerCase() === '//server/share/appdata');
    assert.equal(roamingUnc.length, 1);
    assert.equal(roamingUnc[0].path, '//SERVER/Share/AppData');
    assert.equal(roamingUnc[0].kind, 'linux-xdg');

    const posixFs = new MockFileSystemProvider({
      appDataPath: '',
      localAppDataPath: '',
      userProfilePath: '/home/Alice',
      xdgDataHome: '/home/Alice/Data',
      xdgConfigHome: '/home/Alice/data',
      macApplicationSupportHome: '',
      winePrefixRoots: [],
    });

    const posixRoots = await collectAppDataRoots('/home/Alice/Games/MyGame', posixFs);
    const dataPaths = posixRoots.roaming.map((r) => r.path);
    assert.ok(dataPaths.includes('/home/Alice/Data'));
    assert.ok(dataPaths.includes('/home/Alice/data'));
  });

  it('upgrades colliding OsRootEntry.kind in place while preserving insertion order', async () => {
    const fs = new MockFileSystemProvider({
      appDataPath: '/shared/config',
      localAppDataPath: '/shared/data',
      userProfilePath: '/home/alice',
      xdgConfigHome: '/shared/config',
      xdgDataHome: '/shared/data',
      macApplicationSupportHome: '',
      winePrefixRoots: [],
    });

    const roots = await collectAppDataRoots('/home/alice/Games/Demo', fs);
    assert.equal(roots.roaming[0].path, '/shared/config');
    assert.equal(roots.roaming[0].kind, 'linux-xdg');
    assert.equal(roots.unreal[0].path, '/shared/data');
    assert.equal(roots.unreal[0].kind, 'linux-xdg');

    const macFs = new MockFileSystemProvider({
      appDataPath: '/Users/alice/Library/Application Support',
      localAppDataPath: '/Users/alice/Library/Application Support/Epic',
      userProfilePath: '/Users/alice',
      xdgConfigHome: '',
      xdgDataHome: '',
      macApplicationSupportHome: '/Users/alice/Library/Application Support',
      winePrefixRoots: [],
    });

    const macRoots = await collectAppDataRoots('/Applications/Demo.app', macFs);
    assert.equal(macRoots.roaming[0].path, '/Users/alice/Library/Application Support');
    assert.equal(macRoots.roaming[0].kind, 'macos');
    assert.equal(macRoots.unreal[0].path, '/Users/alice/Library/Application Support/Epic');
    assert.equal(macRoots.unreal[0].kind, 'macos');
  });

  it('includes macOS Epic in unreal, XDG and ~/.local/share in roaming, and excludes non-empty cachesDir', async () => {
    const fs = new MockFileSystemProvider({
      appDataPath: '/Users/alice/Library/Caches',
      localAppDataPath: '/Users/alice/Library/Caches',
      userProfilePath: '/Users/alice',
      xdgConfigHome: '/home/alice/.config',
      xdgDataHome: '/home/alice/.local/share',
      macApplicationSupportHome: '/Users/alice/Library/Application Support',
      winePrefixRoots: [],
    });

    const roots = await collectAppDataRoots('/Applications/Game.app', fs);
    const roamingPaths = roots.roaming.map((r) => r.path);
    const unrealPaths = roots.unreal.map((r) => r.path);

    assert.equal(roamingPaths.includes('/Users/alice/Library/Caches'), false);
    assert.equal(unrealPaths.includes('/Users/alice/Library/Caches'), false);
    assert.ok(unrealPaths.includes('/Users/alice/Library/Application Support/Epic'));
    assert.ok(roamingPaths.includes('/home/alice/.local/share'));
    assert.ok(roamingPaths.includes('/home/alice/.config'));
    assert.ok(roamingPaths.includes('/Users/alice/.local/share'));

    const emptyCacheFs = new MockFileSystemProvider({
      appDataPath: '/Users/alice/Library/Caches',
      localAppDataPath: '/Users/alice/Library/Caches',
      userProfilePath: '/Users/alice',
      xdgConfigHome: '',
      xdgDataHome: '',
      macApplicationSupportHome: '',
      cachesDir: '',
      winePrefixRoots: [],
    });
    const emptyCacheRoots = await collectAppDataRoots('/Applications/Game.app', emptyCacheFs);
    assert.ok(emptyCacheRoots.roaming.some((r) => r.path === '/Users/alice/Library/Caches'));
    assert.ok(emptyCacheRoots.unreal.some((r) => r.path === '/Users/alice/Library/Caches'));
  });

  it('scopes Wine prefixes with isStrictlyContained, rejects traversal, and gates unscoped Wine Roaming', async () => {
    const makeMultiPrefixFs = () => {
      const fs = new MockFileSystemProvider({
        appDataPath: '',
        localAppDataPath: '',
        userProfilePath: '/home/mockuser',
        xdgConfigHome: '',
        xdgDataHome: '',
        macApplicationSupportHome: '',
        winePrefixRoots: [
          '/home/mockuser/.wine',
          '/home/mockuser/.wine2',
          '/home/mockuser/.wine-alt',
          '/home/mockuser/../evil',
        ],
        wineAppDataPaths: [
          '/home/mockuser/.wine/drive_c/users/mockuser/AppData/Roaming',
          '/home/mockuser/.wine2/drive_c/users/mockuser/AppData/Roaming',
        ],
      });
      fs.mkdir('/home/mockuser/.wine-alt/drive_c/users/mockuser/AppData/Roaming');
      fs.mkdir('/home/mockuser/.wine-alt/drive_c/users/Public/AppData/Roaming');
      return fs;
    };

    const scopedFs = makeMultiPrefixFs();
    const scoped = await collectAppDataRoots('/home/mockuser/.wine/drive_c/Games/MyGame', scopedFs);
    assert.deepEqual(
      scoped.roaming.filter((r) => r.source === 'wine').map((r) => r.path),
      ['/home/mockuser/.wine/drive_c/users/mockuser/AppData/Roaming']
    );
    assert.deepEqual(
      scoped.unreal.filter((r) => r.source === 'wine').map((r) => r.path),
      ['/home/mockuser/.wine/drive_c/users/mockuser/AppData/Local']
    );
    assert.deepEqual(
      scoped.unity.filter((r) => r.source === 'wine').map((r) => r.path),
      ['/home/mockuser/.wine/drive_c/users/mockuser/AppData/LocalLow']
    );

    const wine2Scoped = await collectAppDataRoots('/home/mockuser/.wine2/drive_c/Games/MyGame', scopedFs);
    assert.deepEqual(
      wine2Scoped.roaming.filter((r) => r.source === 'wine').map((r) => r.path),
      ['/home/mockuser/.wine2/drive_c/users/mockuser/AppData/Roaming']
    );

    const wineAltScoped = await collectAppDataRoots('/home/mockuser/.wine-alt/drive_c/Games/MyGame', scopedFs);
    assert.deepEqual(
      wineAltScoped.roaming.filter((r) => r.source === 'wine').map((r) => r.path),
      ['/home/mockuser/.wine-alt/drive_c/users/mockuser/AppData/Roaming']
    );

    const unscopedDefault = await collectAppDataRoots('/opt/games/NativeGame', scopedFs);
    assert.equal(unscopedDefault.roaming.filter((r) => r.source === 'wine').length, 0);
    assert.equal(unscopedDefault.unity.filter((r) => r.source === 'wine').length, 3);
    assert.equal(unscopedDefault.unreal.filter((r) => r.source === 'wine').length, 3);

    const unscopedIncluded = await collectAppDataRoots('/opt/games/NativeGame', scopedFs, {
      includeUnscopedWineRoaming: true,
    });
    assert.equal(unscopedIncluded.roaming.filter((r) => r.source === 'wine').length, 3);
  });

  it('keeps wine entries distinct from appdata entries with matching path', async () => {
    const fs = new MockFileSystemProvider({
      appDataPath: '/shared/roaming',
      localAppDataPath: '',
      userProfilePath: '',
      xdgConfigHome: '',
      xdgDataHome: '',
      macApplicationSupportHome: '',
      winePrefixRoots: ['/home/mockuser/.wine'],
    });
    fs.getWineAppDataPaths = async () => ['/shared/roaming'];

    const roots = await collectAppDataRoots('/home/mockuser/.wine/drive_c/Games/MyGame', fs);
    const matches = roots.roaming.filter((r) => r.path === '/shared/roaming');
    assert.equal(matches.length, 2);
    assert.equal(matches[0].source, 'appdata');
    assert.equal(matches[1].source, 'wine');
    assert.equal(matches[1].kind, 'wine');
  });
});

describe('heuristics hardening (scan, deepen, rank, baseName fallback)', () => {
  it('hasRealSaveFiles ignores log and ini files and returns true for active save files', () => {
    assert.equal(hasRealSaveFiles(undefined), false);
    assert.equal(hasRealSaveFiles([]), false);
    assert.equal(hasRealSaveFiles(['debug.log', 'settings.ini']), false);
    assert.equal(hasRealSaveFiles(['debug.log', 'slot1.sav']), true);
  });

  it('scanDirectoryForSaveFiles excludes matching subdirectories, preserves readdir order, and skips stat on non-matching entries', async () => {
    const fs = new MockFileSystemProvider();
    const dir = 'C:/Games/ScanTest/Saves';
    fs.writeFile(`${dir}/zebra.sav`, 'z');
    fs.writeFile(`${dir}/readme.txt`, 'r');
    fs.writeFile(`${dir}/alpha.json`, '{}');
    fs.mkdir(`${dir}/cache.bin`);
    fs.mkdir(`${dir}/meta.json`);
    fs.writeFile(`${dir}/middle.dat`, 'm');

    const statCalls: string[] = [];
    const origStat = fs.stat.bind(fs);
    fs.stat = async (p: string) => {
      statCalls.push(p);
      return origStat(p);
    };

    const readdirOrder = await fs.readdir(dir);
    const expectedOrder = readdirOrder.filter((name) => ['zebra.sav', 'alpha.json', 'middle.dat'].includes(name));

    const result = await scanDirectoryForSaveFiles(dir, fs);
    assert.deepEqual(result, expectedOrder);
    assert.equal(statCalls.some((p) => p.endsWith('readme.txt')), false);
    assert.equal(statCalls.some((p) => p.endsWith('cache.bin')), true);
    assert.equal(statCalls.some((p) => p.endsWith('meta.json')), true);
  });

  it('scanDirectoryForSaveFiles strips g/y flags from caller regex and handles stat errors per entry', async () => {
    const fs = new MockFileSystemProvider();
    const dir = 'C:/Games/RegexTest/Saves';
    fs.writeFile(`${dir}/a.sav`, '1');
    fs.writeFile(`${dir}/b.sav`, '2');
    fs.writeFile(`${dir}/c.sav`, '3');

    const origStat = fs.stat.bind(fs);
    fs.stat = async (p: string) => {
      if (p.endsWith('b.sav')) throw new Error('EACCES');
      return origStat(p);
    };

    const stickyGlobal = /\.sav$/giy;
    stickyGlobal.lastIndex = 99;
    const files = await scanDirectoryForSaveFiles(dir, fs, stickyGlobal);
    assert.deepEqual(files, ['a.sav', 'c.sav']);
  });

  it('deepenSaveFolder keeps populated root instead of descending into empty subfolder', async () => {
    const fs = new MockFileSystemProvider();
    const root = 'C:/Games/PopulatedRoot';
    fs.writeFile(`${root}/slot1.sav`, 'data');
    fs.mkdir(`${root}/saves`);

    assert.equal(await deepenSaveFolder(root, fs), root);
  });

  it('deepenSaveFolder returns foundPath when empty root contains a regular file at NaninovelData/NaniSaves', async () => {
    const fs = new MockFileSystemProvider();
    const root = 'C:/Games/NaniFileRoot';
    fs.writeFile(`${root}/NaninovelData/NaniSaves`, 'not a directory');

    assert.equal(await deepenSaveFolder(root, fs), root);
  });

  it('deepenSaveFolder rejects escaped realpath targets and realpath errors', async () => {
    const fs = new MockFileSystemProvider();
    const root = 'C:/Games/SymlinkRoot';
    fs.mkdir(`${root}/saves`);
    fs.writeFile(`${root}/saves/slot1.sav`, 'data');

    fs.setSymlink(`${root}/saves`, 'C:/Outside/EscapedSaves');
    assert.equal(await deepenSaveFolder(root, fs), root);

    const errFs = new MockFileSystemProvider();
    errFs.mkdir(`${root}/saves`);
    errFs.writeFile(`${root}/saves/slot1.sav`, 'data');
    errFs.setRealpathError(`${root}/saves`, new Error('ELOOP'));
    assert.equal(await deepenSaveFolder(root, errFs), root);
  });

  it('heuristicSaveScan deepens inside checkSaveCandidateDir and updates confidence to high', async () => {
    const fs = new MockFileSystemProvider();
    fs.mkdir('C:/Games/DeepHeuristic/SaveData');
    fs.writeFile('C:/Games/DeepHeuristic/SaveData/saves/slot1.sav', 'data');

    const match = await heuristicSaveScan('C:/Games/DeepHeuristic', fs);
    assert.ok(match);
    assert.equal(match.path, 'C:/Games/DeepHeuristic/SaveData/Saves');
    assert.equal(match.confidence, 'high');
    assert.deepEqual(match.files, ['slot1.sav']);
  });

  it('rankSaveCandidates skips redundant readdir for pre-populated cand.files and preserves best.saveFilePattern', async () => {
    const fs = new MockFileSystemProvider();
    const candDir = 'C:/Games/PrePop';
    fs.mkdir(candDir);
    fs.writeFile(`${candDir}/saves/slot1.custom`, 'custom-save');
    fs.writeFile(`${candDir}/saves/ignored.sav`, 'other-save');

    let readdirCalls = 0;
    const origReaddir = fs.readdir.bind(fs);
    fs.readdir = async (p: string) => {
      if (p === candDir) readdirCalls++;
      return origReaddir(p);
    };

    const files = ['slot0.custom'];
    const result = await rankSaveCandidates(
      [
        {
          path: candDir,
          confidence: 'medium',
          source: 'deterministic',
          saveFilePattern: /\.custom$/i,
          files,
        },
      ],
      fs
    );

    assert.ok(result);
    assert.equal(readdirCalls, 0);
    assert.equal(result.path, `${candDir}/Saves`);
    assert.deepEqual(result.files, ['slot1.custom']);
    assert.deepEqual(files, ['slot0.custom']);
  });

  it('appDataFuzzyMatch uses baseName(exeDir) instead of dirName(exeDir) when exeStem is generic', async () => {
    const fs = new MockFileSystemProvider({
      userProfilePath: 'C:/Users/Alice',
      localAppDataPath: 'C:/Users/Alice/AppData/Local',
      appDataPath: 'C:/Users/Alice/AppData/Roaming',
      xdgConfigHome: '',
      xdgDataHome: '',
      macApplicationSupportHome: '',
      winePrefixRoots: [],
    });
    fs.writeFile('C:/Users/Alice/AppData/Local/MyRealGame/Saved/SaveGames/slot1.sav', 'unreal save');

    const match = await appDataFuzzyMatch('D:/Collection/Subfolder/MyRealGame', 'Game', fs);
    assert.ok(match);
    assert.equal(match.path, 'C:/Users/Alice/AppData/Local/MyRealGame/Saved/SaveGames');
    assert.equal(match.matchedStrategy, 'unreal-sav');
  });
});

describe('MockFileSystemProvider shared test seam invariants', () => {
  it('defaults winePrefixRoots to canonical prefix without /drive_c and preserves empty cachesDir', async () => {
    const fs = new MockFileSystemProvider({ cachesDir: '' });
    assert.deepEqual(fs.getWinePrefixRoots(), ['/home/mockuser/.wine']);
    assert.equal(fs.getCachesDir(), '');

    fs.setCachesDir('C:/Users/MockUser/CustomCaches');
    assert.equal(fs.getCachesDir(), 'C:/Users/MockUser/CustomCaches');

    fs.writeFile('C:/Sample/file.bin', Buffer.from('abcdef'));
    const handle = await fs.open('C:/Sample/file.bin');
    assert.equal((await handle.read(0, 0)).length, 0);
    assert.equal((await handle.read(0, -5)).length, 0);
    await handle.close();
  });

  it('preserves UNC prefix, resolves symlinks, throws ENOENT on missing realpath, and honors injected errors', async () => {
    const fs = new MockFileSystemProvider({
      symlinks: { 'C:/Links/SaveLink': 'C:/Target/Saves' },
    });
    fs.writeFile('\\\\server\\share\\AppData\\Game\\slot1.sav', 'unc');
    assert.equal(await fs.exists('//server/share/AppData/Game/slot1.sav'), true);
    assert.equal(await fs.realpath('C:/Links/SaveLink'), 'C:/Target/Saves');
    assert.equal(await fs.realpath('//server/share/AppData/Game/slot1.sav'), '//server/share/AppData/Game/slot1.sav');

    await assert.rejects(
      () => fs.realpath('C:/Missing/Path'),
      (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT'
    );

    fs.setRealpathError('C:/Bad/Link', Object.assign(new Error('EACCES'), { code: 'EACCES' }));
    await assert.rejects(
      () => fs.realpath('C:/Bad/Link'),
      (err: unknown) => (err as NodeJS.ErrnoException).code === 'EACCES'
    );
  });
});

describe('migrated RenPy, Unity, and Unreal resolvers via collectAppDataRoots', () => {
  it('resolveRenPySave resolves unscoped Wine saves outside /drive_c/ with source=wine', async () => {
    const fs = new MockFileSystemProvider({
      userProfilePath: '/home/alice',
      appDataPath: '',
      localAppDataPath: '',
      xdgConfigHome: '',
      xdgDataHome: '',
      macApplicationSupportHome: '',
      winePrefixRoots: ['/opt/custom-bottle'],
    });
    fs.writeFile('/opt/custom-bottle/drive_c/users/alice/AppData/Roaming/RenPy/MyVN-123/1-1-LT1.save', 'save');

    const res = await resolveRenPySave('/mnt/games/MyVN', 'MyVN', fs);
    assert.ok(res);
    assert.equal(res.path, '/opt/custom-bottle/drive_c/users/alice/AppData/Roaming/RenPy/MyVN-123');
    assert.equal(res.source, 'wine');
    assert.equal(res.matchedStrategy, 'renpy-pickle');
  });

  it('resolveRenPySave excludes distinct xdgConfigHome, keeps colliding xdgDataHome, and preserves ~/.renpy and ~/Library/RenPy', async () => {
    // Distinct xdgConfigHome must be ignored
    const fsDistinct = new MockFileSystemProvider({
      userProfilePath: '/home/alice',
      appDataPath: '',
      localAppDataPath: '',
      xdgConfigHome: '/home/alice/.config',
      xdgDataHome: '/home/alice/.local/share',
      macApplicationSupportHome: '',
      winePrefixRoots: [],
    });
    fsDistinct.writeFile('/home/alice/.config/renpy/ConfigGame-1/1-1-LT1.save', 'save');
    assert.equal(await resolveRenPySave('/home/alice/Games/ConfigGame', 'ConfigGame', fsDistinct), null);

    // Colliding xdgConfigHome === xdgDataHome must be retained
    const fsColliding = new MockFileSystemProvider({
      userProfilePath: '/home/alice',
      appDataPath: '',
      localAppDataPath: '',
      xdgConfigHome: '/home/alice/xdg-shared',
      xdgDataHome: '/home/alice/xdg-shared',
      macApplicationSupportHome: '',
      winePrefixRoots: [],
    });
    fsColliding.writeFile('/home/alice/xdg-shared/renpy/SharedGame-1/1-1-LT1.save', 'save');
    const sharedRes = await resolveRenPySave('/home/alice/Games/SharedGame', 'SharedGame', fsColliding);
    assert.ok(sharedRes);
    assert.equal(sharedRes.path, '/home/alice/xdg-shared/renpy/SharedGame-1');

    // ~/.renpy preserved
    const fsDotRenpy = new MockFileSystemProvider({
      userProfilePath: '/home/alice',
      appDataPath: '',
      localAppDataPath: '',
      xdgConfigHome: '',
      xdgDataHome: '',
      macApplicationSupportHome: '',
      winePrefixRoots: [],
    });
    fsDotRenpy.writeFile('/home/alice/.renpy/LegacyGame-9/1-1-LT1.save', 'save');
    const legacyRes = await resolveRenPySave('/home/alice/Games/LegacyGame', 'LegacyGame', fsDotRenpy);
    assert.ok(legacyRes);
    assert.equal(legacyRes.path, '/home/alice/.renpy/LegacyGame-9');

    // ~/Library/RenPy preserved without tagging as renpy-appsupport-saves
    const fsMacLib = new MockFileSystemProvider({
      userProfilePath: '/Users/alice',
      appDataPath: '',
      localAppDataPath: '',
      xdgConfigHome: '',
      xdgDataHome: '',
      macApplicationSupportHome: '/Users/alice/Library/Application Support',
      winePrefixRoots: [],
    });
    fsMacLib.writeFile('/Users/alice/Library/RenPy/MacGame-7/1-1-LT1.save', 'save');
    const macLibRes = await resolveRenPySave('/Applications/MacGame.app', 'MacGame', fsMacLib);
    assert.ok(macLibRes);
    assert.equal(macLibRes.path, '/Users/alice/Library/RenPy/MacGame-7');
    assert.equal(macLibRes.matchedStrategy, 'renpy-pickle');
  });

  it('resolveRenPySave avoids false wine source on pfx substring and false macOS strategy on Application Support2 sibling', async () => {
    const fs = new MockFileSystemProvider({
      userProfilePath: '/Users/alice',
      appDataPath: '/Users/alice/Library/Application Support2',
      localAppDataPath: '',
      xdgConfigHome: '',
      xdgDataHome: '',
      macApplicationSupportHome: '/Users/alice/Library/Application Support',
      winePrefixRoots: [],
    });
    fs.writeFile('/Users/alice/Library/Application Support2/RenPy/SibGame-1/1-1-LT1.save', 'save');
    const sibRes = await resolveRenPySave('/Applications/SibGame.app', 'SibGame', fs);
    assert.ok(sibRes);
    assert.equal(sibRes.source, 'appdata');
    assert.equal(sibRes.matchedStrategy, 'renpy-pickle');

    const fsPfx = new MockFileSystemProvider({
      userProfilePath: 'C:/Users/pfx_user',
      appDataPath: 'C:/Users/pfx_user/AppData/Roaming',
      localAppDataPath: '',
      xdgConfigHome: '',
      xdgDataHome: '',
      macApplicationSupportHome: '',
      winePrefixRoots: [],
    });
    fsPfx.writeFile('C:/Users/pfx_user/AppData/Roaming/RenPy/PfxGame-1/1-1-LT1.save', 'save');
    const pfxRes = await resolveRenPySave('D:/Games/PfxGame', 'PfxGame', fsPfx);
    assert.ok(pfxRes);
    assert.equal(pfxRes.source, 'appdata');
  });

  it('resolveUnitySave keeps macAppSupport as primary root and avoids pfx/sibling misclassifications', async () => {
    const fsMac = new MockFileSystemProvider({
      userProfilePath: '/Users/alice',
      appDataPath: '',
      localAppDataPath: '',
      xdgConfigHome: '/Users/alice/.config',
      xdgDataHome: '',
      macApplicationSupportHome: '/Users/alice/Library/Application Support',
      winePrefixRoots: [],
    });
    fsMac.writeFile('/Applications/Test.app/Contents/Resources/Data/app.info', 'Studio\nMyUnityGame\n');
    // Both empty directories exist: macAppSupport must precede unity3d/LocalLow roots.
    fsMac.mkdir('/Users/alice/Library/Application Support/Studio/MyUnityGame');
    fsMac.mkdir('/Users/alice/.config/unity3d/Studio/MyUnityGame');
    fsMac.mkdir('/Users/alice/AppData/LocalLow/Studio/MyUnityGame');
    const predicted = await resolveUnitySave('/Applications/Test.app', 'Test', fsMac);
    assert.ok(predicted);
    assert.equal(predicted.path, '/Users/alice/Library/Application Support/Studio/MyUnityGame');
    assert.equal(predicted.matchedStrategy, 'unity-appsupport-playerprefs');
    assert.equal(predicted.source, 'appdata');

    // Sibling path named Application Support2 must not be tagged as unity-appsupport-playerprefs
    const fsSib = new MockFileSystemProvider({
      userProfilePath: '/Users/alice/Library/Application Support2',
      appDataPath: '',
      localAppDataPath: '',
      xdgConfigHome: '',
      xdgDataHome: '',
      macApplicationSupportHome: '/Users/alice/Library/Application Support',
      winePrefixRoots: [],
    });
    fsSib.writeFile('/Applications/Sib.app/Contents/Resources/Data/app.info', 'Studio\nSibGame\n');
    fsSib.writeFile(
      '/Users/alice/Library/Application Support2/AppData/LocalLow/Studio/SibGame/slot1.es3',
      'save'
    );
    const sibRes = await resolveUnitySave('/Applications/Sib.app', 'Sib', fsSib);
    assert.ok(sibRes);
    assert.equal(sibRes.source, 'appdata');
    assert.equal(sibRes.matchedStrategy, 'unity');

    // Non-Wine path containing pfx must remain source=appdata
    const fsPfx = new MockFileSystemProvider({
      userProfilePath: 'C:/Users/pfx_owner',
      appDataPath: '',
      localAppDataPath: '',
      xdgConfigHome: '',
      xdgDataHome: '',
      macApplicationSupportHome: '/Users/alice/Library/Application Support',
      winePrefixRoots: [],
    });
    fsPfx.writeFile('D:/Games/MyUnityGame/MyUnityGame_Data/app.info', 'Studio\nMyUnityGame\n');
    fsPfx.writeFile('C:/Users/pfx_owner/AppData/LocalLow/Studio/MyUnityGame/slot1.es3', 'save');
    const pfxRes = await resolveUnitySave('D:/Games/MyUnityGame', 'MyUnityGame', fsPfx);
    assert.ok(pfxRes);
    assert.equal(pfxRes.source, 'appdata');
    assert.equal(pfxRes.matchedStrategy, 'unity');

    // Custom Wine prefix without .wine/pfx in path must get source=wine
    const fsWine = new MockFileSystemProvider({
      userProfilePath: '/home/alice',
      appDataPath: '',
      localAppDataPath: '',
      xdgConfigHome: '',
      xdgDataHome: '',
      macApplicationSupportHome: '',
      winePrefixRoots: ['/opt/bottle-alpha'],
    });
    fsWine.writeFile('/opt/bottle-alpha/drive_c/Games/MyUnityGame/MyUnityGame_Data/app.info', 'Studio\nMyUnityGame\n');
    fsWine.writeFile('/opt/bottle-alpha/drive_c/users/alice/AppData/LocalLow/Studio/MyUnityGame/slot1.es3', 'save');
    const wineRes = await resolveUnitySave('/opt/bottle-alpha/drive_c/Games/MyUnityGame', 'MyUnityGame', fsWine);
    assert.ok(wineRes);
    assert.equal(wineRes.source, 'wine');
    assert.equal(wineRes.matchedStrategy, 'unity');
  });

  it('resolveUnrealSave uses root.source and scopes Wine prefixes when exeDir is inside /drive_c/', async () => {
    const fsPfx = new MockFileSystemProvider({
      userProfilePath: 'C:/Users/pfx_owner',
      appDataPath: '',
      localAppDataPath: 'C:/Users/pfx_owner/AppData/Local',
      xdgConfigHome: '',
      xdgDataHome: '',
      macApplicationSupportHome: '',
      winePrefixRoots: [],
    });
    fsPfx.writeFile('C:/Users/pfx_owner/AppData/Local/UnrealProj/Saved/SaveGames/slot1.sav', 'save');
    const pfxRes = await resolveUnrealSave('D:/Games/UnrealProj', 'UnrealProj', fsPfx);
    assert.ok(pfxRes);
    assert.equal(pfxRes.source, 'appdata');

    const fsScopedWine = new MockFileSystemProvider({
      userProfilePath: '/home/alice',
      appDataPath: '',
      localAppDataPath: '',
      xdgConfigHome: '',
      xdgDataHome: '',
      macApplicationSupportHome: '',
      winePrefixRoots: ['/opt/bottle-a', '/opt/bottle-b'],
    });
    fsScopedWine.mkdir('/opt/bottle-a/drive_c/users/alice/AppData/Local');
    fsScopedWine.writeFile('/opt/bottle-b/drive_c/users/alice/AppData/Local/UnrealProj/Saved/SaveGames/slot1.sav', 'other');
    const scopedRes = await resolveUnrealSave('/opt/bottle-a/drive_c/Games/UnrealProj', 'UnrealProj', fsScopedWine);
    assert.ok(scopedRes);
    assert.equal(scopedRes.path, '/opt/bottle-a/drive_c/users/alice/AppData/Local/UnrealProj/Saved/SaveGames');
    assert.deepEqual(scopedRes.files, []);

    fsScopedWine.writeFile('/opt/bottle-a/drive_c/users/alice/AppData/Local/UnrealProj/Saved/SaveGames/slot1.sav', 'mine');
    const matchedWine = await resolveUnrealSave('/opt/bottle-a/drive_c/Games/UnrealProj', 'UnrealProj', fsScopedWine);
    assert.ok(matchedWine);
    assert.equal(matchedWine.path, '/opt/bottle-a/drive_c/users/alice/AppData/Local/UnrealProj/Saved/SaveGames');
    assert.equal(matchedWine.source, 'wine');
  });
});
