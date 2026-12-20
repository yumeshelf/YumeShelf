import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AddonLifecycleEngine,
  InMemoryAddonFileSystem,
  MAX_SHIM_TEMPLATE_BYTES,
  SESSION_FILE_NAME,
  ShimFileCollisionError,
  isAddonError,
  parseAddonManifest,
  type AddonDesiredInput,
  type AddonLogger,
  type AddonManifest,
  type EnabledAddonInput,
} from '../dist/index.js';

const VALID_SHA = 'c'.repeat(64);

function makeShimManifest(id: string, shimFiles: readonly string[]): AddonManifest {
  return parseAddonManifest({
    manifestVersion: 1,
    id,
    name: id,
    version: '1.0.0',
    author: 'YumeShelf',
    description: 'Shim addon',
    engineCompatibility: ['Unity'],
    category: 'utility',
    strategy: 'shim',
    downloadUrl: `https://example.com/${id}.zip`,
    sha256: VALID_SHA,
    shimFiles,
  });
}

describe('AddonLifecycleEngine', () => {
  it('merges launch-args, enforces case/NFC collision rules by targetPlatform, and mirrors/reverts shims cleanly', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('/game', { recursive: true });
    await fs.mkdir('/addons/a', { recursive: true });
    await fs.mkdir('/addons/b', { recursive: true });
    await fs.writeFile('/game/Foo.dll', 'vanilla-foo');
    await fs.writeFile('/addons/a/Foo.dll', 'shim-a');
    await fs.writeFile('/addons/b/foo.dll', 'shim-b');

    const addonA = makeShimManifest('addon-a', ['Foo.dll']);
    const addonB = makeShimManifest('addon-b', ['foo.dll']);

    // win32 & darwin: Foo.dll vs foo.dll MUST collide with zero gameDir mutation
    for (const platform of ['win32', 'darwin'] as const) {
      const engine = new AddonLifecycleEngine(fs, { targetPlatform: platform });
      await assert.rejects(
        () =>
          engine.prepareLaunch('/game', [
            { manifest: addonA, installDir: '/addons/a' },
            { manifest: addonB, installDir: '/addons/b' },
          ]),
        (err: unknown) =>
          err instanceof ShimFileCollisionError &&
          err.code === 'SHIM_FILE_COLLISION' &&
          err.addonIds[0] === 'addon-a' &&
          err.addonIds[1] === 'addon-b'
      );
      assert.equal(await fs.readFile('/game/Foo.dll', 'utf8'), 'vanilla-foo');
      assert.equal(await fs.exists(`/game/${SESSION_FILE_NAME}`), false);
    }

    // linux: Foo.dll vs foo.dll succeeds without collision, then cleans up cleanly
    const linuxEngine = new AddonLifecycleEngine(fs, { targetPlatform: 'linux' });
    const plan = await linuxEngine.prepareLaunch('/game', [
      { manifest: addonA, installDir: '/addons/a' },
      { manifest: addonB, installDir: '/addons/b' },
    ]);
    assert.equal(plan.deployedFiles.length, 2);
    assert.equal(await fs.readFile('/game/Foo.dll', 'utf8'), 'shim-a');
    assert.equal(await fs.readFile('/game/foo.dll', 'utf8'), 'shim-b');
    const sessionRaw = JSON.parse((await fs.readFile(`/game/${SESSION_FILE_NAME}`, 'utf8')) as string);
    assert.equal(sessionRaw.schemaVersion, 2);
    assert.equal(sessionRaw.sessionActive, true);
    assert.equal(sessionRaw.addons['addon-a'].status, 'applied');
    assert.equal(sessionRaw.addons['addon-b'].status, 'applied');

    await linuxEngine.cleanupSession('/game');
    assert.equal(await fs.readFile('/game/Foo.dll', 'utf8'), 'vanilla-foo');
    assert.equal(await fs.exists('/game/foo.dll'), false);
    assert.equal(await fs.exists(`/game/${SESSION_FILE_NAME}`), false);
  });

  it('detects Unicode NFC vs NFD shim collisions with zero mutation', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('/game', { recursive: true });
    await fs.mkdir('/addons/nfc', { recursive: true });
    await fs.mkdir('/addons/nfd', { recursive: true });
    await fs.writeFile('/addons/nfc/caf\u00e9.dll', 'a');
    await fs.writeFile('/addons/nfd/cafe\u0301.dll', 'b');

    const engine = new AddonLifecycleEngine(fs, { targetPlatform: 'linux' });
    await assert.rejects(
      () =>
        engine.prepareLaunch('/game', [
          { manifest: makeShimManifest('addon-nfc', ['caf\u00e9.dll']), installDir: '/addons/nfc' },
          { manifest: makeShimManifest('addon-nfd', ['cafe\u0301.dll']), installDir: '/addons/nfd' },
        ]),
      (err: unknown) => err instanceof ShimFileCollisionError
    );
    assert.equal(await fs.exists(`/game/${SESSION_FILE_NAME}`), false);
  });

  it('rejects planted ancestor symlink for non-existent nested target with zero mutation', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('/game', { recursive: true });
    await fs.mkdir('/outside', { recursive: true });
    await fs.mkdir('/addons/a/subdir/nested', { recursive: true });
    await fs.writeFile('/addons/a/subdir/nested/shim.dll', 'evil');
    fs.addSymlink('/game/subdir', '/outside');

    const engine = new AddonLifecycleEngine(fs);
    await assert.rejects(
      () =>
        engine.prepareLaunch('/game', [
          { manifest: makeShimManifest('addon-a', ['subdir/nested/shim.dll']), installDir: '/addons/a' },
        ]),
      (err: unknown) => isAddonError(err) && err.code === 'PATH_CONTAINMENT_VIOLATION'
    );
    assert.equal(await fs.exists(`/game/${SESSION_FILE_NAME}`), false);
    assert.equal(await fs.exists('/outside/nested/shim.dll'), false);
  });

  it('preserves untouched colliding vanilla file on early Phase 4 failure without masking root error', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('/game', { recursive: true });
    await fs.mkdir('/addons/a', { recursive: true });
    await fs.writeFile('/game/first.dll', 'vanilla-1');
    await fs.writeFile('/game/second.dll', 'vanilla-2');
    await fs.writeFile('/addons/a/first.dll', 'shim-1');
    await fs.writeFile('/addons/a/second.dll', 'shim-2');

    const rootErr = new Error('copyFile disk full');
    const origCopyFile = fs.copyFile.bind(fs);
    fs.copyFile = async (src, dest) => {
      if (dest.endsWith('first.dll')) {
        throw rootErr;
      }
      return origCopyFile(src, dest);
    };

    const engine = new AddonLifecycleEngine(fs);
    await assert.rejects(
      () =>
        engine.prepareLaunch('/game', [
          { manifest: makeShimManifest('addon-a', ['first.dll', 'second.dll']), installDir: '/addons/a' },
        ]),
      (err: unknown) => err === rootErr
    );

    // first.dll restored from .yumeshelf-bak, second.dll was never backed up and MUST remain intact!
    assert.equal(await fs.readFile('/game/first.dll', 'utf8'), 'vanilla-1');
    assert.equal(await fs.readFile('/game/second.dll', 'utf8'), 'vanilla-2');
    assert.equal(await fs.exists(`/game/${SESSION_FILE_NAME}`), false);
  });

  it('rejects future schemaVersion > 2 and tampered session paths without mutating disk', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('/game', { recursive: true });
    await fs.mkdir('/outside', { recursive: true });
    await fs.writeFile('/outside/keep.txt', 'do-not-touch');
    await fs.writeFile('/game/winhttp.dll.yumeshelf-bak', 'vanilla');
    await fs.writeFile(
      `/game/${SESSION_FILE_NAME}`,
      JSON.stringify({ schemaVersion: 3, sessionActive: true, addons: {} })
    );

    const engine = new AddonLifecycleEngine(fs);
    await assert.rejects(
      () => engine.cleanupSession('/game'),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_VERSION_UNSUPPORTED'
    );
    await assert.rejects(
      () => engine.recoverCrashedSessions(['/game']),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_VERSION_UNSUPPORTED'
    );
    assert.equal(await fs.exists('/game/winhttp.dll.yumeshelf-bak'), true);

    // Tampered session file with ../../outside/keep.txt
    await fs.writeFile(
      `/game/${SESSION_FILE_NAME}`,
      JSON.stringify({
        schemaVersion: 1,
        status: 'active',
        deployedFiles: ['../../outside/keep.txt'],
        backedUpFiles: [],
        createdDirs: [],
      })
    );
    await assert.rejects(
      () => engine.cleanupSession('/game'),
      (err: unknown) => isAddonError(err) && err.code === 'PATH_CONTAINMENT_VIOLATION'
    );
    assert.equal(await fs.readFile('/outside/keep.txt', 'utf8'), 'do-not-touch');
  });

  it('recovers corrupted session via iterative symlink-skipping fallback scan even with throwing logger', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('/game/sub', { recursive: true });
    await fs.mkdir('/outside', { recursive: true });
    await fs.writeFile('/game/sub/a.dll.yumeshelf-bak', 'vanilla-a');
    await fs.writeFile('/outside/ext.dll.yumeshelf-bak', 'external-bak');
    fs.addSymlink('/game/loop', '/game');
    fs.addSymlink('/game/ext-link', '/outside');
    await fs.writeFile(`/game/${SESSION_FILE_NAME}`, '{truncated-json');

    const throwingLogger: AddonLogger = {
      warn() {
        throw new Error('logger boom');
      },
    };

    const engine = new AddonLifecycleEngine(fs, { logger: throwingLogger });
    await engine.recoverCrashedSessions(['/game']);

    assert.equal(await fs.readFile('/game/sub/a.dll', 'utf8'), 'vanilla-a');
    assert.equal(await fs.exists('/game/sub/a.dll.yumeshelf-bak'), false);
    assert.equal(await fs.exists('/outside/ext.dll.yumeshelf-bak'), true);
    assert.equal(await fs.exists('/outside/ext.dll'), false);
    assert.equal(await fs.exists(`/game/${SESSION_FILE_NAME}`), false);
  });

  it('deploys and cleans up shim files on Windows drive-letter paths without containment false positives', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('C:/Games/TestGame', { recursive: true });
    await fs.writeFile('C:/Games/TestGame/version.dll', 'vanilla-dll');
    await fs.mkdir('C:/Users/Alice/addons/shim-a/sub', { recursive: true });
    await fs.writeFile('C:/Users/Alice/addons/shim-a/version.dll', 'shim-dll');
    await fs.writeFile('C:/Users/Alice/addons/shim-a/sub/plugin.dll', 'plugin-dll');

    const engine = new AddonLifecycleEngine(fs, { targetPlatform: 'win32' });
    const plan = await engine.prepareLaunch('C:\\Games\\TestGame', [
      {
        installDir: 'C:\\Users\\Alice\\addons\\shim-a',
        manifest: makeShimManifest('shim-a', ['version.dll', 'sub/plugin.dll']),
      },
    ]);

    assert.deepEqual(plan.deployedFiles, [
      'C:/Games/TestGame/version.dll',
      'C:/Games/TestGame/sub/plugin.dll',
    ]);
    assert.equal(await fs.readFile('C:/Games/TestGame/version.dll', 'utf8'), 'shim-dll');
    assert.equal(await fs.readFile('C:/Games/TestGame/sub/plugin.dll', 'utf8'), 'plugin-dll');

    await engine.cleanupSession('C:\\Games\\TestGame');
    assert.equal(await fs.readFile('C:/Games/TestGame/version.dll', 'utf8'), 'vanilla-dll');
    assert.equal(await fs.exists('C:/Games/TestGame/sub/plugin.dll'), false);
    assert.equal(await fs.exists('C:/Games/TestGame/sub'), false);
    assert.equal(await fs.exists(`C:/Games/TestGame/${SESSION_FILE_NAME}`), false);
  });

  it('resolves shimRoot, renders shimTemplates with fallback defaults, backs up existing config, and preserves runtime files', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('/game/BepInEx/config', { recursive: true });
    await fs.writeFile('/game/BepInEx/config/AutoTranslatorConfig.ini', 'existing-user-config');
    await fs.mkdir('/addons/xunity/variants/mono-x64/templates', { recursive: true });
    await fs.writeFile('/addons/xunity/variants/mono-x64/winhttp.dll', 'winhttp-bin');
    await fs.writeFile(
      '/addons/xunity/variants/mono-x64/templates/AutoTranslatorConfig.ini',
      '[General]\nLanguage={{settings.targetLanguage}}\nFromLanguage={{settings.fromLanguage}}\nEndpoint={{settings.endpoint}}\n'
    );

    const manifest = parseAddonManifest({
      manifestVersion: 1,
      id: 'xunity-autotranslator',
      name: 'XUnity',
      version: '1.0.0',
      author: 'YumeShelf',
      description: 'XUnity shim',
      engineCompatibility: ['Unity'],
      category: 'translation',
      strategy: 'shim',
      downloadUrl: 'https://example.com/xunity.zip',
      sha256: VALID_SHA,
      configSchema: [
        { key: 'targetLanguage', type: 'string', label: 'Target', default: 'en' },
        { key: 'fromLanguage', type: 'string', label: 'Source', default: 'ja' },
        { key: 'endpoint', type: 'string', label: 'Endpoint', default: 'GoogleTranslateV2' },
      ],
      shimRoot: 'variants/mono-x64',
      shimFiles: ['winhttp.dll'],
      shimTemplates: [
        {
          source: 'templates/AutoTranslatorConfig.ini',
          target: 'BepInEx/config/AutoTranslatorConfig.ini',
        },
      ],
    });

    const engine = new AddonLifecycleEngine(fs, { targetPlatform: 'win32' });
    const plan = await engine.prepareLaunch('/game', [
      {
        manifest,
        installDir: '/addons/xunity',
        settings: {
          targetLanguage: 'fr',
          fromLanguage: undefined as unknown as string,
        },
      },
    ]);

    assert.equal(await fs.readFile('/game/winhttp.dll', 'utf8'), 'winhttp-bin');
    assert.equal(
      await fs.readFile('/game/BepInEx/config/AutoTranslatorConfig.ini', 'utf8'),
      '[General]\nLanguage=fr\nFromLanguage=ja\nEndpoint=GoogleTranslateV2\n'
    );
    assert.equal(
      await fs.readFile('/game/BepInEx/config/AutoTranslatorConfig.ini.yumeshelf-bak', 'utf8'),
      'existing-user-config'
    );
    assert.ok(plan.deployedFiles.includes('/game/BepInEx/config/AutoTranslatorConfig.ini'));
    assert.ok(plan.backedUpFiles.includes('/game/BepInEx/config/AutoTranslatorConfig.ini'));

    // Simulate runtime-created translation cache files inside BepInEx/Translation/
    await fs.mkdir('/game/BepInEx/Translation/fr/Text', { recursive: true });
    await fs.writeFile('/game/BepInEx/Translation/fr/Text/_AutoGeneratedTranslations.txt', 'hello=bonjour');

    await engine.cleanupSession('/game');

    assert.equal(await fs.exists('/game/winhttp.dll'), false);
    assert.equal(await fs.readFile('/game/BepInEx/config/AutoTranslatorConfig.ini', 'utf8'), 'existing-user-config');
    assert.equal(await fs.exists('/game/BepInEx/config/AutoTranslatorConfig.ini.yumeshelf-bak'), false);
    assert.equal(
      await fs.readFile('/game/BepInEx/Translation/fr/Text/_AutoGeneratedTranslations.txt', 'utf8'),
      'hello=bonjour'
    );
  });

  it('deploys composite add-on declaring shimTemplates without shimFiles', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('/game', { recursive: true });
    await fs.mkdir('/addons/comp/root', { recursive: true });
    await fs.writeFile('/addons/comp/root/settings.tpl', 'mode={{settings.mode}}');

    const manifest = parseAddonManifest({
      manifestVersion: 1,
      id: 'comp-tpl',
      name: 'Comp Tpl',
      version: '1.0.0',
      author: 'YumeShelf',
      description: 'Composite template only',
      engineCompatibility: ['Unity'],
      category: 'utility',
      strategy: 'composite',
      downloadUrl: 'https://example.com/comp.zip',
      sha256: VALID_SHA,
      configSchema: [{ key: 'mode', type: 'string', label: 'Mode', default: 'fast' }],
      shimRoot: 'root',
      shimTemplates: [{ source: 'settings.tpl', target: 'settings.ini' }],
    });

    const engine = new AddonLifecycleEngine(fs);
    await engine.prepareLaunch('/game', [{ manifest, installDir: '/addons/comp' }]);
    assert.equal(await fs.readFile('/game/settings.ini', 'utf8'), 'mode=fast');

    await engine.cleanupSession('/game');
    assert.equal(await fs.exists('/game/settings.ini'), false);
  });

  it('rejects oversized templates, symlink shimRoot, prototype/forbidden/unresolved keys, and CRLF/NUL injection with zero mutations', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('/game', { recursive: true });
    await fs.mkdir('/outside', { recursive: true });
    await fs.writeFile('/outside/secret.txt', 'secret');
    await fs.mkdir('/addons/tpl/root', { recursive: true });

    const baseManifest = (shimRoot = 'root', tplSource = 'config.tpl') =>
      parseAddonManifest({
        manifestVersion: 1,
        id: 'tpl-sec',
        name: 'Tpl Sec',
        version: '1.0.0',
        author: 'YumeShelf',
        description: 'Template security test',
        engineCompatibility: ['Unity'],
        category: 'utility',
        strategy: 'shim',
        downloadUrl: 'https://example.com/tpl.zip',
        sha256: VALID_SHA,
        configSchema: [{ key: 'lang', type: 'string', label: 'Lang', default: 'en' }],
        shimRoot,
        shimFiles: ['dummy.dll'],
        shimTemplates: [{ source: tplSource, target: 'out.ini' }],
      });

    await fs.writeFile('/addons/tpl/root/dummy.dll', 'dll');
    const engine = new AddonLifecycleEngine(fs);

    // 1. Exceeds MAX_SHIM_TEMPLATE_BYTES -> ARCHIVE_LIMIT_EXCEEDED before readFile
    await fs.writeFile('/addons/tpl/root/big.tpl', 'x'.repeat(MAX_SHIM_TEMPLATE_BYTES + 1));
    await assert.rejects(
      () => engine.prepareLaunch('/game', [{ manifest: baseManifest('root', 'big.tpl'), installDir: '/addons/tpl' }]),
      (err: unknown) => isAddonError(err) && err.code === 'ARCHIVE_LIMIT_EXCEEDED'
    );
    assert.equal(await fs.exists(`/game/${SESSION_FILE_NAME}`), false);
    assert.equal(await fs.exists('/game/dummy.dll'), false);

    // 2. Symlink shimRoot -> PATH_CONTAINMENT_VIOLATION
    fs.addSymlink('/addons/tpl/symroot', '/outside');
    await assert.rejects(
      () => engine.prepareLaunch('/game', [{ manifest: baseManifest('symroot', 'secret.txt'), installDir: '/addons/tpl' }]),
      (err: unknown) => isAddonError(err) && err.code === 'PATH_CONTAINMENT_VIOLATION'
    );

    // 3. Object.prototype keys -> ADDON_CONFIG_INVALID
    for (const protoKey of ['toString', 'valueOf', 'hasOwnProperty']) {
      await fs.writeFile('/addons/tpl/root/config.tpl', `val={{settings.${protoKey}}}`);
      await assert.rejects(
        () => engine.prepareLaunch('/game', [{ manifest: baseManifest(), installDir: '/addons/tpl' }]),
        (err: unknown) => isAddonError(err) && err.code === 'ADDON_CONFIG_INVALID',
        `Expected Object.prototype key "${protoKey}" to be rejected`
      );
      assert.equal(await fs.exists('/game/out.ini'), false);
    }

    // 4. Forbidden keys & unresolved placeholders -> ADDON_CONFIG_INVALID
    for (const badKey of ['__proto__', 'constructor', 'prototype', 'credential.apiKey', 'secret.token', 'unknownKey']) {
      await fs.writeFile('/addons/tpl/root/config.tpl', `val={{settings.${badKey}}}`);
      await assert.rejects(
        () => engine.prepareLaunch('/game', [{ manifest: baseManifest(), installDir: '/addons/tpl' }]),
        (err: unknown) => isAddonError(err) && err.code === 'ADDON_CONFIG_INVALID',
        `Expected forbidden/unresolved key "${badKey}" to be rejected`
      );
      assert.equal(await fs.exists('/game/out.ini'), false);
    }

    // 5. CR / LF / NUL injection in setting value -> ADDON_CONFIG_INVALID
    await fs.writeFile('/addons/tpl/root/config.tpl', 'Language={{settings.lang}}');
    for (const badVal of ['en\n[Injected]', 'en\r[Injected]', 'en\0']) {
      await assert.rejects(
        () =>
          engine.prepareLaunch('/game', [
            { manifest: baseManifest(), installDir: '/addons/tpl', settings: { lang: badVal } },
          ]),
        (err: unknown) => isAddonError(err) && err.code === 'ADDON_CONFIG_INVALID'
      );
      assert.equal(await fs.exists('/game/out.ini'), false);
    }
    assert.equal(await fs.exists(`/game/${SESSION_FILE_NAME}`), false);
  });

  it('detects cross-addon collision on shimTemplates target', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('/game', { recursive: true });
    await fs.mkdir('/addons/a', { recursive: true });
    await fs.mkdir('/addons/b', { recursive: true });
    await fs.writeFile('/addons/a/shared.dll', 'a');
    await fs.writeFile('/addons/b/dummy.dll', 'b');
    await fs.writeFile('/addons/b/tpl.txt', 'hello');

    const mA = makeShimManifest('addon-a', ['shared.dll']);
    const mB = parseAddonManifest({
      manifestVersion: 1,
      id: 'addon-b',
      name: 'addon-b',
      version: '1.0.0',
      author: 'YumeShelf',
      description: 'B',
      engineCompatibility: ['Unity'],
      category: 'utility',
      strategy: 'shim',
      downloadUrl: 'https://example.com/b.zip',
      sha256: VALID_SHA,
      shimFiles: ['dummy.dll'],
      shimTemplates: [{ source: 'tpl.txt', target: 'SHARED.DLL' }],
    });

    const engine = new AddonLifecycleEngine(fs, { targetPlatform: 'win32' });
    await assert.rejects(
      () =>
        engine.prepareLaunch('/game', [
          { manifest: mA, installDir: '/addons/a' },
          { manifest: mB, installDir: '/addons/b' },
        ]),
      (err: unknown) => err instanceof ShimFileCollisionError && err.code === 'SHIM_FILE_COLLISION'
    );
  });

  it('emits CompanionLaunchSpec with externalExecutableSpec for manifest-only companion and omits it when absent', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('/game', { recursive: true });
    await fs.mkdir('/addons/ext-comp', { recursive: true });
    await fs.mkdir('/addons/std-comp', { recursive: true });

    const extCompanion = parseAddonManifest({
      manifestVersion: 1,
      id: 'ext-comp',
      name: 'External Companion',
      version: '1.0.0',
      author: 'YumeShelf',
      description: 'External executable companion',
      engineCompatibility: '*',
      category: 'translation',
      strategy: 'companion',
      externalExecutable: {
        label: 'LunaTranslator',
        allowedFileNames: ['LunaTranslator.exe'],
        required: true,
      },
    });

    const stdCompanion = parseAddonManifest({
      manifestVersion: 1,
      id: 'std-comp',
      name: 'Standard Companion',
      version: '1.0.0',
      author: 'YumeShelf',
      description: 'Bundled companion',
      engineCompatibility: '*',
      category: 'utility',
      strategy: 'companion',
      variants: [
        {
          downloadUrl: 'https://example.com/std.zip',
          sha256: VALID_SHA,
          entryPoint: 'bin/helper.exe',
          companionArgs: ['--flag'],
        },
      ],
    });

    const engine = new AddonLifecycleEngine(fs);
    const plan = await engine.prepareLaunch('/game', [
      { manifest: extCompanion, installDir: '/addons/ext-comp' },
      { manifest: stdCompanion, installDir: '/addons/std-comp' },
    ]);

    assert.equal(plan.companions.length, 2);
    assert.equal(plan.companions[0].addonId, 'ext-comp');
    assert.equal(plan.companions[0].entryPoint, undefined);
    assert.deepEqual(plan.companions[0].externalExecutableSpec, extCompanion.externalExecutable);

    assert.equal(plan.companions[1].addonId, 'std-comp');
    assert.equal(plan.companions[1].entryPoint, 'bin/helper.exe');
    assert.equal('externalExecutableSpec' in plan.companions[1], false);
  });
});

describe('Epic 37 persistent desired-state AddonLifecycleEngine & game-state-store', () => {
  it('verifies AddonDesiredInput equals deprecated EnabledAddonInput alias at compile time', () => {
    const check = (a: AddonDesiredInput): EnabledAddonInput => a;
    const rev = (b: EnabledAddonInput): AddonDesiredInput => b;
    void [check, rev];
  });

  it('persists cleanOnExit: false deployments, performs 0ms no-op repeat launch, and reverts when disabled', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('/game', { recursive: true });
    await fs.mkdir('/addons/shim-p', { recursive: true });
    await fs.writeFile('/game/winhttp.dll', 'vanilla');
    await fs.writeFile('/addons/shim-p/winhttp.dll', 'modded');

    const manifest = makeShimManifest('shim-p', ['winhttp.dll']);
    const engine = new AddonLifecycleEngine(fs);

    // Launch 1 applies shim-p
    const plan1 = await engine.prepareLaunch('/game', [
      { manifest, installDir: '/addons/shim-p', cleanOnExit: false },
    ]);
    assert.deepEqual(plan1.modifiedAddonIds, ['shim-p']);
    assert.equal(await fs.readFile('/game/winhttp.dll', 'utf8'), 'modded');

    // Exit with cleanOnExit: false retains files & sets sessionActive: false
    await engine.reconcileOnExit('/game');
    assert.equal(await fs.readFile('/game/winhttp.dll', 'utf8'), 'modded');
    const afterExit = await engine.readGameAddonState('/game');
    assert.equal(afterExit.kind, 'v2');
    if (afterExit.kind === 'v2') {
      assert.equal(afterExit.state.sessionActive, false);
      assert.equal(afterExit.state.addons['shim-p'].status, 'applied');
    }

    // Startup crash recovery is a strict no-op when cleanly persisted
    await engine.recoverCrashedSessions(['/game']);
    assert.equal(await fs.readFile('/game/winhttp.dll', 'utf8'), 'modded');

    // Launch 2 with identical stateHash performs ZERO copyFile/rename calls
    let copyCalls = 0;
    let renameCalls = 0;
    const origCopy = fs.copyFile.bind(fs);
    const origRename = fs.rename.bind(fs);
    fs.copyFile = async (s, d) => {
      copyCalls++;
      return origCopy(s, d);
    };
    fs.rename = async (a, b) => {
      renameCalls++;
      return origRename(a, b);
    };

    const plan2 = await engine.prepareLaunch('/game', [
      { manifest, installDir: '/addons/shim-p', cleanOnExit: false },
    ]);
    assert.deepEqual(plan2.modifiedAddonIds, []);
    assert.equal(copyCalls, 0);
    assert.equal(renameCalls, 0);

    // Restore original methods and disable via empty enabledAddons[]
    fs.copyFile = origCopy;
    fs.rename = origRename;
    await engine.prepareLaunch('/game', []);
    assert.equal(await fs.readFile('/game/winhttp.dll', 'utf8'), 'vanilla');
    assert.equal(await fs.exists(`/game/${SESSION_FILE_NAME}`), false);
  });

  it('switches activeSwap en -> vi and isolates revertAddonDeployment per add-on', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('/game/www/data', { recursive: true });
    await fs.writeFile('/game/www/data/map.json', 'vanilla-map');
    await fs.mkdir('/game/www/data.item-en', { recursive: true });
    await fs.writeFile('/game/www/data.item-en/map.json', 'en-map');
    await fs.mkdir('/game/www/data.item-vi', { recursive: true });
    await fs.writeFile('/game/www/data.item-vi/map.json', 'vi-map');
    await fs.mkdir('/addons/shim-x', { recursive: true });
    await fs.writeFile('/addons/shim-x/helper.dll', 'helper-bin');

    const swapManifest = parseAddonManifest({
      manifestVersion: 1,
      id: 'pre-translator',
      name: 'Pre-Translator',
      version: '1.0.0',
      author: 'YumeShelf',
      description: 'Swap addon',
      engineCompatibility: ['RPGM'],
      category: 'translation',
      configSchema: [{ key: 'activeLang', type: 'select', label: 'Lang' }],
      itemsSchema: [
        { id: 'packs', label: 'Packs', kind: 'directory-pattern', root: 'gameDir', patterns: ['www/data.item-*'], selectableAs: 'activeLang' },
      ],
      directorySwap: { itemCategoryId: 'packs', selectionSettingKey: 'activeLang', targetCandidates: ['www/data'] },
      actions: [{ id: 'run', label: 'Run', argsTemplate: [] }],
    });
    const shimManifest = makeShimManifest('shim-x', ['helper.dll']);

    const engine = new AddonLifecycleEngine(fs);
    await engine.prepareLaunch('/game', [
      {
        manifest: swapManifest,
        installDir: '/addons/pre-translator',
        cleanOnExit: false,
        swapSelection: {
          itemId: 'en',
          itemCategoryId: 'packs',
          itemRelPath: 'www/data.item-en',
          targetRelPath: 'www/data',
          backupSuffix: '.yumeshelf-orig',
        },
      },
      { manifest: shimManifest, installDir: '/addons/shim-x', cleanOnExit: false },
    ]);
    assert.equal(await fs.readFile('/game/www/data/map.json', 'utf8'), 'en-map');
    assert.equal(await fs.readFile('/game/helper.dll', 'utf8'), 'helper-bin');

    // Switch activeSwap from en -> vi
    await engine.prepareLaunch('/game', [
      {
        manifest: swapManifest,
        installDir: '/addons/pre-translator',
        cleanOnExit: false,
        swapSelection: {
          itemId: 'vi',
          itemCategoryId: 'packs',
          itemRelPath: 'www/data.item-vi',
          targetRelPath: 'www/data',
          backupSuffix: '.yumeshelf-orig',
        },
      },
      { manifest: shimManifest, installDir: '/addons/shim-x', cleanOnExit: false },
    ]);
    assert.equal(await fs.readFile('/game/www/data/map.json', 'utf8'), 'vi-map');
    assert.equal(await fs.readFile('/game/www/data.item-en/map.json', 'utf8'), 'en-map');

    // Revert only pre-translator; shim-x stays intact
    await engine.revertAddonDeployment('/game', 'pre-translator');
    assert.equal(await fs.readFile('/game/www/data/map.json', 'utf8'), 'vanilla-map');
    assert.equal(await fs.readFile('/game/www/data.item-vi/map.json', 'utf8'), 'vi-map');
    assert.equal(await fs.readFile('/game/helper.dll', 'utf8'), 'helper-bin');
  });

  it('isolates Phase 4 selective rollback so untouched applied cleanOnExit:false add-ons are preserved', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('/game', { recursive: true });
    await fs.mkdir('/addons/addon-a', { recursive: true });
    await fs.mkdir('/addons/addon-b', { recursive: true });
    await fs.writeFile('/addons/addon-a/a.dll', 'bin-a');
    await fs.writeFile('/addons/addon-b/b.dll', 'bin-b');
    await fs.writeFile('/game/b.dll', 'vanilla-b');

    const engine = new AddonLifecycleEngine(fs);
    const addonA = makeShimManifest('addon-a', ['a.dll']);
    const addonB = makeShimManifest('addon-b', ['b.dll']);

    await engine.prepareLaunch('/game', [{ manifest: addonA, installDir: '/addons/addon-a', cleanOnExit: false }]);
    const beforeState = await engine.readGameAddonState('/game');
    assert.equal(beforeState.kind, 'v2');

    const origCopy = fs.copyFile.bind(fs);
    fs.copyFile = async (src, dst) => {
      if (dst.endsWith('/b.dll')) {
        throw new Error('simulated-copy-failure');
      }
      return origCopy(src, dst);
    };

    await assert.rejects(
      () =>
        engine.prepareLaunch('/game', [
          { manifest: addonA, installDir: '/addons/addon-a', cleanOnExit: false },
          { manifest: addonB, installDir: '/addons/addon-b', cleanOnExit: false },
        ]),
      /simulated-copy-failure/
    );

    // addon-b rolled back cleanly & vanilla-b restored; addon-a untouched
    assert.equal(await fs.readFile('/game/b.dll', 'utf8'), 'vanilla-b');
    assert.equal(await fs.readFile('/game/a.dll', 'utf8'), 'bin-a');
    const afterState = await engine.readGameAddonState('/game');
    assert.equal(afterState.kind, 'v2');
    if (afterState.kind === 'v2' && beforeState.kind === 'v2') {
      assert.deepEqual(afterState.state.addons['addon-a'], beforeState.state.addons['addon-a']);
      assert.equal(afterState.state.addons['addon-b'], undefined);
    }
  });

  it('handles UTF-8 BOM v2 journals, symlink session rejection, quarantine logging, and bounded fallback scan', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('/game/d1/d2', { recursive: true });
    await fs.mkdir('/game/data.yumeshelf-orig', { recursive: true });
    const bomJournal = '\uFEFF' + JSON.stringify({
      schemaVersion: 2,
      sessionActive: false,
      addons: {},
    });
    await fs.writeFile(`/game/${SESSION_FILE_NAME}`, bomJournal);

    const logs: Array<{ msg: string; meta?: Readonly<Record<string, unknown>> }> = [];
    const logger: AddonLogger = { warn: (msg, meta) => logs.push({ msg, meta }) };
    const engine = new AddonLifecycleEngine(fs, {
      logger,
      nowFn: () => 1700000000000,
      maxScanDepth: 2,
      maxScanEntries: 3,
    });

    const parsedBom = await engine.readGameAddonState('/game');
    assert.equal(parsedBom.kind, 'v2');
    assert.equal(logs.length, 0);

    // Corrupt journal triggers fallback scan (bounded -> single truncation summary) then quarantine
    await fs.writeFile(`/game/${SESSION_FILE_NAME}`, '{not-json');
    await engine.cleanupSession('/game');
    assert.equal(await fs.exists(`/game/${SESSION_FILE_NAME}`), false);
    assert.equal(await fs.exists(`/game/${SESSION_FILE_NAME}.corrupt.1700000000000`), true);
    assert.equal(logs.some((l) => l.meta?.operation === 'lifecycle.quarantineJournal' && l.meta?.quarantineFileName === `${SESSION_FILE_NAME}.corrupt.1700000000000`), true);
    assert.equal(logs.filter((l) => l.meta?.operation === 'lifecycle.fallbackScanTruncated').length, 1);

    // Symlink .yumeshelf-session.json throws PATH_CONTAINMENT_VIOLATION without quarantining
    const fsSym = new InMemoryAddonFileSystem();
    await fsSym.mkdir('/game', { recursive: true });
    fsSym.addSymlink(`/game/${SESSION_FILE_NAME}`, '/outside/file.json');
    const symEngine = new AddonLifecycleEngine(fsSym);
    await assert.rejects(
      () => symEngine.readGameAddonState('/game'),
      (err: unknown) => isAddonError(err) && err.code === 'PATH_CONTAINMENT_VIOLATION'
    );
  });

  it('rejects strict v2 ingress violations (mismatched addonId, non-boolean flags, overlapping activeSwap paths, non-string arrays)', async () => {
    const engine = new AddonLifecycleEngine(new InMemoryAddonFileSystem());
    const badPayloads = [
      { schemaVersion: 2, sessionActive: 'yes', addons: {} },
      { schemaVersion: 2, sessionActive: false, addons: { a: { addonId: 'b', stateHash: 'h', status: 'applied', cleanOnExit: false, deployedFiles: [], backedUpFiles: [], createdDirs: [] } } },
      { schemaVersion: 2, sessionActive: false, addons: { a: { addonId: 'a', stateHash: 'h', status: 'weird', cleanOnExit: false, deployedFiles: [], backedUpFiles: [], createdDirs: [] } } },
      { schemaVersion: 2, sessionActive: false, addons: { a: { addonId: 'a', stateHash: 'h', status: 'applied', cleanOnExit: 'no', deployedFiles: [], backedUpFiles: [], createdDirs: [] } } },
      { schemaVersion: 2, sessionActive: false, addons: { a: { addonId: 'a', stateHash: 'h', status: 'applied', cleanOnExit: false, deployedFiles: [123], backedUpFiles: [], createdDirs: [] } } },
      {
        schemaVersion: 2,
        sessionActive: false,
        addons: {
          a: {
            addonId: 'a',
            stateHash: 'h',
            status: 'applied',
            cleanOnExit: false,
            deployedFiles: [],
            backedUpFiles: [],
            createdDirs: [],
            activeSwap: {
              targetRelPath: 'data',
              origBackupRelPath: 'data/sub',
              activeItemRelPath: 'data.item-en',
              activeItemId: 'en',
              itemCategoryId: 'tr',
            },
          },
        },
      },
    ];

    for (const payload of badPayloads) {
      const fs = new InMemoryAddonFileSystem();
      await fs.mkdir('/game', { recursive: true });
      await fs.writeFile(`/game/${SESSION_FILE_NAME}`, JSON.stringify(payload));
      const e = new AddonLifecycleEngine(fs);
      const res = await e.readGameAddonState('/game');
      assert.equal(res.kind, 'corrupt', `Expected payload ${JSON.stringify(payload)} to be rejected as corrupt`);
    }
    void engine;
  });

  it('dispatches companions via isCompanionVariantEligible and detects bidirectional prefix collisions', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('/game/data', { recursive: true });
    await fs.mkdir('/game/data.item-en', { recursive: true });
    await fs.mkdir('/addons/cli', { recursive: true });
    await fs.mkdir('/addons/shim/data', { recursive: true });
    await fs.writeFile('/addons/shim/data/foo.json', '{}');

    // Actions-only CLI without companionArgs -> companions.length === 0
    const actionOnly = parseAddonManifest({
      manifestVersion: 1,
      id: 'action-cli',
      name: 'Action CLI',
      version: '1.0.0',
      author: 'YumeShelf',
      description: 'Actions only',
      engineCompatibility: '*',
      category: 'utility',
      entryPoint: 'dist/cli.mjs',
      runtime: 'node',
      actions: [{ id: 'run', label: 'Run', argsTemplate: [] }],
    }, { source: 'local' });
    const engine = new AddonLifecycleEngine(fs);
    const plan1 = await engine.prepareLaunch('/game', [
      { manifest: actionOnly, installDir: '/addons/cli' },
    ]);
    assert.equal(plan1.companions.length, 0);

    // Hybrid actions + companionArgs -> companions.length === 1
    const hybrid = parseAddonManifest({
      manifestVersion: 1,
      id: 'hybrid-cli',
      name: 'Hybrid CLI',
      version: '1.0.0',
      author: 'YumeShelf',
      description: 'Hybrid',
      engineCompatibility: '*',
      category: 'utility',
      entryPoint: 'dist/cli.mjs',
      runtime: 'node',
      companionArgs: ['--watch'],
      actions: [{ id: 'run', label: 'Run', argsTemplate: [] }],
    }, { source: 'local' });
    const plan2 = await engine.prepareLaunch('/game', [
      { manifest: hybrid, installDir: '/addons/cli' },
    ]);
    assert.equal(plan2.companions.length, 1);

    // Empty launchEnv: {} without launchArgs -> no env mutation; launchArgs + empty launchEnv -> args kept
    const emptyEnv = parseAddonManifest({
      manifestVersion: 1,
      id: 'empty-env',
      name: 'Empty Env',
      version: '1.0.0',
      author: 'YumeShelf',
      description: 'Empty env',
      engineCompatibility: '*',
      category: 'utility',
      launchArgs: ['--flag'],
      launchEnv: {},
    });
    const plan3 = await engine.prepareLaunch('/game', [
      { manifest: emptyEnv, installDir: '/addons/cli' },
    ]);
    assert.deepEqual(plan3.launchArgs, ['--flag']);
    assert.deepEqual(plan3.launchEnv, {});

    // Bidirectional prefix-overlap collision: directorySwap 'data' vs shim 'data/foo.json'
    const swapAddon = parseAddonManifest({
      manifestVersion: 1,
      id: 'swap-a',
      name: 'Swap A',
      version: '1.0.0',
      author: 'YumeShelf',
      description: 'Swap',
      engineCompatibility: '*',
      category: 'translation',
      configSchema: [{ key: 'lang', type: 'select', label: 'Lang' }],
      itemsSchema: [{ id: 'tr', label: 'TR', kind: 'directory-pattern', root: 'gameDir', patterns: ['data.item-*'], selectableAs: 'lang' }],
      directorySwap: { itemCategoryId: 'tr', selectionSettingKey: 'lang', targetCandidates: ['data'] },
      actions: [{ id: 'go', label: 'Go', argsTemplate: [] }],
    });
    const shimB = makeShimManifest('shim-b', ['data/foo.json']);
    await assert.rejects(
      () =>
        engine.prepareLaunch('/game', [
          {
            manifest: swapAddon,
            installDir: '/addons/cli',
            swapSelection: {
              itemId: 'en',
              itemCategoryId: 'tr',
              itemRelPath: 'data.item-en',
              targetRelPath: 'data',
              backupSuffix: '.yumeshelf-orig',
            },
          },
          { manifest: shimB, installDir: '/addons/shim' },
        ]),
      (err: unknown) => err instanceof ShimFileCollisionError
    );
  });

  it('auto-unlinks only legacy translator junctions/symlinks matching configured prefixes and still rejects other symlinks', async () => {
    const legacyRoot = 'C:/Users/Alice/AppData/Roaming/YumeShelf/translators';
    const gameDir = 'D:/Games/LegacyUnity';
    const addonDir = 'C:/Users/Alice/AppData/Roaming/YumeShelf/addons/xunity';

    const makeFs = (linkTarget: string | Error) => {
      const removedLinks: string[] = [];
      let rmCalled = false;
      const base = new InMemoryAddonFileSystem();
      const customFs: typeof base & { readlink: (p: string) => Promise<string> } = Object.assign(
        Object.create(base),
        {
          lstat: async (p: string) => {
            const norm = p.replace(/\\/g, '/');
            if (norm.toLowerCase() === `${gameDir}/bepinex`.toLowerCase()) {
              return {
                size: 0,
                isDirectory: () => false,
                isFile: () => false,
                isSymbolicLink: () => !removedLinks.some((r) => r.toLowerCase() === norm.toLowerCase()),
              };
            }
            return base.lstat(p);
          },
          readlink: async () => {
            if (linkTarget instanceof Error) throw linkTarget;
            return linkTarget;
          },
          unlink: async (p: string) => {
            const norm = p.replace(/\\/g, '/');
            if (norm.toLowerCase() === `${gameDir}/bepinex`.toLowerCase()) {
              const err = new Error('EPERM: operation not permitted, unlink') as NodeJS.ErrnoException;
              err.code = 'EPERM';
              throw err;
            }
            return base.unlink(p);
          },
          rmdir: async (p: string) => {
            const norm = p.replace(/\\/g, '/');
            if (norm.toLowerCase() === `${gameDir}/bepinex`.toLowerCase()) {
              removedLinks.push(norm);
              return;
            }
            return base.rmdir(p);
          },
          rm: async (p: string, opts?: { recursive?: boolean; force?: boolean }) => {
            rmCalled = true;
            return base.rm(p, opts);
          },
        }
      );
      return { fs: customFs, base, removedLinks, wasRmCalled: () => rmCalled };
    };

    const manifest = makeShimManifest('xunity', ['BepInEx/plugins/test.dll']);

    // 1. Matching legacy Windows junction (with \\?\ prefix and different casing) -> unlinked via rmdir (no rm)
    const legacyCase = makeFs('\\\\?\\c:\\users\\alice\\appdata\\roaming\\yumeshelf\\translators\\xunity-mono-x64\\BepInEx');
    await legacyCase.base.mkdir(gameDir, { recursive: true });
    await legacyCase.base.mkdir(`${addonDir}/BepInEx/plugins`, { recursive: true });
    await legacyCase.base.writeFile(`${addonDir}/BepInEx/plugins/test.dll`, 'dll');

    const legacyEngine = new AddonLifecycleEngine(legacyCase.fs, {
      targetPlatform: 'win32',
      legacySymlinkTargetPrefixes: [legacyRoot],
    });
    const plan = await legacyEngine.prepareLaunch(gameDir, [{ manifest, installDir: addonDir }]);
    assert.equal(legacyCase.removedLinks.length, 1);
    assert.equal(legacyCase.wasRmCalled(), false);
    assert.equal(plan.deployedFiles.length, 1);

    // 2. Symlink pointing outside legacy prefix -> still throws PATH_CONTAINMENT_VIOLATION and is not removed
    const foreignCase = makeFs('C:\\Windows\\System32\\BepInEx');
    await foreignCase.base.mkdir(gameDir, { recursive: true });
    await foreignCase.base.mkdir(`${addonDir}/BepInEx/plugins`, { recursive: true });
    await foreignCase.base.writeFile(`${addonDir}/BepInEx/plugins/test.dll`, 'dll');

    const foreignEngine = new AddonLifecycleEngine(foreignCase.fs, {
      targetPlatform: 'win32',
      legacySymlinkTargetPrefixes: [legacyRoot],
    });
    await assert.rejects(
      () => foreignEngine.prepareLaunch(gameDir, [{ manifest, installDir: addonDir }]),
      (err: unknown) => isAddonError(err) && err.code === 'PATH_CONTAINMENT_VIOLATION'
    );
    assert.equal(foreignCase.removedLinks.length, 0);

    // 3. readlink failure -> fails closed with PATH_CONTAINMENT_VIOLATION and is not removed
    const unreadableCase = makeFs(new Error('EACCES: readlink failed'));
    await unreadableCase.base.mkdir(gameDir, { recursive: true });
    await unreadableCase.base.mkdir(`${addonDir}/BepInEx/plugins`, { recursive: true });
    await unreadableCase.base.writeFile(`${addonDir}/BepInEx/plugins/test.dll`, 'dll');

    const unreadableEngine = new AddonLifecycleEngine(unreadableCase.fs, {
      targetPlatform: 'win32',
      legacySymlinkTargetPrefixes: [legacyRoot],
    });
    await assert.rejects(
      () => unreadableEngine.prepareLaunch(gameDir, [{ manifest, installDir: addonDir }]),
      (err: unknown) => isAddonError(err) && err.code === 'PATH_CONTAINMENT_VIOLATION'
    );
    assert.equal(unreadableCase.removedLinks.length, 0);
  });
});
