import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AddonLifecycleEngine,
  InMemoryAddonFileSystem,
  InstalledAddonStore,
  ManagedItemsService,
  SESSION_FILE_NAME,
  parseAddonManifest,
  resolveAddonCapabilities,
  resolveEffectiveCleanOnExit,
  type AddonManifest,
  type IAddonSessionGamePort,
  type InstalledAddonRecord,
} from '../dist/index.js';

const BUNDLE_SHA256 = '0ddb0c01e75faaf36c6290166d10d5a675075fc6895951380cdeb2ec33c86189';
const BUNDLE_URL =
  'https://github.com/yumeshelf/addon-xunity-autotranslator/releases/download/v1.0.0/addon-xunity-autotranslator-win32-v1.0.0.zip';
const BUNDLE_URL_V2 =
  'https://github.com/yumeshelf/addon-xunity-autotranslator/releases/download/v2.0.0/addon-xunity-autotranslator-win32-v2.0.0.zip';

const AUTO_TRANSLATOR_TEMPLATE = `[Service]
Endpoint={{settings.endpoint}}

[General]
Language={{settings.targetLanguage}}
FromLanguage={{settings.fromLanguage}}

[Behaviour]
EnableBatching=False
EnableUIResizing=True
MaxCharactersPerTranslation=200
IgnoreWhitespaceInDialogue=True
MinDialogueChars=1
TextGetterCompatibilityMode=True
`;

function makeXUnityManifest(): AddonManifest {
  const makeVariant = (
    id: 'mono-x64' | 'mono-x86' | 'il2cpp-x64' | 'il2cpp-x86',
    arch: 'x64' | 'x86',
    engineVariant: 'mono' | 'il2cpp'
  ) => ({
    id,
    os: ['win32'] as const,
    arch: [arch] as const,
    engineVariant,
    downloadUrl: BUNDLE_URL,
    sha256: BUNDLE_SHA256,
    shimRoot: id,
    shimFiles: [
      'winhttp.dll',
      'doorstop_config.ini',
      engineVariant === 'mono'
        ? 'BepInEx/core/BepInEx.Preloader.dll'
        : 'BepInEx/core/BepInEx.Preloader.Core.dll',
      'BepInEx/plugins/XUnity.AutoTranslator/XUnity.AutoTranslator.Plugin.BepInEx.dll',
    ],
    shimTemplates: [
      {
        source: 'templates/AutoTranslatorConfig.ini.template',
        target: 'BepInEx/config/AutoTranslatorConfig.ini',
      },
    ],
  });

  return parseAddonManifest({
    manifestVersion: 1,
    id: 'xunity-autotranslator',
    name: 'XUnity.AutoTranslator',
    version: '1.0.0',
    author: 'loerei',
    authorUrl: 'https://github.com/loerei',
    repositoryUrl: 'https://github.com/yumeshelf/addon-xunity-autotranslator',
    description:
      'Automatic in-game text translation for Unity (Mono & IL2CPP, x86 & x64) games powered by BepInEx and XUnity.AutoTranslator.',
    category: 'translation',
    engineCompatibility: ['Unity'],
    strategy: 'shim',
    configSchema: [
      {
        key: 'endpoint',
        type: 'select',
        label: 'Translation Endpoint',
        default: 'GoogleTranslateV2',
        options: ['GoogleTranslateV2', 'DeepLTranslate', 'BingTranslate'],
      },
      { key: 'targetLanguage', type: 'string', label: 'Target Language', default: 'en' },
      { key: 'fromLanguage', type: 'string', label: 'Source Language', default: 'ja' },
    ],
    variants: [
      makeVariant('mono-x64', 'x64', 'mono'),
      makeVariant('mono-x86', 'x86', 'mono'),
      makeVariant('il2cpp-x64', 'x64', 'il2cpp'),
      makeVariant('il2cpp-x86', 'x86', 'il2cpp'),
    ],
    readmeUrl: 'https://raw.githubusercontent.com/yumeshelf/addon-xunity-autotranslator/main/README.md',
  });
}

function makeXUnityV2Manifest(): AddonManifest {
  const makeVariant = (
    id: 'mono-x64' | 'mono-x86' | 'il2cpp-x64' | 'il2cpp-x86',
    arch: 'x64' | 'x86',
    engineVariant: 'mono' | 'il2cpp'
  ) => ({
    id,
    os: ['win32'] as const,
    arch: [arch] as const,
    engineVariant,
    downloadUrl: BUNDLE_URL_V2,
    sha256: BUNDLE_SHA256,
    shimRoot: id,
    shimFiles: [
      'winhttp.dll',
      'doorstop_config.ini',
      engineVariant === 'mono'
        ? 'BepInEx/core/BepInEx.Preloader.dll'
        : 'BepInEx/core/BepInEx.Preloader.Core.dll',
      'BepInEx/plugins/XUnity.AutoTranslator/XUnity.AutoTranslator.Plugin.BepInEx.dll',
    ],
    shimTemplates: [
      {
        source: 'templates/AutoTranslatorConfig.ini.template',
        target: 'BepInEx/config/AutoTranslatorConfig.ini',
      },
    ],
  });

  return parseAddonManifest({
    manifestVersion: 1,
    id: 'xunity-autotranslator',
    name: 'XUnity.AutoTranslator Wrapper',
    version: '2.0.0',
    author: 'loerei',
    authorUrl: 'https://github.com/loerei',
    repositoryUrl: 'https://github.com/yumeshelf/addon-xunity-autotranslator',
    description:
      'Translates Unity (Mono and IL2CPP, x86 and x64) game text at runtime using BepInEx and XUnity.AutoTranslator.',
    category: 'translation',
    engineCompatibility: ['Unity'],
    minAppVersion: '3.2.0',
    cleanOnExitDefault: false,
    itemsSchema: [
      {
        id: 'translations',
        label: 'Cached Translations',
        description: 'Auto-generated and manually edited XUnity translation dictionaries.',
        kind: 'path',
        root: 'gameDir',
        paths: ['BepInEx/Translation'],
      },
      {
        id: 'logs-and-cache',
        label: 'Logs & Cache',
        description: 'BepInEx runtime log output and disk cache.',
        kind: 'path',
        root: 'gameDir',
        paths: ['BepInEx/LogOutput.log', 'BepInEx/cache'],
      },
      {
        id: 'deployed-shims',
        label: 'Deployed BepInEx Files',
        description: 'BepInEx and XUnity.AutoTranslator shim files deployed into the game directory.',
        kind: 'deployed-shims',
        root: 'gameDir',
      },
    ],
    configSchema: [
      {
        key: 'endpoint',
        type: 'select',
        label: 'Translation Endpoint',
        default: 'GoogleTranslateV2',
        options: ['GoogleTranslateV2', 'DeepLTranslate', 'BingTranslate'],
      },
      { key: 'targetLanguage', type: 'string', label: 'Target Language', default: 'en' },
      { key: 'fromLanguage', type: 'string', label: 'Source Language', default: 'ja' },
    ],
    variants: [
      makeVariant('mono-x64', 'x64', 'mono'),
      makeVariant('mono-x86', 'x86', 'mono'),
      makeVariant('il2cpp-x64', 'x64', 'il2cpp'),
      makeVariant('il2cpp-x86', 'x86', 'il2cpp'),
    ],
    readmeUrl: 'https://raw.githubusercontent.com/yumeshelf/addon-xunity-autotranslator/main/README.md',
  });
}

async function seedXUnityAddonDir(fs: InMemoryAddonFileSystem, installDir: string): Promise<void> {
  const variants = [
    { id: 'mono-x64', preloader: 'BepInEx.Preloader.dll' },
    { id: 'mono-x86', preloader: 'BepInEx.Preloader.dll' },
    { id: 'il2cpp-x64', preloader: 'BepInEx.Preloader.Core.dll' },
    { id: 'il2cpp-x86', preloader: 'BepInEx.Preloader.Core.dll' },
  ];
  for (const v of variants) {
    await fs.mkdir(`${installDir}/${v.id}/BepInEx/core`, { recursive: true });
    await fs.mkdir(`${installDir}/${v.id}/BepInEx/plugins/XUnity.AutoTranslator`, { recursive: true });
    await fs.mkdir(`${installDir}/${v.id}/templates`, { recursive: true });
    await fs.writeFile(`${installDir}/${v.id}/winhttp.dll`, `winhttp-${v.id}`);
    await fs.writeFile(
      `${installDir}/${v.id}/doorstop_config.ini`,
      `[General]\nenabled=true\ntarget_assembly=BepInEx\\core\\${v.preloader}\nredirect_output_log=true\n`
    );
    await fs.writeFile(`${installDir}/${v.id}/BepInEx/core/${v.preloader}`, `preloader-${v.id}`);
    await fs.writeFile(
      `${installDir}/${v.id}/BepInEx/plugins/XUnity.AutoTranslator/XUnity.AutoTranslator.Plugin.BepInEx.dll`,
      `plugin-${v.id}`
    );
    await fs.writeFile(
      `${installDir}/${v.id}/templates/AutoTranslatorConfig.ini.template`,
      AUTO_TRANSLATOR_TEMPLATE
    );
  }
}

describe('xunity-autotranslator shim parity', () => {
  it('validates manifest structure and deploys selected (mono|il2cpp, x86|x64) payload + rendered AutoTranslatorConfig.ini', async () => {
    const manifest = makeXUnityManifest();
    assert.equal(manifest.strategy, 'shim');
    assert.equal(manifest.variants.length, 4);

    const fs = new InMemoryAddonFileSystem();
    await seedXUnityAddonDir(fs, '/addons/xunity-autotranslator');

    const cases = [
      { variantIndex: 0, id: 'mono-x64', preloader: 'BepInEx.Preloader.dll' },
      { variantIndex: 1, id: 'mono-x86', preloader: 'BepInEx.Preloader.dll' },
      { variantIndex: 2, id: 'il2cpp-x64', preloader: 'BepInEx.Preloader.Core.dll' },
      { variantIndex: 3, id: 'il2cpp-x86', preloader: 'BepInEx.Preloader.Core.dll' },
    ];

    const engine = new AddonLifecycleEngine(fs, { targetPlatform: 'win32' });

    for (const c of cases) {
      const gameDir = `/games/${c.id}`;
      await fs.mkdir(`${gameDir}/BepInEx/config`, { recursive: true });
      await fs.writeFile(`${gameDir}/winhttp.dll`, 'vanilla-winhttp');
      await fs.writeFile(`${gameDir}/BepInEx/config/AutoTranslatorConfig.ini`, 'vanilla-ini');

      await engine.prepareLaunch(gameDir, [
        {
          manifest,
          installDir: '/addons/xunity-autotranslator',
          variantIndex: c.variantIndex,
          settings: {
            endpoint: 'DeepLTranslate',
            targetLanguage: 'en',
            fromLanguage: 'ja',
          },
        },
      ]);

      assert.equal(await fs.readFile(`${gameDir}/winhttp.dll`, 'utf8'), `winhttp-${c.id}`);
      assert.equal(await fs.readFile(`${gameDir}/BepInEx/core/${c.preloader}`, 'utf8'), `preloader-${c.id}`);

      const doorstop = await fs.readFile(`${gameDir}/doorstop_config.ini`, 'utf8');
      assert.ok(doorstop.includes('[General]'));
      assert.ok(doorstop.includes('enabled=true'));
      assert.ok(doorstop.includes(`target_assembly=BepInEx\\core\\${c.preloader}`));
      assert.ok(doorstop.includes('redirect_output_log=true'));

      const renderedIni = (await fs.readFile(`${gameDir}/BepInEx/config/AutoTranslatorConfig.ini`, 'utf8')) as string;
      assert.ok(renderedIni.includes('[Service]'));
      assert.ok(renderedIni.includes('Endpoint=DeepLTranslate'));
      assert.ok(renderedIni.includes('[General]'));
      assert.ok(renderedIni.includes('Language=en'));
      assert.ok(renderedIni.includes('FromLanguage=ja'));
      assert.ok(renderedIni.includes('[Behaviour]'));
      assert.ok(renderedIni.includes('TextGetterCompatibilityMode=True'));

      // User-created translation cache during gameplay
      await fs.mkdir(`${gameDir}/BepInEx/Translation/en/Text`, { recursive: true });
      await fs.writeFile(
        `${gameDir}/BepInEx/Translation/en/Text/_AutoGeneratedTranslations.txt`,
        'こんにちは=Hello'
      );

      await engine.cleanupSession(gameDir);

      // Vanilla files restored, shim files removed, translation cache preserved
      assert.equal(await fs.readFile(`${gameDir}/winhttp.dll`, 'utf8'), 'vanilla-winhttp');
      assert.equal(await fs.readFile(`${gameDir}/BepInEx/config/AutoTranslatorConfig.ini`, 'utf8'), 'vanilla-ini');
      assert.equal(await fs.exists(`${gameDir}/doorstop_config.ini`), false);
      assert.equal(
        await fs.readFile(`${gameDir}/BepInEx/Translation/en/Text/_AutoGeneratedTranslations.txt`, 'utf8'),
        'こんにちは=Hello'
      );
    }
  });

  it('restores pre-existing game files on crash recovery via recoverCrashedSessions', async () => {
    const manifest = makeXUnityManifest();
    const fs = new InMemoryAddonFileSystem();
    await seedXUnityAddonDir(fs, '/addons/xunity-autotranslator');

    const gameDir = '/games/crash-recovery';
    await fs.mkdir(gameDir, { recursive: true });
    await fs.writeFile(`${gameDir}/winhttp.dll`, 'vanilla-winhttp');

    const engine = new AddonLifecycleEngine(fs, { targetPlatform: 'win32' });
    await engine.prepareLaunch(gameDir, [
      {
        manifest,
        installDir: '/addons/xunity-autotranslator',
        variantIndex: 0,
        cleanOnExit: true,
      },
    ]);

    assert.equal(await fs.readFile(`${gameDir}/winhttp.dll`, 'utf8'), 'winhttp-mono-x64');
    assert.equal(await fs.exists(`${gameDir}/${SESSION_FILE_NAME}`), true);

    // Simulate next-launch crash recovery without prior cleanupSession
    await engine.recoverCrashedSessions([gameDir]);

    assert.equal(await fs.readFile(`${gameDir}/winhttp.dll`, 'utf8'), 'vanilla-winhttp');
    assert.equal(await fs.exists(`${gameDir}/${SESSION_FILE_NAME}`), false);
    assert.equal(await fs.exists(`${gameDir}/doorstop_config.ini`), false);
  });
});

describe('xunity-autotranslator v2 capability manifest & managed items parity', () => {
  it('supports persistent deploy, zero-copy repeat launch, config reconciliation, and independent ManagedItemsService deletion', async () => {
    const v2Manifest = makeXUnityV2Manifest();
    assert.equal('strategy' in v2Manifest, false);
    assert.equal(v2Manifest.minAppVersion, '3.2.0');
    assert.equal(v2Manifest.cleanOnExitDefault, false);

    // 1. Capabilities & First Launch
    assert.deepEqual(resolveAddonCapabilities(v2Manifest), {
      hasLaunchBehavior: true,
      hasCompanion: false,
      hasActions: false,
      hasItems: true,
      hasFileDeployment: true,
    });

    const effectiveCleanOnExit = resolveEffectiveCleanOnExit(
      undefined,
      'default',
      v2Manifest.cleanOnExitDefault
    );
    assert.equal(effectiveCleanOnExit, false);
    assert.equal(resolveEffectiveCleanOnExit(undefined, 'default', true), true);

    const fs = new InMemoryAddonFileSystem();
    const addonsDir = '/addons';
    const installDir = `${addonsDir}/xunity-autotranslator`;
    const addonDataDir = '/addon-data';
    const gameDir = '/games/v2-mono-x64';
    const gameKey = 'xunity-v2-game';

    await seedXUnityAddonDir(fs, installDir);
    await fs.mkdir(`${gameDir}/BepInEx/config`, { recursive: true });
    await fs.writeFile(`${gameDir}/winhttp.dll`, 'vanilla-winhttp');
    await fs.writeFile(`${gameDir}/BepInEx/config/AutoTranslatorConfig.ini`, 'vanilla-ini');

    const engine = new AddonLifecycleEngine(fs, { targetPlatform: 'win32' });
    const plan1 = await engine.prepareLaunch(gameDir, [
      {
        manifest: v2Manifest,
        installDir,
        variantIndex: 0,
        settings: {
          endpoint: 'DeepLTranslate',
          targetLanguage: 'en',
          fromLanguage: 'ja',
        },
        cleanOnExit: effectiveCleanOnExit,
      },
    ]);

    assert.deepEqual(plan1.modifiedAddonIds, ['xunity-autotranslator']);
    assert.equal(await fs.readFile(`${gameDir}/winhttp.dll`, 'utf8'), 'winhttp-mono-x64');
    assert.equal(await fs.exists(`${gameDir}/doorstop_config.ini`), true);
    assert.equal(
      await fs.readFile(`${gameDir}/BepInEx/core/BepInEx.Preloader.dll`, 'utf8'),
      'preloader-mono-x64'
    );
    assert.equal(
      await fs.readFile(
        `${gameDir}/BepInEx/plugins/XUnity.AutoTranslator/XUnity.AutoTranslator.Plugin.BepInEx.dll`,
        'utf8'
      ),
      'plugin-mono-x64'
    );
    const ini1 = (await fs.readFile(`${gameDir}/BepInEx/config/AutoTranslatorConfig.ini`, 'utf8')) as string;
    assert.ok(ini1.includes('Endpoint=DeepLTranslate'));
    assert.ok(ini1.includes('Language=en'));
    assert.ok(ini1.includes('FromLanguage=ja'));

    // 2. Persistent Exit (reconcileOnExit, NOT cleanupSession) + recoverCrashedSessions no-op
    await fs.mkdir(`${gameDir}/BepInEx/Translation/en/Text`, { recursive: true });
    await fs.writeFile(
      `${gameDir}/BepInEx/Translation/en/Text/_AutoGeneratedTranslations.txt`,
      'こんにちは=Hello'
    );

    await engine.reconcileOnExit(gameDir);

    const afterExit = await engine.readGameAddonState(gameDir);
    assert.equal(afterExit.kind, 'v2');
    assert.equal(afterExit.state.sessionActive, false);
    assert.equal(afterExit.state.addons['xunity-autotranslator'].status, 'applied');
    assert.equal(await fs.readFile(`${gameDir}/winhttp.dll`, 'utf8'), 'winhttp-mono-x64');
    assert.equal(
      await fs.readFile(`${gameDir}/BepInEx/Translation/en/Text/_AutoGeneratedTranslations.txt`, 'utf8'),
      'こんにちは=Hello'
    );

    await engine.recoverCrashedSessions([gameDir]);
    const afterRecoverNoop = await engine.readGameAddonState(gameDir);
    assert.equal(afterRecoverNoop.kind, 'v2');
    assert.equal(afterRecoverNoop.state.sessionActive, false);
    assert.equal(afterRecoverNoop.state.addons['xunity-autotranslator'].status, 'applied');
    assert.equal(await fs.readFile(`${gameDir}/winhttp.dll`, 'utf8'), 'winhttp-mono-x64');
    assert.equal(
      await fs.readFile(`${gameDir}/BepInEx/Translation/en/Text/_AutoGeneratedTranslations.txt`, 'utf8'),
      'こんにちは=Hello'
    );

    // 3. Zero-Copy Repeat Launch (Spy with try/finally + inAtomicWrite guard)
    let copyCalls = 0;
    let renameCalls = 0;
    let writeFileCalls = 0;
    let inAtomicWrite = 0;
    const atomicWritePaths: string[] = [];

    const origCopyFile = fs.copyFile.bind(fs);
    const origRename = fs.rename.bind(fs);
    const origWriteFile = fs.writeFile.bind(fs);
    const origWriteFileAtomic = fs.writeFileAtomic.bind(fs);

    fs.copyFile = async (...args) => {
      copyCalls++;
      return origCopyFile(...args);
    };
    fs.rename = async (...args) => {
      renameCalls++;
      return origRename(...args);
    };
    fs.writeFile = async (...args) => {
      if (inAtomicWrite === 0) {
        writeFileCalls++;
      }
      return origWriteFile(...args);
    };
    fs.writeFileAtomic = async (filePath, data) => {
      atomicWritePaths.push(String(filePath));
      inAtomicWrite++;
      try {
        return await origWriteFileAtomic(filePath, data);
      } finally {
        inAtomicWrite--;
      }
    };

    let plan2;
    try {
      plan2 = await engine.prepareLaunch(gameDir, [
        {
          manifest: v2Manifest,
          installDir,
          variantIndex: 0,
          settings: {
            endpoint: 'DeepLTranslate',
            targetLanguage: 'en',
            fromLanguage: 'ja',
          },
          cleanOnExit: effectiveCleanOnExit,
        },
      ]);
    } finally {
      fs.copyFile = origCopyFile;
      fs.rename = origRename;
      fs.writeFile = origWriteFile;
      fs.writeFileAtomic = origWriteFileAtomic;
    }

    assert.deepEqual(plan2.modifiedAddonIds, []);
    assert.equal(copyCalls, 0);
    assert.equal(renameCalls, 0);
    assert.equal(writeFileCalls, 0);
    assert.deepEqual(atomicWritePaths, [`${gameDir}/${SESSION_FILE_NAME}`]);

    const afterRepeat = await engine.readGameAddonState(gameDir);
    assert.equal(afterRepeat.kind, 'v2');
    assert.equal(afterRepeat.state.sessionActive, true);

    // 4. Config-Change Reconciliation
    const plan3 = await engine.prepareLaunch(gameDir, [
      {
        manifest: v2Manifest,
        installDir,
        variantIndex: 0,
        settings: {
          endpoint: 'DeepLTranslate',
          targetLanguage: 'vi',
          fromLanguage: 'ja',
        },
        cleanOnExit: effectiveCleanOnExit,
      },
    ]);

    assert.deepEqual(plan3.modifiedAddonIds, ['xunity-autotranslator']);
    const ini3 = (await fs.readFile(`${gameDir}/BepInEx/config/AutoTranslatorConfig.ini`, 'utf8')) as string;
    assert.ok(ini3.includes('Language=vi'));
    assert.ok(ini3.includes('Endpoint=DeepLTranslate'));
    assert.ok(ini3.includes('FromLanguage=ja'));
    assert.equal(
      await fs.readFile(`${gameDir}/BepInEx/Translation/en/Text/_AutoGeneratedTranslations.txt`, 'utf8'),
      'こんにちは=Hello'
    );

    // 5. ManagedItemsService Listing
    const installedStore = new InstalledAddonStore(`${addonsDir}/installed.json`, fs);
    const installedRecord: InstalledAddonRecord = {
      id: v2Manifest.id,
      version: v2Manifest.version,
      installedAt: '2026-01-01T00:00:00.000Z',
      pinned: false,
      autoUpdate: false,
      installDir,
      manifest: v2Manifest,
    };
    await installedStore.upsert(installedRecord);

    const gamePort: IAddonSessionGamePort = {
      getGameRecord: async () => ({
        folderPath: gameDir,
        addons: [
          {
            addonId: v2Manifest.id,
            enabled: true,
            settings: { endpoint: 'DeepLTranslate', targetLanguage: 'vi', fromLanguage: 'ja' },
          },
        ],
      }),
      listAllGameFolderPaths: async () => [gameDir],
      isGameActive: () => false,
    };

    const service = new ManagedItemsService({
      fs,
      addonDataDir,
      installedStore,
      lifecycleEngine: engine,
      gamePort,
      hasBlockingTaskForGame: () => false,
      targetPlatform: 'win32',
    });

    // 5a. Absent optional paths (ENOENT/ENOTDIR tolerance)
    const snapAbsent = await service.listItemsForGameAddon(gameKey, 'xunity-autotranslator');
    const logsCatAbsent = snapAbsent.categories.find((c) => c.categoryId === 'logs-and-cache');
    assert.ok(logsCatAbsent);
    assert.deepEqual(logsCatAbsent.items, []);

    // 5b. Populated listing
    await fs.writeFile(`${gameDir}/BepInEx/LogOutput.log`, 'BepInEx initialized');
    await fs.mkdir(`${gameDir}/BepInEx/cache`, { recursive: true });
    await fs.writeFile(`${gameDir}/BepInEx/cache/shader.bin`, 'cached-shader-bytes');

    const snapPopulated = await service.listItemsForGameAddon(gameKey, 'xunity-autotranslator');
    const transCat = snapPopulated.categories.find((c) => c.categoryId === 'translations');
    assert.ok(transCat);
    const transItem = transCat.items.find((i) => i.id === 'BepInEx/Translation');
    assert.ok(transItem);
    assert.ok(transItem.fileCount >= 1);
    assert.ok(transItem.sizeBytes > 0);

    const logsCat = snapPopulated.categories.find((c) => c.categoryId === 'logs-and-cache');
    assert.ok(logsCat);
    const logItem = logsCat.items.find((i) => i.id === 'BepInEx/LogOutput.log');
    const cacheItem = logsCat.items.find((i) => i.id === 'BepInEx/cache');
    assert.ok(logItem);
    assert.equal(logItem.fileCount, 1);
    assert.ok(cacheItem);
    assert.ok(cacheItem.fileCount >= 1);

    const shimsCat = snapPopulated.categories.find((c) => c.categoryId === 'deployed-shims');
    assert.ok(shimsCat);
    const shimsItem = shimsCat.items.find((i) => i.id === 'deployed-shims');
    assert.ok(shimsItem);
    assert.equal(shimsItem.isActive, true);
    assert.ok(shimsItem.fileCount > 0);

    // 6. Delete deployed-shims independently
    const delShims = await service.deleteItem(
      gameKey,
      'xunity-autotranslator',
      'deployed-shims',
      'deployed-shims'
    );
    assert.deepEqual(delShims, { deleted: true });
    assert.equal(await fs.readFile(`${gameDir}/winhttp.dll`, 'utf8'), 'vanilla-winhttp');
    assert.equal(
      await fs.readFile(`${gameDir}/BepInEx/config/AutoTranslatorConfig.ini`, 'utf8'),
      'vanilla-ini'
    );
    assert.equal(await fs.exists(`${gameDir}/doorstop_config.ini`), false);
    assert.equal(
      await fs.readFile(`${gameDir}/BepInEx/Translation/en/Text/_AutoGeneratedTranslations.txt`, 'utf8'),
      'こんにちは=Hello'
    );
    assert.equal(await fs.exists(`${gameDir}/BepInEx/LogOutput.log`), true);
    assert.equal(await fs.exists(`${gameDir}/BepInEx/cache/shader.bin`), true);

    // 7. Delete logs-and-cache independently (two deleteItem calls)
    const delLog = await service.deleteItem(
      gameKey,
      'xunity-autotranslator',
      'logs-and-cache',
      'BepInEx/LogOutput.log'
    );
    const delCache = await service.deleteItem(
      gameKey,
      'xunity-autotranslator',
      'logs-and-cache',
      'BepInEx/cache'
    );
    assert.deepEqual(delLog, { deleted: true });
    assert.deepEqual(delCache, { deleted: true });
    assert.equal(await fs.exists(`${gameDir}/BepInEx/LogOutput.log`), false);
    assert.equal(await fs.exists(`${gameDir}/BepInEx/cache`), false);
    assert.equal(
      await fs.readFile(`${gameDir}/BepInEx/Translation/en/Text/_AutoGeneratedTranslations.txt`, 'utf8'),
      'こんにちは=Hello'
    );

    // 8. Delete translations independently
    const delTrans = await service.deleteItem(
      gameKey,
      'xunity-autotranslator',
      'translations',
      'BepInEx/Translation'
    );
    assert.deepEqual(delTrans, { deleted: true });
    assert.equal(await fs.exists(`${gameDir}/BepInEx/Translation`), false);

    const snapAfterDelete = await service.listItemsForGameAddon(gameKey, 'xunity-autotranslator');
    const transCatAfter = snapAfterDelete.categories.find((c) => c.categoryId === 'translations');
    assert.ok(transCatAfter);
    assert.deepEqual(transCatAfter.items, []);
  });
});
