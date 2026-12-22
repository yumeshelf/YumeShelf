import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AddonLifecycleEngine,
  InMemoryAddonFileSystem,
  InstalledAddonStore,
  ManagedItemsService,
  buildCanonicalFolderKey,
  computeGameDirHash,
  isAddonError,
  parseAddonManifest,
  type AddonLogger,
  type AddonManifest,
  type GameFolderEntry,
  type IAddonSessionGamePort,
  type InstalledAddonRecord,
  type SessionGameRecordView,
} from '../dist/index.js';

function makeSwapAddonManifest(overrides: Record<string, unknown> = {}): AddonManifest {
  return parseAddonManifest({
    manifestVersion: 1,
    id: 'rpgm-pretranslator',
    name: 'RPGM Pre-Translator',
    version: '2.0.0',
    description: 'Capability-based RPGM pretranslator',
    author: 'YumeShelf',
    category: 'translation',
    engineCompatibility: ['RPGM'],
    configSchema: [
      {
        key: 'activeLang',
        type: 'select',
        label: 'Active Language',
      },
    ],
    itemsSchema: [
      {
        id: 'translations',
        label: 'Translations',
        kind: 'directory-pattern',
        root: 'gameDir',
        patterns: ['www/data_*', 'data_*'],
        descriptorFile: '.yumeshelf-item.json',
        selectableAs: 'activeLang',
      },
      {
        id: 'cache',
        label: 'Cache',
        kind: 'path',
        root: 'addonDataDir',
        paths: ['cache/{{gameHash}}'],
      },
      {
        id: 'shims',
        label: 'Deployed Shims',
        kind: 'deployed-shims',
        root: 'gameDir',
      },
    ],
    directorySwap: {
      itemCategoryId: 'translations',
      selectionSettingKey: 'activeLang',
      targetCandidates: ['www/data', 'data'],
      backupSuffix: '.yumeshelf-orig',
    },
    actions: [
      {
        id: 'translate',
        label: 'Translate',
        argsTemplate: ['--dir', '{{gameDir}}'],
      },
    ],
    variants: [
      {
        id: 'node-cli',
        os: ['win32', 'linux', 'darwin'],
        arch: ['x64', 'arm64', 'x86'],
        downloadUrl: 'https://cdn.example.com/rpgm-2.0.0.zip',
        sha256: 'a'.repeat(64),
        entryPoint: 'dist/cli.mjs',
        runtime: 'node',
      },
    ],
    ...overrides,
  });
}

function makeInstalledRecord(addonsDir: string, manifest: AddonManifest): InstalledAddonRecord {
  return {
    id: manifest.id,
    version: manifest.version,
    installedAt: '2026-01-01T00:00:00.000Z',
    pinned: false,
    autoUpdate: false,
    installDir: `${addonsDir}/${manifest.id}`,
    manifest,
  };
}

function makeLogger() {
  const events: Array<{ level: string; message: string; meta?: Readonly<Record<string, unknown>> }> = [];
  const logger: AddonLogger = {
    debug: (message, meta) => events.push({ level: 'debug', message, meta }),
    info: (message, meta) => events.push({ level: 'info', message, meta }),
    warn: (message, meta) => events.push({ level: 'warn', message, meta }),
    error: (message, meta) => events.push({ level: 'error', message, meta }),
  };
  return { logger, events };
}

describe('buildCanonicalFolderKey', () => {
  it('normalizes whitespace, dot segments, trailing slashes, mixed separators, and drive/UNC paths without changing computeGameDirHash', () => {
    const k1 = buildCanonicalFolderKey('  C:/Games/Foo/./Bar/../Baz/  ', 'win32');
    const k2 = buildCanonicalFolderKey('c:\\games\\foo\\baz', 'win32');
    assert.equal(k1, 'c:/games/foo/baz');
    assert.equal(k1, k2);

    const u1 = buildCanonicalFolderKey('\\\\Server\\Share\\Game\\Sub\\..', 'win32');
    const u2 = buildCanonicalFolderKey('//server/share/game/', 'linux');
    assert.equal(u1, '//server/share/game');
    assert.equal(u1, u2);

    const p1 = buildCanonicalFolderKey('/games/Alpha/./Beta/', 'linux');
    const p2 = buildCanonicalFolderKey('/games/Alpha/Beta', 'linux');
    assert.equal(p1, '/games/Alpha/Beta');
    assert.equal(p1, p2);
    assert.notEqual(
      buildCanonicalFolderKey('/games/Alpha', 'linux'),
      buildCanonicalFolderKey('/games/alpha', 'linux')
    );
    assert.equal(
      buildCanonicalFolderKey('/games/Alpha', 'darwin'),
      buildCanonicalFolderKey('/games/alpha', 'darwin')
    );

    // computeGameDirHash remains unchanged and stable
    const hashWin = computeGameDirHash('C:/Games/Demo/', 'win32');
    const hashWinBackslash = computeGameDirHash('C:\\Games\\Demo', 'win32');
    assert.equal(hashWin, hashWinBackslash);
  });
});

describe('ManagedItemsService', () => {
  it('scans all 3 item kinds including {{gameHash}} across platforms, skips reserved host artifacts and targetCandidates', async () => {
    for (const targetPlatform of ['win32', 'darwin', 'linux'] as const) {
      const fs = new InMemoryAddonFileSystem();
      const addonsDir = '/addons';
      const addonDataDir = '/addon-data';
      const gameDir = '/games/rpgm-demo';
      const manifest = makeSwapAddonManifest();
      const installedStore = new InstalledAddonStore(`${addonsDir}/installed.json`, fs);
      await fs.mkdir(addonsDir, { recursive: true });
      await installedStore.upsert(makeInstalledRecord(addonsDir, manifest));

      await fs.mkdir(`${gameDir}/www/data`, { recursive: true });
      await fs.writeFile(`${gameDir}/www/data/Actors.json`, '[]');
      await fs.mkdir(`${gameDir}/www/data_en`, { recursive: true });
      await fs.writeFile(`${gameDir}/www/data_en/Actors.json`, '["en"]');
      await fs.writeFile(
        `${gameDir}/www/data_en/.yumeshelf-item.json`,
        '\uFEFF' + JSON.stringify({ label: 'English', swapTarget: 'WWW/DATA', metadata: { lang: 'en' } })
      );

      // Reserved artifacts that MUST be skipped during scan
      await fs.mkdir(`${gameDir}/www/data.yumeshelf-orig`, { recursive: true });
      await fs.writeFile(`${gameDir}/www/data.yumeshelf-orig/Actors.json`, 'orig');
      await fs.mkdir(`${gameDir}/www/data_tmp.yumeshelf-bak`, { recursive: true });
      await fs.mkdir(`${gameDir}/www/data_orig.yumeshelf-orig`, { recursive: true });

      const gameHash = computeGameDirHash(gameDir, targetPlatform);
      const cacheDir = `${addonDataDir}/${manifest.id}/cache/${gameHash}`;
      await fs.mkdir(cacheDir, { recursive: true });
      await fs.writeFile(`${cacheDir}/entries.json`, '{"a":1}');

      const lifecycleEngine = new AddonLifecycleEngine(fs, { targetPlatform });
      const gameRecord: SessionGameRecordView = {
        folderPath: gameDir,
        addons: [{ addonId: manifest.id, enabled: true, settings: { activeLang: 'en' } }],
      };
      const gamePort: IAddonSessionGamePort = {
        getGameRecord: async () => gameRecord,
        listAllGameFolderPaths: async () => [gameDir],
        isGameActive: () => false,
      };

      const service = new ManagedItemsService({
        fs,
        addonDataDir,
        installedStore,
        lifecycleEngine,
        gamePort,
        hasBlockingTaskForGame: () => false,
        targetPlatform,
      });

      const snapshot = await service.listItemsForGameAddon('g1', manifest.id);
      assert.equal(snapshot.hasPersistedDeployment, false);
      assert.equal(snapshot.categories.length, 3);

      const transCat = snapshot.categories.find((c) => c.categoryId === 'translations');
      assert.ok(transCat);
      assert.equal(transCat.items.length, 1);
      assert.equal(transCat.items[0].id, 'en');
      assert.equal(transCat.items[0].label, 'English');
      assert.equal(transCat.items[0].swapTarget, 'www/data');
      assert.deepEqual(transCat.items[0].metadata, { lang: 'en' });
      assert.equal(transCat.items[0].isActive, false);

      const cacheCat = snapshot.categories.find((c) => c.categoryId === 'cache');
      assert.ok(cacheCat);
      assert.equal(cacheCat.items.length, 1);
      assert.equal(cacheCat.items[0].relPath, `cache/${gameHash}`);
      assert.equal(cacheCat.items[0].fileCount, 1);

      const shimsCat = snapshot.categories.find((c) => c.categoryId === 'shims');
      assert.ok(shimsCat);
      assert.equal(shimsCat.items.length, 0);
    }
  });

  it('resolveSwapSelectionForLaunch performs zero readdir calls, validates itemId, rejects symlinks, skips >64KB descriptors without readFile', async () => {
    const fs = new InMemoryAddonFileSystem();
    const addonsDir = '/addons';
    const addonDataDir = '/addon-data';
    const gameDir = '/games/rpgm-demo';
    const manifest = makeSwapAddonManifest();
    const installedStore = new InstalledAddonStore(`${addonsDir}/installed.json`, fs);
    await fs.mkdir(addonsDir, { recursive: true });
    await installedStore.upsert(makeInstalledRecord(addonsDir, manifest));

    await fs.mkdir(`${gameDir}/www/data`, { recursive: true });
    await fs.mkdir(`${gameDir}/www/data_en`, { recursive: true });
    await fs.writeFile(`${gameDir}/www/data_en/Map.json`, '{}');
    await fs.mkdir(`${gameDir}/data_big`, { recursive: true });
    await fs.writeFile(`${gameDir}/data_big/.yumeshelf-item.json`, 'x'.repeat(70_000));
    await fs.mkdir(`${gameDir}/SaveData`, { recursive: true });
    await fs.mkdir(`${gameDir}/SaveData/data_sneaky`, { recursive: true });
    await fs.addSymlink(`${gameDir}/mods-link`, `${gameDir}/SaveData`);
    await fs.mkdir(`${gameDir}/www/data_sym`, { recursive: true });
    await fs.addSymlink(`${gameDir}/www/data_sym2`, `${gameDir}/outside`);

    const manifestWithInRoot = makeSwapAddonManifest({
      itemsSchema: [
        {
          id: 'translations',
          label: 'Translations',
          kind: 'directory-pattern',
          root: 'gameDir',
          patterns: ['www/data_*', 'data_*', 'mods-link/data_*'],
          descriptorFile: '.yumeshelf-item.json',
          selectableAs: 'activeLang',
        },
      ],
    });
    await installedStore.upsert(makeInstalledRecord(addonsDir, manifestWithInRoot));

    let readdirCalls = 0;
    const readFilePaths: string[] = [];
    const origReaddir = fs.readdir.bind(fs);
    const origReadFile = fs.readFile.bind(fs);
    fs.readdir = async (...args) => {
      readdirCalls++;
      return origReaddir(...args);
    };
    fs.readFile = async (...args) => {
      readFilePaths.push(String(args[0]));
      return origReadFile(...args);
    };

    const lifecycleEngine = new AddonLifecycleEngine(fs, { targetPlatform: 'linux' });
    const gamePort: IAddonSessionGamePort = {
      getGameRecord: async () => ({ folderPath: gameDir }),
      listAllGameFolderPaths: async () => [gameDir],
      isGameActive: () => false,
    };

    const { logger, events } = makeLogger();
    const service = new ManagedItemsService({
      fs,
      addonDataDir,
      installedStore,
      lifecycleEngine,
      gamePort,
      hasBlockingTaskForGame: () => false,
      targetPlatform: 'linux',
      logger,
    });

    // Invalid / reserved-stem itemIds rejected
    for (const bad of ['', '.', '..', 'a/b', 'a\\b', 'COM1', 'CON.txt', 'bad.', '__proto__', 'foo\0bar']) {
      assert.equal(
        await service.resolveSwapSelectionForLaunch('g1', manifestWithInRoot.id, 'translations', bad),
        undefined,
        `expected ${JSON.stringify(bad)} to be rejected`
      );
    }

    // Dormant hit without descriptor falls back to existing targetCandidate ('www/data')
    readFilePaths.length = 0;
    const enSel = await service.resolveSwapSelectionForLaunch(
      'g1',
      manifestWithInRoot.id,
      'translations',
      'en'
    );
    assert.deepEqual(enSel, {
      itemId: 'en',
      itemCategoryId: 'translations',
      itemRelPath: 'www/data_en',
      targetRelPath: 'www/data',
      backupSuffix: '.yumeshelf-orig',
    });

    // >64KB descriptor does NOT call fs.readFile on the descriptor
    readFilePaths.length = 0;
    const bigSel = await service.resolveSwapSelectionForLaunch(
      'g1',
      manifestWithInRoot.id,
      'translations',
      'big'
    );
    assert.ok(bigSel);
    assert.equal(
      readFilePaths.some((p) => p.includes('.yumeshelf-item.json')),
      false
    );
    assert.ok(events.some((e) => e.meta?.operation === 'managedItems.invalidDescriptor'));

    // Direct symlink rejected
    await assert.rejects(
      () =>
        service.resolveSwapSelectionForLaunch(
          'g1',
          manifestWithInRoot.id,
          'translations',
          'sym2'
        ),
      (err: unknown) => isAddonError(err) && err.code === 'PATH_CONTAINMENT_VIOLATION'
    );

    // Zero readdir calls across the entire resolver test
    assert.equal(readdirCalls, 0);
  });

  it('enforces call-level shared scan bounds and emits a single summary scanTruncated warning', async () => {
    const fs = new InMemoryAddonFileSystem();
    const addonsDir = '/addons';
    const addonDataDir = '/addon-data';
    const gameDir = '/games/rpgm-demo';
    const manifest = makeSwapAddonManifest();
    const installedStore = new InstalledAddonStore(`${addonsDir}/installed.json`, fs);
    await fs.mkdir(addonsDir, { recursive: true });
    await installedStore.upsert(makeInstalledRecord(addonsDir, manifest));

    await fs.mkdir(`${gameDir}/www/data`, { recursive: true });
    await fs.mkdir(`${gameDir}/www/data_en`, { recursive: true });
    await fs.writeFile(`${gameDir}/www/data_en/a.json`, '1234');
    await fs.writeFile(`${gameDir}/www/data_en/b.json`, '5678');
    await fs.mkdir(`${gameDir}/www/data_vi`, { recursive: true });
    await fs.writeFile(`${gameDir}/www/data_vi/a.json`, '1234');
    await fs.writeFile(`${gameDir}/www/data_vi/b.json`, '5678');

    const { logger, events } = makeLogger();
    const service = new ManagedItemsService({
      fs,
      addonDataDir,
      installedStore,
      lifecycleEngine: new AddonLifecycleEngine(fs, { targetPlatform: 'linux' }),
      gamePort: {
        getGameRecord: async () => ({ folderPath: gameDir }),
        listAllGameFolderPaths: async () => [gameDir],
        isGameActive: () => false,
      },
      hasBlockingTaskForGame: () => false,
      maxScanEntries: 3,
      maxScanDepth: 4,
      targetPlatform: 'linux',
      logger,
    });

    const snap = await service.listItemsForGameAddon('g1', manifest.id);
    const transCat = snap.categories.find((c) => c.categoryId === 'translations');
    assert.ok(transCat);
    const totalFiles = transCat.items.reduce((acc, item) => acc + item.fileCount, 0);
    assert.equal(totalFiles, 3);
    const truncLogs = events.filter((e) => e.meta?.operation === 'managedItems.scanTruncated');
    assert.equal(truncLogs.length, 1);
  });

  it('rejects symlinked addonDataDir parent and sibling-pointing leaf without deleting sibling data', async () => {
    const fs = new InMemoryAddonFileSystem();
    const addonsDir = '/addons';
    const addonDataDir = '/addon-data';
    const gameDir = '/games/rpgm-demo';
    const manifest = makeSwapAddonManifest();
    const installedStore = new InstalledAddonStore(`${addonsDir}/installed.json`, fs);
    await fs.mkdir(addonsDir, { recursive: true });
    await installedStore.upsert(makeInstalledRecord(addonsDir, manifest));

    const gameHash = computeGameDirHash(gameDir, 'linux');
    await fs.mkdir(gameDir, { recursive: true });
    await fs.mkdir(`${addonDataDir}/other-addon/cache/${gameHash}`, { recursive: true });
    await fs.writeFile(`${addonDataDir}/other-addon/cache/${gameHash}/secret.txt`, 'keep-me');
    await fs.addSymlink(`${addonDataDir}/${manifest.id}`, `${addonDataDir}/other-addon`);

    const service = new ManagedItemsService({
      fs,
      addonDataDir,
      installedStore,
      lifecycleEngine: new AddonLifecycleEngine(fs, { targetPlatform: 'linux' }),
      gamePort: {
        getGameRecord: async () => ({ folderPath: gameDir }),
        listAllGameFolderPaths: async () => [gameDir],
        isGameActive: () => false,
      },
      hasBlockingTaskForGame: () => false,
      targetPlatform: 'linux',
    });

    await assert.rejects(
      () => service.listItemsForGameAddon('g1', manifest.id),
      (err: unknown) => isAddonError(err) && err.code === 'PATH_CONTAINMENT_VIOLATION'
    );
    await assert.rejects(
      () => service.deleteItem('g1', manifest.id, 'cache', `cache/${gameHash}`),
      (err: unknown) => isAddonError(err) && err.code === 'PATH_CONTAINMENT_VIOLATION'
    );
    assert.equal(
      await fs.exists(`${addonDataDir}/other-addon/cache/${gameHash}/secret.txt`),
      true
    );
  });

  it('auto-reverts active directorySwap item before deleting and clears stale selectableAs setting', async () => {
    const fs = new InMemoryAddonFileSystem();
    const addonsDir = '/addons';
    const addonDataDir = '/addon-data';
    const gameDir = '/games/rpgm-demo';
    const manifest = makeSwapAddonManifest();
    const installedStore = new InstalledAddonStore(`${addonsDir}/installed.json`, fs);
    await fs.mkdir(addonsDir, { recursive: true });
    await installedStore.upsert(makeInstalledRecord(addonsDir, manifest));

    await fs.mkdir(`${gameDir}/www/data`, { recursive: true });
    await fs.writeFile(`${gameDir}/www/data/Actors.json`, 'orig');
    await fs.mkdir(`${gameDir}/www/data_en`, { recursive: true });
    await fs.writeFile(`${gameDir}/www/data_en/Actors.json`, 'translated');

    const lifecycleEngine = new AddonLifecycleEngine(fs, { targetPlatform: 'linux' });
    await lifecycleEngine.prepareLaunch(gameDir, [
      {
        manifest,
        installDir: `${addonsDir}/${manifest.id}`,
        swapSelection: {
          itemId: 'en',
          itemCategoryId: 'translations',
          itemRelPath: 'www/data_en',
          targetRelPath: 'www/data',
          backupSuffix: '.yumeshelf-orig',
        },
      },
    ]);

    const service = new ManagedItemsService({
      fs,
      addonDataDir,
      installedStore,
      lifecycleEngine,
      gamePort: {
        getGameRecord: async () => ({
          folderPath: gameDir,
          addons: [{ addonId: manifest.id, enabled: true, settings: { activeLang: 'en' } }],
        }),
        listAllGameFolderPaths: async () => [gameDir],
        isGameActive: () => false,
      },
      hasBlockingTaskForGame: () => false,
      targetPlatform: 'linux',
    });

    const snap = await service.listItemsForGameAddon('g1', manifest.id);
    assert.equal(snap.hasPersistedDeployment, true);
    const transCat = snap.categories.find((c) => c.categoryId === 'translations');
    assert.ok(transCat);
    assert.equal(transCat.items.length, 1);
    assert.equal(transCat.items[0].id, 'en');
    assert.equal(transCat.items[0].isActive, true);
    assert.equal(transCat.items[0].relPath, 'www/data');

    const delRes = await service.deleteItem('g1', manifest.id, 'translations', 'en');
    assert.deepEqual(delRes, {
      deleted: true,
      clearedSettingKey: 'activeLang',
      clearedSettingValue: 'en',
    });
    assert.equal(await fs.readFile(`${gameDir}/www/data/Actors.json`, 'utf8'), 'orig');
    assert.equal(await fs.exists(`${gameDir}/www/data_en`), false);
    assert.equal(await fs.exists(`${gameDir}/www/data.yumeshelf-orig`), false);
  });

  it('rejects in-root ancestor symlink during deleteItem with PATH_CONTAINMENT_VIOLATION', async () => {
    const fs = new InMemoryAddonFileSystem();
    const addonsDir = '/addons';
    const addonDataDir = '/addon-data';
    const gameDir = '/games/rpgm-demo';
    const manifest = makeSwapAddonManifest({
      itemsSchema: [
        {
          id: 'translations',
          label: 'Translations',
          kind: 'directory-pattern',
          root: 'gameDir',
          patterns: ['mods/link/data_*'],
        },
      ],
      configSchema: undefined,
      directorySwap: undefined,
    });
    const installedStore = new InstalledAddonStore(`${addonsDir}/installed.json`, fs);
    await fs.mkdir(addonsDir, { recursive: true });
    await installedStore.upsert(makeInstalledRecord(addonsDir, manifest));

    await fs.mkdir(`${gameDir}/mods`, { recursive: true });
    await fs.mkdir(`${gameDir}/SaveData/data_en`, { recursive: true });
    await fs.writeFile(`${gameDir}/SaveData/data_en/save.dat`, 'important');
    await fs.addSymlink(`${gameDir}/mods/link`, `${gameDir}/SaveData`);

    const service = new ManagedItemsService({
      fs,
      addonDataDir,
      installedStore,
      lifecycleEngine: new AddonLifecycleEngine(fs, { targetPlatform: 'linux' }),
      gamePort: {
        getGameRecord: async () => ({ folderPath: gameDir }),
        listAllGameFolderPaths: async () => [gameDir],
        isGameActive: () => false,
      },
      hasBlockingTaskForGame: () => false,
      targetPlatform: 'linux',
    });

    await assert.rejects(
      () => service.deleteItem('g1', manifest.id, 'translations', 'en'),
      (err: unknown) => isAddonError(err) && err.code === 'PATH_CONTAINMENT_VIOLATION'
    );
    assert.equal(await fs.exists(`${gameDir}/SaveData/data_en/save.dat`), true);
  });

  it('enforces aliased gameKey + logicalGameId locks on deleteItem, cleanPersistedDeployment, and revertAllPersistedForAddon', async () => {
    const fs = new InMemoryAddonFileSystem();
    const addonsDir = '/addons';
    const addonDataDir = '/addon-data';
    const gameDir = '/games/rpgm-demo';
    const manifest = makeSwapAddonManifest();
    const installedStore = new InstalledAddonStore(`${addonsDir}/installed.json`, fs);
    await fs.mkdir(addonsDir, { recursive: true });
    await installedStore.upsert(makeInstalledRecord(addonsDir, manifest));
    await fs.mkdir(`${gameDir}/www/data_en`, { recursive: true });

    const entries: GameFolderEntry[] = [
      { gameKey: 'alias-a', folderPath: `${gameDir}/`, logicalGameId: 'logical-1' },
      { gameKey: 'alias-b', folderPath: gameDir, logicalGameId: 'logical-1' },
    ];
    let activeKeys = new Set<string>(['logical-1']);
    const lockOrder: string[] = [];

    const service = new ManagedItemsService({
      fs,
      addonDataDir,
      installedStore,
      lifecycleEngine: new AddonLifecycleEngine(fs, { targetPlatform: 'linux' }),
      gamePort: {
        getGameRecord: async () => ({ folderPath: gameDir }),
        listAllGameFolderPaths: async () => [gameDir],
        listAllGameFolderEntries: async () => entries,
        isGameActive: (k) => activeKeys.has(k),
      },
      hasBlockingTaskForGame: () => false,
      withGameMutationLock: async (key, fn) => {
        lockOrder.push(key);
        return fn();
      },
      targetPlatform: 'linux',
    });

    await assert.rejects(
      () => service.deleteItem('alias-a', manifest.id, 'translations', 'en'),
      (err: unknown) => isAddonError(err) && err.code === 'TASK_GAME_ACTIVE_CONFLICT'
    );
    await assert.rejects(
      () => service.cleanPersistedDeployment('alias-a', manifest.id),
      (err: unknown) => isAddonError(err) && err.code === 'TASK_GAME_ACTIVE_CONFLICT'
    );
    await assert.rejects(
      () => service.revertAllPersistedForAddon(manifest.id),
      (err: unknown) => isAddonError(err) && err.code === 'TASK_GAME_ACTIVE_CONFLICT'
    );

    // Clear active flag -> revertAllPersistedForAddon acquires locks in sorted order
    activeKeys = new Set<string>();
    lockOrder.length = 0;
    await service.revertAllPersistedForAddon(manifest.id);
    assert.deepEqual(lockOrder, ['alias-a', 'alias-b']);
  });

  it('guards shared addonDataDir deletes with hasTaskForAddon, handles intra-delete TOCTOU, and fails closed on colliding raw paths', async () => {
    const fs = new InMemoryAddonFileSystem();
    const addonsDir = '/addons';
    const addonDataDir = '/addon-data';
    const gameADir = '/games/game-a';
    const gameBDir = '/games/game-b';
    const gameBHash = computeGameDirHash(gameBDir, 'linux');
    const addonId = 'shared-model-addon';

    const manifest = parseAddonManifest({
      manifestVersion: 1,
      id: addonId,
      name: 'Shared Model Addon',
      version: '2.1.0',
      author: 'loerei',
      description: 'Tests shared addonDataDir delete guard.',
      category: 'translation',
      engineCompatibility: ['RPGM'],
      variants: [
        {
          id: 'node',
          os: ['linux'],
          arch: ['x64'],
          downloadUrl: 'https://example.com/addon.zip',
          sha256: 'a'.repeat(64),
          entryPoint: 'index.mjs',
          runtime: 'node',
        },
      ],
      actions: [{ id: 'run', label: 'Run', argsTemplate: ['--dir', '{{gameDir}}'] }],
      itemsSchema: [
        {
          id: 'models',
          label: 'Models',
          kind: 'path',
          root: 'addonDataDir',
          paths: ['bergamot-models'],
        },
        {
          id: 'cache',
          label: 'Cache',
          kind: 'path',
          root: 'addonDataDir',
          paths: ['cache/{{gameHash}}'],
        },
        {
          id: 'game-local',
          label: 'Game Local',
          kind: 'path',
          root: 'gameDir',
          paths: ['local-output'],
        },
        {
          id: 'colliding-cache',
          label: 'Colliding Cache',
          kind: 'path',
          root: 'addonDataDir',
          paths: ['colliding/{{gameHash}}', `colliding/${gameBHash}`],
        },
      ],
    });

    const installedStore = new InstalledAddonStore(`${addonsDir}/installed.json`, fs);
    await fs.mkdir(addonsDir, { recursive: true });
    await installedStore.upsert(makeInstalledRecord(addonsDir, manifest));

    const sharedPath = `${addonDataDir}/${addonId}/bergamot-models`;
    const gameACache = `${addonDataDir}/${addonId}/cache/${computeGameDirHash(gameADir, 'linux')}`;
    const gameBCache = `${addonDataDir}/${addonId}/cache/${gameBHash}`;
    const gameBLocal = `${gameBDir}/local-output`;
    const collidingPath = `${addonDataDir}/${addonId}/colliding/${gameBHash}`;

    await fs.mkdir(sharedPath, { recursive: true });
    await fs.writeFile(`${sharedPath}/ja-en.bin`, 'model');
    await fs.mkdir(gameACache, { recursive: true });
    await fs.writeFile(`${gameACache}/a.json`, '{}');
    await fs.mkdir(gameBCache, { recursive: true });
    await fs.writeFile(`${gameBCache}/b.json`, '{}');
    await fs.mkdir(gameBLocal, { recursive: true });
    await fs.writeFile(`${gameBLocal}/out.txt`, 'ok');
    await fs.mkdir(collidingPath, { recursive: true });
    await fs.writeFile(`${collidingPath}/c.json`, '{}');

    let addonTaskActive = true;
    const service = new ManagedItemsService({
      fs,
      addonDataDir,
      installedStore,
      lifecycleEngine: new AddonLifecycleEngine(fs, { targetPlatform: 'linux' }),
      gamePort: {
        getGameRecord: async (k) => ({ folderPath: k === 'game-a' ? gameADir : gameBDir }),
        listAllGameFolderPaths: async () => [gameADir, gameBDir],
        isGameActive: () => false,
      },
      hasBlockingTaskForGame: () => false,
      hasTaskForAddon: (id) => id === addonId && addonTaskActive,
      targetPlatform: 'linux',
    });

    // (a) Deleting shared addonDataDir path while task active/queued rejects with TASK_GAME_ACTIVE_CONFLICT
    await assert.rejects(
      () => service.deleteItem('game-b', addonId, 'models', 'bergamot-models'),
      (err: unknown) => isAddonError(err) && err.code === 'TASK_GAME_ACTIVE_CONFLICT'
    );
    assert.equal(await fs.exists(sharedPath), true);

    // (c) Deleting per-game cache/{{gameHash}} from Game B succeeds while addon task is active
    const cacheDel = await service.deleteItem('game-b', addonId, 'cache', `cache/${gameBHash}`);
    assert.equal(cacheDel.deleted, true);
    assert.equal(await fs.exists(gameBCache), false);
    assert.equal(await fs.exists(gameACache), true);
    assert.equal(await fs.exists(sharedPath), true);

    // (d) Deleting root: 'gameDir' path with no {{gameHash}} remains allowed
    const localDel = await service.deleteItem('game-b', addonId, 'game-local', 'local-output');
    assert.equal(localDel.deleted, true);
    assert.equal(await fs.exists(gameBLocal), false);

    // (f) Colliding raw category.paths entry fails closed with TASK_GAME_ACTIVE_CONFLICT
    await assert.rejects(
      () => service.deleteItem('game-b', addonId, 'colliding-cache', `colliding/${gameBHash}`),
      (err: unknown) => isAddonError(err) && err.code === 'TASK_GAME_ACTIVE_CONFLICT'
    );
    assert.equal(await fs.exists(collidingPath), true);

    // (e) Intra-deleteItem async TOCTOU re-check before fs.rm
    addonTaskActive = false;
    const origRealpath = fs.realpath.bind(fs);
    let flipped = false;
    fs.realpath = async (p: string) => {
      const resolved = await origRealpath(p);
      if (!flipped && p.endsWith('bergamot-models')) {
        flipped = true;
        addonTaskActive = true;
      }
      return resolved;
    };
    await assert.rejects(
      () => service.deleteItem('game-b', addonId, 'models', 'bergamot-models'),
      (err: unknown) => isAddonError(err) && err.code === 'TASK_GAME_ACTIVE_CONFLICT'
    );
    assert.equal(await fs.exists(sharedPath), true);
    fs.realpath = origRealpath;

    // (b) Deleting shared path when hasTaskForAddon returns false succeeds
    addonTaskActive = false;
    const sharedDel = await service.deleteItem('game-b', addonId, 'models', 'bergamot-models');
    assert.equal(sharedDel.deleted, true);
    assert.equal(await fs.exists(sharedPath), false);
  });
});
