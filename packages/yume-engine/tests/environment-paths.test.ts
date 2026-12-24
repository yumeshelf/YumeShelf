import test from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import {
  StandardEnvironmentPaths,
  NodeFileSystemProvider,
  YumeEngine,
} from '../dist/index.js';
// @ts-ignore
import { MockFileSystemProvider } from './fixtures/mock-fs-provider.ts';

test('StandardEnvironmentPaths: Default instantiation on current host', () => {
  const envPaths = new StandardEnvironmentPaths();
  assert.ok(typeof envPaths.getHomeDir() === 'string');
  assert.ok(typeof envPaths.getAppData() === 'string');
  assert.ok(typeof envPaths.getLocalAppData() === 'string');
  assert.ok(typeof envPaths.getDocuments() === 'string');
  assert.ok(typeof envPaths.getSavedGames() === 'string');
  assert.ok(typeof envPaths.getAppSupportDir() === 'string');
  assert.ok(typeof envPaths.getCachesDir() === 'string');
  assert.ok(typeof envPaths.getPreferencesDir() === 'string');
});

test('StandardEnvironmentPaths: macOS environment paths and empty home safety', () => {
  const home = '/Users/TestMacUser';
  const macPaths = new StandardEnvironmentPaths({
    platform: 'darwin',
    homeDir: home,
    env: {},
  });

  assert.strictEqual(macPaths.getHomeDir(), home);
  assert.strictEqual(macPaths.getAppSupportDir(), path.posix.join(home, 'Library', 'Application Support'));
  assert.strictEqual(macPaths.getCachesDir(), path.posix.join(home, 'Library', 'Caches'));
  assert.strictEqual(macPaths.getPreferencesDir(), path.posix.join(home, 'Library', 'Preferences'));
  assert.strictEqual(macPaths.getAppData(), path.posix.join(home, 'Library', 'Application Support'));
  assert.strictEqual(macPaths.getLocalAppData(), path.posix.join(home, 'Library', 'Caches'));
  assert.strictEqual(macPaths.getMacApplicationSupportHome(), path.posix.join(home, 'Library', 'Application Support'));
  assert.strictEqual(macPaths.getMacPreferencesHome(), path.posix.join(home, 'Library', 'Preferences'));

  // Empty home safety: must return empty string to prevent relative path fallback
  const emptyMacPaths = new StandardEnvironmentPaths({
    platform: 'darwin',
    homeDir: '',
    env: { HOME: '', USERPROFILE: '' },
  });

  assert.strictEqual(emptyMacPaths.getHomeDir(), '');
  assert.strictEqual(emptyMacPaths.getAppSupportDir(), '');
  assert.strictEqual(emptyMacPaths.getCachesDir(), '');
  assert.strictEqual(emptyMacPaths.getPreferencesDir(), '');
  assert.strictEqual(emptyMacPaths.getAppData(), '');
  assert.strictEqual(emptyMacPaths.getLocalAppData(), '');
  assert.strictEqual(emptyMacPaths.getMacApplicationSupportHome(), '');
  assert.strictEqual(emptyMacPaths.getMacPreferencesHome(), '');
});

test('StandardEnvironmentPaths: Windows environment paths and empty home safety', () => {
  const home = 'C:\\Users\\TestWinUser';
  const winPaths = new StandardEnvironmentPaths({
    platform: 'win32',
    homeDir: home,
    env: {
      APPDATA: 'C:\\Users\\TestWinUser\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\TestWinUser\\AppData\\Local',
    },
  });

  assert.strictEqual(winPaths.getHomeDir(), home);
  assert.strictEqual(winPaths.getAppData(), 'C:\\Users\\TestWinUser\\AppData\\Roaming');
  assert.strictEqual(winPaths.getLocalAppData(), 'C:\\Users\\TestWinUser\\AppData\\Local');
  assert.strictEqual(winPaths.getDocuments(), path.win32.join(home, 'Documents'));
  assert.strictEqual(winPaths.getSavedGames(), path.win32.join(home, 'Saved Games'));
  assert.strictEqual(winPaths.getAppDataPath(), 'C:\\Users\\TestWinUser\\AppData\\Roaming');
  assert.strictEqual(winPaths.getLocalAppDataPath(), 'C:\\Users\\TestWinUser\\AppData\\Local');
  assert.strictEqual(winPaths.getDocumentsPath(), path.win32.join(home, 'Documents'));
  assert.strictEqual(winPaths.getSavedGamesPath(), path.win32.join(home, 'Saved Games'));

  // Fallback when env vars are missing
  const winPathsFallback = new StandardEnvironmentPaths({
    platform: 'win32',
    homeDir: home,
    env: {},
  });
  assert.strictEqual(winPathsFallback.getAppData(), path.win32.join(home, 'AppData', 'Roaming'));
  assert.strictEqual(winPathsFallback.getLocalAppData(), path.win32.join(home, 'AppData', 'Local'));

  // Empty home safety
  const emptyWinPaths = new StandardEnvironmentPaths({
    platform: 'win32',
    homeDir: '',
    env: { HOME: '', USERPROFILE: '', APPDATA: '', LOCALAPPDATA: '' },
  });
  assert.strictEqual(emptyWinPaths.getHomeDir(), '');
  assert.strictEqual(emptyWinPaths.getAppData(), '');
  assert.strictEqual(emptyWinPaths.getLocalAppData(), '');
  assert.strictEqual(emptyWinPaths.getDocuments(), '');
  assert.strictEqual(emptyWinPaths.getSavedGames(), '');
});

test('StandardEnvironmentPaths: Linux environment paths and XDG resolution', () => {
  const home = '/home/testlinuxuser';
  const linuxPaths = new StandardEnvironmentPaths({
    platform: 'linux',
    homeDir: home,
    env: {
      XDG_CONFIG_HOME: '/custom/config',
      XDG_DATA_HOME: '/custom/share',
    },
  });

  assert.strictEqual(linuxPaths.getHomeDir(), home);
  assert.strictEqual(linuxPaths.getAppData(), '/custom/config');
  assert.strictEqual(linuxPaths.getLocalAppData(), '/custom/share');
  assert.strictEqual(linuxPaths.getXdgConfigHome(), '/custom/config');
  assert.strictEqual(linuxPaths.getXdgDataHome(), '/custom/share');

  // Fallback when XDG vars are unset
  const linuxFallback = new StandardEnvironmentPaths({
    platform: 'linux',
    homeDir: home,
    env: {},
  });
  assert.strictEqual(linuxFallback.getAppData(), path.posix.join(home, '.config'));
  assert.strictEqual(linuxFallback.getLocalAppData(), path.posix.join(home, '.local', 'share'));

  // Empty home safety
  const emptyLinuxPaths = new StandardEnvironmentPaths({
    platform: 'linux',
    homeDir: '',
    env: { HOME: '', USERPROFILE: '', XDG_CONFIG_HOME: '', XDG_DATA_HOME: '' },
  });
  assert.strictEqual(emptyLinuxPaths.getAppData(), '');
  assert.strictEqual(emptyLinuxPaths.getLocalAppData(), '');
});

test('StandardEnvironmentPaths: Wine prefixes resolution and alias parity', async () => {
  const envPaths = new StandardEnvironmentPaths({
    env: { WINEPREFIX: '/custom/wine/prefix' },
    homeDir: '/mock/home',
  });

  const prefixes = await envPaths.getWinePrefixes();
  const roots = await envPaths.getWinePrefixRoots?.();
  assert.deepStrictEqual(prefixes, roots);
  assert.strictEqual(envPaths.getUserProfilePath(), envPaths.getHomeDir());
});

test('NodeFileSystemProvider: implements MultiOS environment path methods', () => {
  const nodeFs = new NodeFileSystemProvider();
  assert.strictEqual(typeof nodeFs.getHomeDir, 'function');
  assert.strictEqual(typeof nodeFs.getAppData, 'function');
  assert.strictEqual(typeof nodeFs.getLocalAppData, 'function');
  assert.strictEqual(typeof nodeFs.getDocuments, 'function');
  assert.strictEqual(typeof nodeFs.getSavedGames, 'function');
  assert.strictEqual(typeof nodeFs.getWinePrefixes, 'function');
  assert.strictEqual(typeof nodeFs.getMacApplicationSupportHome, 'function');
  assert.strictEqual(typeof nodeFs.getMacPreferencesHome, 'function');
  assert.strictEqual(typeof nodeFs.getAppSupportDir, 'function');
  assert.strictEqual(typeof nodeFs.getCachesDir, 'function');
  assert.strictEqual(typeof nodeFs.getPreferencesDir, 'function');

  assert.strictEqual(nodeFs.getAppData(), nodeFs.getAppDataPath());
  assert.strictEqual(nodeFs.getLocalAppData(), nodeFs.getLocalAppDataPath());
  assert.strictEqual(nodeFs.getDocuments(), nodeFs.getDocumentsPath());
  assert.strictEqual(nodeFs.getSavedGames(), nodeFs.getSavedGamesPath());
  assert.strictEqual(nodeFs.getAppSupportDir(), nodeFs.getMacApplicationSupportHome());
  assert.strictEqual(nodeFs.getPreferencesDir(), nodeFs.getMacPreferencesHome());
});

test('MockFileSystemProvider: implements macOS paths and customization options', () => {
  const defaultMock = new MockFileSystemProvider();
  assert.strictEqual(
    defaultMock.getMacApplicationSupportHome(),
    '/Users/MockUser/Library/Application Support'
  );
  assert.strictEqual(
    defaultMock.getMacPreferencesHome(),
    '/Users/MockUser/Library/Preferences'
  );
  assert.strictEqual(
    defaultMock.getAppSupportDir(),
    '/Users/MockUser/Library/Application Support'
  );
  assert.strictEqual(
    defaultMock.getPreferencesDir(),
    '/Users/MockUser/Library/Preferences'
  );

  const customMock = new MockFileSystemProvider({
    macApplicationSupportHome: '/Custom/Mac/AppSupport',
    macPreferencesHome: '/Custom/Mac/Preferences',
  });
  assert.strictEqual(customMock.getMacApplicationSupportHome(), '/Custom/Mac/AppSupport');
  assert.strictEqual(customMock.getMacPreferencesHome(), '/Custom/Mac/Preferences');

  customMock.setMacApplicationSupportHome('/Updated/AppSupport');
  customMock.setMacPreferencesHome('/Updated/Preferences');
  assert.strictEqual(customMock.getMacApplicationSupportHome(), '/Updated/AppSupport');
  assert.strictEqual(customMock.getMacPreferencesHome(), '/Updated/Preferences');
});

test('YumeEngine exports StandardEnvironmentPaths class and types', () => {
  assert.ok(StandardEnvironmentPaths, 'StandardEnvironmentPaths should be exported');
  assert.strictEqual(typeof StandardEnvironmentPaths, 'function');
});

test('StandardEnvironmentPaths (linux): deterministic in-memory Wine/Proton/Flatpak discovery and drive_c guards', async () => {
  const existing = new Set([
    '/custom/wine',
    '/home/gamer/.wine',
    '/home/gamer/.wine/drive_c',
    '/home/gamer/.wine/drive_c/users',
    '/home/gamer/.wine/drive_c/users/steamuser/AppData/Roaming',
    '/home/gamer/.wine/drive_c/users/steamuser/AppData/Local',
    '/home/gamer/.wine/drive_c/users/steamuser/AppData/LocalLow',
    '/home/gamer/.wine/drive_c/users/Public/AppData/Roaming',
    '/home/gamer/.wine/drive_c/users/DEFAULT/AppData/Roaming',
    '/home/gamer/.wine/drive_c/users/All Users/AppData/Roaming',
    '/home/gamer/.wine/drive_c/users/default user/AppData/Roaming',
    '/home/gamer/.steam/steam/steamapps/compatdata',
    '/home/gamer/.steam/steam/steamapps/compatdata/12345/pfx',
    '/home/gamer/.var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps/compatdata',
    '/home/gamer/.var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps/compatdata/67890/pfx',
    '/mnt/games/my-prefix',
    '/home/gamer/drive_c_backups',
  ]);
  const dirMap: Record<string, string[]> = {
    '/home/gamer/.steam/steam/steamapps/compatdata': ['12345'],
    '/home/gamer/.var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps/compatdata': ['67890'],
    '/home/gamer/.wine/drive_c/users': ['steamuser', 'Public', 'DEFAULT', 'All Users', 'default user'],
  };

  const envPaths = new StandardEnvironmentPaths({
    platform: 'linux',
    homeDir: '/home/gamer',
    env: { WINEPREFIX: '/custom/wine' },
    fileSystem: {
      exists: async (p) => existing.has(p),
      readdir: async (p) => dirMap[p] ?? [],
    },
  });

  const prefixes = await envPaths.getWinePrefixes('/mnt/games/my-prefix/drive_c/Game');
  assert.deepStrictEqual(prefixes, [
    '/custom/wine',
    '/home/gamer/.wine',
    '/home/gamer/.steam/steam/steamapps/compatdata/12345/pfx',
    '/home/gamer/.var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps/compatdata/67890/pfx',
    '/mnt/games/my-prefix',
  ]);

  // Empty/whitespace WINEPREFIX rejected
  const whitespaceEnv = new StandardEnvironmentPaths({
    platform: 'linux',
    homeDir: '/home/gamer',
    env: { WINEPREFIX: '   ' },
    fileSystem: {
      exists: async (p) => p === '   ' || existing.has(p),
      readdir: async () => [],
    },
  });
  const wsPrefixes = await whitespaceEnv.getWinePrefixes();
  assert.ok(!wsPrefixes.includes('   '));

  // Non-Wine drive_c_backups and root-level /drive_c/Game rejected
  const noPrefix = new StandardEnvironmentPaths({
    platform: 'linux',
    homeDir: '/empty-home',
    env: {},
    fileSystem: {
      exists: async () => true,
      readdir: async () => [],
    },
  });
  assert.deepStrictEqual(
    await noPrefix.getWinePrefixes('/home/gamer/drive_c_backups/Game'),
    ['/empty-home/.wine']
  );
  assert.deepStrictEqual(await noPrefix.getWinePrefixes('/drive_c/Game'), ['/empty-home/.wine']);

  // getWineAppDataPaths resolves <prefix>/drive_c/users and skips system users case-insensitively
  assert.deepStrictEqual(
    await envPaths.getWineAppDataPaths('/home/gamer/.wine', 'Roaming'),
    ['/home/gamer/.wine/drive_c/users/steamuser/AppData/Roaming']
  );
  assert.deepStrictEqual(
    await envPaths.getWineAppDataPaths('/home/gamer/.wine', 'Local'),
    ['/home/gamer/.wine/drive_c/users/steamuser/AppData/Local']
  );
  assert.deepStrictEqual(
    await envPaths.getWineAppDataPaths('/home/gamer/.wine', 'LocalLow'),
    ['/home/gamer/.wine/drive_c/users/steamuser/AppData/LocalLow']
  );
});

test('StandardEnvironmentPaths (win32): drive_c ancestor extraction and bare drive-letter root guard', async () => {
  const existing = new Set(['Z:\\home\\gamer\\.wine', 'C:\\']);
  const envPaths = new StandardEnvironmentPaths({
    platform: 'win32',
    homeDir: '',
    env: {},
    fileSystem: {
      exists: async (p) => existing.has(p),
      readdir: async () => [],
    },
  });

  assert.deepStrictEqual(
    await envPaths.getWinePrefixes('Z:\\home\\gamer\\.wine\\drive_c\\Game'),
    ['Z:\\home\\gamer\\.wine']
  );
  assert.deepStrictEqual(
    await envPaths.getWinePrefixes('Z:/home/gamer/.wine/drive_c/Game'),
    ['Z:\\home\\gamer\\.wine']
  );
  // Bare drive-letter root C:\drive_c\MyGame must be skipped (never resolved to process.cwd())
  assert.deepStrictEqual(await envPaths.getWinePrefixes('C:\\drive_c\\MyGame'), []);
});

test('NodeFileSystemProvider: empty-home safety returns empty string for macOS paths', () => {
  const provider = new NodeFileSystemProvider();
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;

  try {
    process.env.HOME = '';
    process.env.USERPROFILE = '';
    assert.strictEqual(provider.getMacApplicationSupportHome(), '');
    assert.strictEqual(provider.getMacPreferencesHome(), '');
  } finally {
    if (originalHome !== undefined) process.env.HOME = originalHome;
    else delete process.env.HOME;
    if (originalUserProfile !== undefined) process.env.USERPROFILE = originalUserProfile;
    else delete process.env.USERPROFILE;
  }
});
