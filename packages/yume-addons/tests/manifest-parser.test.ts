import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as util from 'node:util';
import {
  AddonError,
  InMemoryAddonFileSystem,
  ShimFileCollisionError,
  compareSemver,
  computeGameDirHash,
  isAddonError,
  isBlockedCredentialEnvVar,
  isCompanionVariantEligible,
  isReservedHostArtifact,
  isValidSemver,
  parseAddonManifest,
  resolveAddonCapabilities,
  resolveEffectiveCleanOnExit,
  resolvePinnedMenuEntries,
  validateExternalExecutablePath,
  type AddonCleanOnExitGlobalMode,
  type AddonManifest,
  type AddonTaskRuntime,
  type AddonVariantAsset,
  type CapabilityAddonManifest,
  type CompanionVariantAsset,
  type CompositeVariantAsset,
  type DeployedShimsItemCategorySpec,
  type DirectoryPatternItemCategorySpec,
  type GameAddonCleanOnExitOverride,
  type PathItemCategorySpec,
  type ShimVariantAsset,
  type TaskAddonManifest,
  type TaskVariantAsset,
} from '../dist/index.js';

const VALID_SHA = 'a'.repeat(64);

function makeBaseManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    manifestVersion: 1,
    id: 'xunity-autotranslator',
    name: 'XUnity AutoTranslator',
    version: '1.2.3',
    author: 'YumeShelf',
    description: 'Automatic translation shim for Unity games',
    engineCompatibility: ['Unity'],
    category: 'translation',
    strategy: 'shim',
    downloadUrl: 'https://github.com/yumeshelf/addon-registry/releases/download/v1.2.3/addon.zip',
    sha256: VALID_SHA,
    shimFiles: ['BepInEx/plugins/AutoTranslator.dll'],
    ...overrides,
  };
}

describe('AddonError and ShimFileCollisionError redaction & serialization', () => {
  it('redacts mixed-case sensitive details keys, URL userinfo, cycles, and deep objects in toJSON and util.inspect', () => {
    const cyclic: Record<string, unknown> = {
      Authorization: 'Bearer super-secret-token',
      nested: {
        api_key: 'k-123',
        url: 'https://user:pass@example.com/addon.zip',
      },
    };
    cyclic.self = cyclic;

    const err = new AddonError(
      'REGISTRY_FETCH_FAILED',
      'Failed to fetch https://alice:hunter2@example.com/registry.json',
      cyclic
    );

    assert.equal(isAddonError(err), true);
    const json = err.toJSON();
    assert.equal(json.code, 'REGISTRY_FETCH_FAILED');
    assert.equal(json.message, 'Failed to fetch https://[REDACTED]@example.com/registry.json');
    const details = json.details as Record<string, unknown>;
    assert.equal(details.Authorization, '[REDACTED]');
    assert.equal(details.self, '[Circular]');
    const nested = details.nested as Record<string, unknown>;
    assert.equal(nested.api_key, '[REDACTED]');
    assert.equal(nested.url, 'https://[REDACTED]@example.com/addon.zip');

    const inspected = util.inspect(err);
    assert.ok(!inspected.includes('super-secret-token'));
    assert.ok(!inspected.includes('hunter2'));
    assert.ok(!inspected.includes('user:pass'));
    assert.ok(inspected.includes('[REDACTED]'));
  });

  it('preserves code, addonIds, and collidingPath on ShimFileCollisionError', () => {
    const err = new ShimFileCollisionError(['addon-a', 'addon-b'], 'winhttp.dll', undefined, {
      Authorization: 'Bearer secret',
    });
    assert.equal(isAddonError(err), true);
    assert.equal(err.code, 'SHIM_FILE_COLLISION');
    assert.deepEqual(err.addonIds, ['addon-a', 'addon-b']);
    assert.equal(err.collidingPath, 'winhttp.dll');

    const json = err.toJSON();
    assert.equal(json.code, 'SHIM_FILE_COLLISION');
    assert.deepEqual(json.addonIds, ['addon-a', 'addon-b']);
    assert.equal(json.collidingPath, 'winhttp.dll');
    assert.equal((json.details as Record<string, unknown>).Authorization, '[REDACTED]');
  });
});

describe('in-package SemVer 2.0.0 parser & comparator', () => {
  it('validates SemVer strings and rejects leading zeros and oversized inputs', () => {
    assert.equal(isValidSemver('1.0.0'), true);
    assert.equal(isValidSemver('1.0.0-alpha.1+build.42'), true);
    assert.equal(isValidSemver('01.0.0'), false);
    assert.equal(isValidSemver('1.0.0-01'), false);
    assert.equal(isValidSemver('1.0'), false);
    assert.equal(isValidSemver('1.0.0-' + 'a'.repeat(260)), false);
  });

  it('orders pre-release, numeric vs alphanumeric identifiers, and ignores build metadata', () => {
    assert.equal(compareSemver('1.0.0-alpha', '1.0.0'), -1);
    assert.equal(compareSemver('1.0.0-2', '1.0.0-10'), -1);
    assert.equal(compareSemver('1.0.0-1', '1.0.0-alpha'), -1);
    assert.equal(compareSemver('1.0.0+build.1', '1.0.0+build.2'), 0);
    assert.equal(compareSemver('2.0.0', '1.9.9'), 1);
  });
});

describe('parseAddonManifest', () => {
  it('normalizes top-level asset fields into canonical variants[] and narrows discriminated union', () => {
    const manifest = parseAddonManifest(makeBaseManifest());
    assert.equal(manifest.strategy, 'shim');
    if (manifest.strategy === 'shim') {
      assert.equal(manifest.variants.length, 1);
      assert.deepEqual(manifest.variants[0].shimFiles, ['BepInEx/plugins/AutoTranslator.dll']);
    }
  });

  it('rejects unsupported manifestVersion with MANIFEST_VERSION_UNSUPPORTED', () => {
    assert.throws(
      () => parseAddonManifest(makeBaseManifest({ manifestVersion: 2 })),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_VERSION_UNSUPPORTED'
    );
  });

  it('rejects simultaneous top-level downloadUrl/sha256 and variants[]', () => {
    assert.throws(
      () =>
        parseAddonManifest(
          makeBaseManifest({
            variants: [
              {
                downloadUrl: 'https://example.com/a.zip',
                sha256: VALID_SHA,
                shimFiles: ['a.dll'],
              },
            ],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
  });

  it('rejects non-https URLs on readmeUrl, changelogUrl, licenseUrl, and downloadUrl and preserves valid licenseUrl', () => {
    for (const badUrl of [
      'http://example.com/file.zip',
      'file:///C:/Windows/System32/calc.exe',
      'javascript:alert(1)',
      'ms-msdt:/id',
    ]) {
      assert.throws(
        () => parseAddonManifest(makeBaseManifest({ downloadUrl: badUrl })),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
      );
      assert.throws(
        () => parseAddonManifest(makeBaseManifest({ readmeUrl: badUrl })),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
      );
      assert.throws(
        () => parseAddonManifest(makeBaseManifest({ changelogUrl: badUrl })),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
      );
      assert.throws(
        () => parseAddonManifest(makeBaseManifest({ licenseUrl: badUrl })),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
      );
    }

    const parsed = parseAddonManifest(
      makeBaseManifest({ licenseUrl: 'https://raw.githubusercontent.com/yumeshelf/addon-xunity-autotranslator/main/LICENSE' })
    );
    assert.equal(
      parsed.licenseUrl,
      'https://raw.githubusercontent.com/yumeshelf/addon-xunity-autotranslator/main/LICENSE'
    );
  });

  it('rejects traversal, null bytes, drive-relative, and UNC paths in shimFiles and entryPoint', () => {
    for (const badPath of [
      '../escape.dll',
      'sub/../../escape.dll',
      'file\0.dll',
      'C:relative.exe',
      'C:\\abs\\file.exe',
      '\\\\server\\share\\file.dll',
      '/etc/passwd',
    ]) {
      assert.throws(
        () => parseAddonManifest(makeBaseManifest({ shimFiles: [badPath] })),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
      );
      assert.throws(
        () =>
          parseAddonManifest(
            makeBaseManifest({
              strategy: 'companion',
              shimFiles: undefined,
              entryPoint: badPath,
            })
          ),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
      );
    }
  });

  it('rejects illegal strategy/asset combinations', () => {
    // shim without shimFiles
    assert.throws(
      () => parseAddonManifest(makeBaseManifest({ strategy: 'shim', shimFiles: [] })),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    // companion without entryPoint
    assert.throws(
      () => parseAddonManifest(makeBaseManifest({ strategy: 'companion', shimFiles: undefined })),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    // composite without any strategy payload
    assert.throws(
      () => parseAddonManifest(makeBaseManifest({ strategy: 'composite', shimFiles: undefined })),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
  });

  it('enforces discriminated union and readonly immutability at compile time', () => {
    const valid = parseAddonManifest(makeBaseManifest());
    // @ts-expect-error AddonManifest properties are readonly
    valid.id = 'mutated';

    // @ts-expect-error ShimVariantAsset requires shimFiles
    const invalidShim: AddonManifest = {
      manifestVersion: 1,
      id: 'bad-shim',
      name: 'Bad Shim',
      version: '1.0.0',
      author: 'Test',
      description: 'Test',
      engineCompatibility: '*',
      category: 'utility',
      strategy: 'shim',
      variants: [
        {
          downloadUrl: 'https://example.com/a.zip',
          sha256: VALID_SHA,
        },
      ],
    };
    assert.equal(invalidShim.strategy, 'shim');

    // Epic 37 discriminated union & immutability contracts
    const invalidDirPattern: DirectoryPatternItemCategorySpec = {
      id: 'packs',
      label: 'Packs',
      kind: 'directory-pattern',
      root: 'gameDir',
      patterns: ['data.item-*'],
      // @ts-expect-error DirectoryPatternItemCategorySpec forbids paths
      paths: ['foo'],
    };
    const invalidPathPatterns: PathItemCategorySpec = {
      id: 'cache',
      label: 'Cache',
      kind: 'path',
      root: 'addonDataDir',
      paths: ['cache/{{gameHash}}'],
      // @ts-expect-error PathItemCategorySpec forbids patterns
      patterns: ['cache-*'],
    };
    const invalidPathDescriptor: PathItemCategorySpec = {
      id: 'cache',
      label: 'Cache',
      kind: 'path',
      root: 'addonDataDir',
      paths: ['cache/{{gameHash}}'],
      // @ts-expect-error PathItemCategorySpec forbids descriptorFile
      descriptorFile: '.yumeshelf-item.json',
    };
    const invalidPathSelectable: PathItemCategorySpec = {
      id: 'cache',
      label: 'Cache',
      kind: 'path',
      root: 'addonDataDir',
      paths: ['cache/{{gameHash}}'],
      // @ts-expect-error PathItemCategorySpec forbids selectableAs
      selectableAs: 'activePack',
    };
    const invalidDeployedShimsRoot: DeployedShimsItemCategorySpec = {
      id: 'shims',
      label: 'Shims',
      kind: 'deployed-shims',
      // @ts-expect-error DeployedShimsItemCategorySpec only allows root: 'gameDir'
      root: 'addonDataDir',
    };
    const invalidDeployedShimsPatterns: DeployedShimsItemCategorySpec = {
      id: 'shims',
      label: 'Shims',
      kind: 'deployed-shims',
      root: 'gameDir',
      // @ts-expect-error DeployedShimsItemCategorySpec forbids patterns
      patterns: ['winhttp*'],
    };
    const invalidDeployedShimsPaths: DeployedShimsItemCategorySpec = {
      id: 'shims',
      label: 'Shims',
      kind: 'deployed-shims',
      root: 'gameDir',
      // @ts-expect-error DeployedShimsItemCategorySpec forbids paths
      paths: ['winhttp.dll'],
    };
    const invalidDeployedShimsDescriptor: DeployedShimsItemCategorySpec = {
      id: 'shims',
      label: 'Shims',
      kind: 'deployed-shims',
      root: 'gameDir',
      // @ts-expect-error DeployedShimsItemCategorySpec forbids descriptorFile
      descriptorFile: '.yumeshelf-item.json',
    };
    const invalidDeployedShimsSelectable: DeployedShimsItemCategorySpec = {
      id: 'shims',
      label: 'Shims',
      kind: 'deployed-shims',
      root: 'gameDir',
      // @ts-expect-error DeployedShimsItemCategorySpec forbids selectableAs
      selectableAs: 'activeShim',
    };
    const capabilityManifest: CapabilityAddonManifest = {
      manifestVersion: 1,
      id: 'cap-addon',
      name: 'Cap Addon',
      version: '1.0.0',
      author: 'Test',
      description: 'Test',
      engineCompatibility: '*',
      category: 'utility',
      launchArgs: ['--flag'],
    };
    // @ts-expect-error CapabilityAddonManifest properties are readonly
    capabilityManifest.id = 'mutated';

    // @ts-expect-error TaskAddonManifest keeps actions non-optional
    const invalidTaskManifest: TaskAddonManifest = {
      manifestVersion: 1,
      id: 'bad-task',
      name: 'Bad Task',
      version: '1.0.0',
      author: 'Test',
      description: 'Test',
      engineCompatibility: '*',
      category: 'utility',
      strategy: 'task',
    };
    void [
      invalidDirPattern,
      invalidPathPatterns,
      invalidPathDescriptor,
      invalidPathSelectable,
      invalidDeployedShimsRoot,
      invalidDeployedShimsPatterns,
      invalidDeployedShimsPaths,
      invalidDeployedShimsDescriptor,
      invalidDeployedShimsSelectable,
      capabilityManifest,
      invalidTaskManifest,
    ];
  });

  it('parses valid strategy: "task" manifest with actions, inputSchema, and progress formats', () => {
    const manifest = parseAddonManifest(
      makeBaseManifest({
        id: 'rpgm-pre-translator',
        strategy: 'task',
        shimFiles: undefined,
        entryPoint: 'bin/pre-translator.exe',
        actions: [
          {
            id: 'pre-translate',
            label: 'Pre-Translate',
            description: 'Translate game scripts ahead of time',
            argsTemplate: ['translate', '--dir', '{{gameDir}}', '--lang', '{{targetLang}}'],
            inputSchema: [
              {
                key: 'targetLang',
                type: 'select',
                label: 'Target Language',
                options: ['en', 'ja', 'zh'],
                default: 'en',
                required: true,
              },
              {
                key: 'concurrency',
                type: 'number',
                label: 'Concurrency',
                default: 4,
              },
            ],
            progressFormat: 'json-stream',
            mutatesGameFiles: true,
            cancellable: true,
          },
          {
            id: 'scan-only',
            label: 'Scan Strings',
            argsTemplate: ['scan', '{{gameDir}}'],
            progressFormat: 'regex',
            progressRegex: 'Progress:\\s*(\\d+)%(?:\\s*-\\s*(.+))?',
            mutatesGameFiles: false,
            cancellable: false,
          },
        ],
      })
    );

    assert.equal(manifest.strategy, 'task');
    if (manifest.strategy === 'task') {
      assert.equal(manifest.variants?.length, 1);
      assert.equal(manifest.variants?.[0].entryPoint, 'bin/pre-translator.exe');
      assert.equal(manifest.actions.length, 2);
      assert.equal(manifest.actions[0].id, 'pre-translate');
      assert.equal(manifest.actions[0].inputSchema?.[0].type, 'select');
      assert.equal(manifest.actions[1].progressFormat, 'regex');
      assert.equal(manifest.actions[1].mutatesGameFiles, false);
      assert.equal(manifest.actions[1].cancellable, false);
    }
  });

  it('rejects .bat and .cmd entryPoints on strategy: "task" manifests', () => {
    for (const badEntry of ['run.bat', 'scripts/run.CMD', 'tool.Bat']) {
      assert.throws(
        () =>
          parseAddonManifest(
            makeBaseManifest({
              strategy: 'task',
              shimFiles: undefined,
              entryPoint: badEntry,
              actions: [{ id: 'run', label: 'Run', argsTemplate: [] }],
            })
          ),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
      );
    }
  });

  it('rejects invalid task actions, duplicate ids, oversized argsTemplate, and bad inputSchema', () => {
    const makeTask = (overrides: Record<string, unknown>) =>
      makeBaseManifest({
        strategy: 'task',
        shimFiles: undefined,
        entryPoint: 'bin/tool',
        actions: [{ id: 'run', label: 'Run', argsTemplate: ['--ok'] }],
        ...overrides,
      });

    // Empty actions
    assert.throws(
      () => parseAddonManifest(makeTask({ actions: [] })),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    // Duplicate action id
    assert.throws(
      () =>
        parseAddonManifest(
          makeTask({
            actions: [
              { id: 'dup', label: 'One', argsTemplate: [] },
              { id: 'dup', label: 'Two', argsTemplate: [] },
            ],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    // Invalid action slug
    assert.throws(
      () =>
        parseAddonManifest(
          makeTask({
            actions: [{ id: 'Bad_Slug!', label: 'Bad', argsTemplate: [] }],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    // argsTemplate > 64 entries
    assert.throws(
      () =>
        parseAddonManifest(
          makeTask({
            actions: [{ id: 'big', label: 'Big', argsTemplate: Array.from({ length: 65 }, () => 'x') }],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    // argsTemplate item > 1024 chars
    assert.throws(
      () =>
        parseAddonManifest(
          makeTask({
            actions: [{ id: 'long', label: 'Long', argsTemplate: ['a'.repeat(1025)] }],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    // select input without options
    assert.throws(
      () =>
        parseAddonManifest(
          makeTask({
            actions: [
              {
                id: 'run',
                label: 'Run',
                argsTemplate: [],
                inputSchema: [{ key: 'mode', type: 'select', label: 'Mode', options: [] }],
              },
            ],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
  });

  it('rejects invalid progressFormat, oversized progressRegex, and catastrophic ReDoS patterns', () => {
    const makeRegexTask = (progressRegex: string | undefined, progressFormat: string = 'regex') =>
      makeBaseManifest({
        strategy: 'task',
        shimFiles: undefined,
        entryPoint: 'bin/tool',
        actions: [
          {
            id: 'run',
            label: 'Run',
            argsTemplate: [],
            progressFormat,
            ...(progressRegex !== undefined ? { progressRegex } : {}),
          },
        ],
      });

    // Invalid progressFormat
    assert.throws(
      () => parseAddonManifest(makeRegexTask(undefined, 'xml')),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    // Missing progressRegex when progressFormat === 'regex'
    assert.throws(
      () => parseAddonManifest(makeRegexTask(undefined, 'regex')),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    // Oversized progressRegex (>= 256 chars)
    assert.throws(
      () => parseAddonManifest(makeRegexTask('a'.repeat(256), 'regex')),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    // Invalid regex syntax
    assert.throws(
      () => parseAddonManifest(makeRegexTask('([0-9]+', 'regex')),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    // Nested quantifier / ReDoS patterns
    for (const evil of ['(a+)+', '(a*)*', '([0-9]+){2,}', '(a|aa)+', '(\\d+)\\1']) {
      assert.throws(
        () => parseAddonManifest(makeRegexTask(evil, 'regex')),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID',
        `Expected ReDoS pattern "${evil}" to be rejected`
      );
    }
  });

  it('enforces compile-time narrowing for TaskAddonManifest and new task error codes', () => {
    // @ts-expect-error TaskAddonManifest requires actions
    const missingActions: AddonManifest = {
      manifestVersion: 1,
      id: 'bad-task',
      name: 'Bad Task',
      version: '1.0.0',
      author: 'Test',
      description: 'Test',
      engineCompatibility: '*',
      category: 'utility',
      strategy: 'task',
      variants: [
        {
          downloadUrl: 'https://example.com/tool.zip',
          sha256: VALID_SHA,
          entryPoint: 'bin/tool',
        },
      ],
    };
    assert.equal(missingActions.strategy, 'task');

    const err = new AddonError('TASK_GAME_ACTIVE_CONFLICT', 'Game is running');
    assert.equal(err.code, 'TASK_GAME_ACTIVE_CONFLICT');
  });

  it('validates credentialsSchema and rejects blocked env vars, mixed-case Path, > 16 fields, and duplicate effective env vars', () => {
    // Direct helper assertions
    for (const blocked of [
      'DYLD_LIBRARY_PATH',
      'DYLD_INSERT_LIBRARIES',
      'LD_AUDIT',
      'LD_PRELOAD',
      'PATHEXT',
      'NODE_EXTRA_CA_CERTS',
      'Path',
      'ComSpec',
      'ELECTRON_RUN_AS_NODE',
      'OPENSSL_CONF',
      'YUMESHELF_GAME_EXE',
      'YUMESHELF_GAME_DIR',
      'YUMESHELF_GAME_KEY',
      'YUMESHELF_HOST_PID',
      'YUMESHELF_ADDON_DATA_DIR',
      'YUMESHELF_EXTERNAL_EXE',
      'yumeshelf_addon_data_dir',
    ]) {
      assert.equal(
        isBlockedCredentialEnvVar(blocked),
        true,
        `Expected "${blocked}" to be blocked`
      );
    }
    assert.equal(isBlockedCredentialEnvVar('OPENAI_API_KEY'), false);
    assert.equal(isBlockedCredentialEnvVar('YUMESHELF_CREDENTIAL_API_KEY'), false);

    // Valid credentialsSchema on companion manifest
    const valid = parseAddonManifest(
      makeBaseManifest({
        strategy: 'companion',
        shimFiles: undefined,
        entryPoint: 'bin/companion.exe',
        credentialsSchema: [
          {
            key: 'api_key',
            label: 'API Key',
            description: 'Provider API key',
            envVar: 'OPENAI_API_KEY',
            required: true,
          },
          {
            key: 'org-id',
            label: 'Organization ID',
          },
        ],
      })
    );
    assert.equal(valid.credentialsSchema?.length, 2);

    // Blocked env vars in manifest
    for (const badEnv of [
      'DYLD_LIBRARY_PATH',
      'LD_AUDIT',
      'PATHEXT',
      'NODE_EXTRA_CA_CERTS',
      'PATH',
      'YUMESHELF_GAME_EXE',
      'YUMESHELF_GAME_DIR',
      'YUMESHELF_GAME_KEY',
      'YUMESHELF_HOST_PID',
      'YUMESHELF_ADDON_DATA_DIR',
      'YUMESHELF_EXTERNAL_EXE',
    ]) {
      assert.throws(
        () =>
          parseAddonManifest(
            makeBaseManifest({
              credentialsSchema: [{ key: 'k1', label: 'K1', envVar: badEnv }],
            })
          ),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID',
        `Expected manifest envVar "${badEnv}" to be rejected`
      );
    }

    // Duplicate effective env var: api_key and api-key both map to YUMESHELF_CREDENTIAL_API_KEY
    assert.throws(
      () =>
        parseAddonManifest(
          makeBaseManifest({
            credentialsSchema: [
              { key: 'api_key', label: 'Key 1' },
              { key: 'api-key', label: 'Key 2' },
            ],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );

    // Explicit envVar colliding with default effective envVar
    assert.throws(
      () =>
        parseAddonManifest(
          makeBaseManifest({
            credentialsSchema: [
              { key: 'token', label: 'Token' },
              { key: 'other', label: 'Other', envVar: 'YUMESHELF_CREDENTIAL_TOKEN' },
            ],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );

    // More than 16 credential fields
    assert.throws(
      () =>
        parseAddonManifest(
          makeBaseManifest({
            credentialsSchema: Array.from({ length: 17 }, (_, i) => ({
              key: `k_${i}`,
              label: `Key ${i}`,
            })),
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
  });

  it('validates optional authorUrl and repositoryUrl as strict https: URLs', () => {
    const withLinks = parseAddonManifest(
      makeBaseManifest({
        authorUrl: 'https://github.com/loerei',
        repositoryUrl: 'https://github.com/yumeshelf/addon-background-win32',
      })
    );
    assert.equal(withLinks.authorUrl, 'https://github.com/loerei');
    assert.equal(withLinks.repositoryUrl, 'https://github.com/yumeshelf/addon-background-win32');

    const withoutLinks = parseAddonManifest(makeBaseManifest());
    assert.equal(withoutLinks.authorUrl, undefined);
    assert.equal(withoutLinks.repositoryUrl, undefined);

    for (const field of ['authorUrl', 'repositoryUrl'] as const) {
      for (const bad of [
        'http://github.com/loerei',
        'javascript:alert(1)',
        'file:///C:/Windows/System32/calc.exe',
        'data:text/html,hi',
        '',
        '   ',
        'not-a-url',
        123,
      ]) {
        assert.throws(
          () => parseAddonManifest(makeBaseManifest({ [field]: bad })),
          (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID',
          `Expected ${field}=${String(bad)} to be rejected`
        );
      }
    }
  });

  it('allows omitting downloadUrl and sha256 only when source is "local"', () => {
    const rawVariantManifest = {
      manifestVersion: 1,
      id: 'local-companion',
      name: 'Local Companion',
      version: '1.0.0',
      author: 'loerei',
      description: 'Local test companion',
      engineCompatibility: ['Unity'],
      category: 'utility',
      strategy: 'companion',
      variants: [
        {
          id: 'win32-x64',
          os: ['win32'],
          arch: ['x64'],
          entryPoint: 'helper.exe',
        },
      ],
    };

    assert.throws(
      () => parseAddonManifest(rawVariantManifest),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );

    const parsedLocal = parseAddonManifest(rawVariantManifest, { source: 'local' });
    assert.equal(parsedLocal.strategy, 'companion');
    assert.equal(parsedLocal.variants?.[0].downloadUrl, '');
    assert.equal(parsedLocal.variants?.[0].sha256, '');
    assert.equal(parsedLocal.variants?.[0].entryPoint, 'helper.exe');

    const parsedFlatLocal = parseAddonManifest(
      {
        manifestVersion: 1,
        id: 'local-flat',
        name: 'Local Flat',
        version: '1.0.0',
        author: 'loerei',
        description: 'Local flat companion',
        engineCompatibility: ['Unity'],
        category: 'utility',
        strategy: 'companion',
        entryPoint: 'helper.exe',
      },
      { source: 'local' }
    );
    assert.equal(parsedFlatLocal.strategy, 'companion');
    assert.equal(parsedFlatLocal.variants?.[0].downloadUrl, '');
    assert.equal(parsedFlatLocal.variants?.[0].sha256, '');
    assert.equal(parsedFlatLocal.variants?.[0].entryPoint, 'helper.exe');

    // Invalid explicit downloadUrl or sha256 is still rejected in local mode
    assert.throws(
      () =>
        parseAddonManifest(
          {
            ...rawVariantManifest,
            variants: [{ entryPoint: 'helper.exe', downloadUrl: 'http://example.com/a.zip' }],
          },
          { source: 'local' }
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    assert.throws(
      () =>
        parseAddonManifest(
          {
            ...rawVariantManifest,
            variants: [{ entryPoint: 'helper.exe', sha256: 'not-a-sha256' }],
          },
          { source: 'local' }
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
  });

  it('validates shimRoot and shimTemplates in variants[] and top-level manifests', () => {
    const valid = parseAddonManifest(
      makeBaseManifest({
        downloadUrl: undefined,
        sha256: undefined,
        shimFiles: undefined,
        variants: [
          {
            id: 'mono-x64',
            os: ['win32'],
            arch: ['x64'],
            engineVariant: 'mono',
            downloadUrl: 'https://github.com/yumeshelf/addon-xunity/releases/download/v1.0.0/xunity.zip',
            sha256: VALID_SHA,
            shimRoot: 'variants/mono-x64',
            shimFiles: ['winhttp.dll', 'BepInEx/core/BepInEx.dll'],
            shimTemplates: [
              {
                source: 'templates/AutoTranslatorConfig.ini',
                target: 'BepInEx/config/AutoTranslatorConfig.ini',
              },
            ],
          },
        ],
      })
    );
    assert.equal(valid.strategy, 'shim');
    assert.equal(valid.variants[0].shimRoot, 'variants/mono-x64');
    assert.deepEqual(valid.variants[0].shimTemplates, [
      {
        source: 'templates/AutoTranslatorConfig.ini',
        target: 'BepInEx/config/AutoTranslatorConfig.ini',
      },
    ]);

    // Top-level single-variant manifest forwards shimRoot and shimTemplates
    const topLevel = parseAddonManifest(
      makeBaseManifest({
        shimRoot: 'payload/win32',
        shimFiles: ['winhttp.dll'],
        shimTemplates: [{ source: 'config.ini.tpl', target: 'config.ini' }],
      })
    );
    assert.equal(topLevel.strategy, 'shim');
    assert.equal(topLevel.variants[0].shimRoot, 'payload/win32');
    assert.deepEqual(topLevel.variants[0].shimTemplates, [
      { source: 'config.ini.tpl', target: 'config.ini' },
    ]);

    // Composite strategy with shimTemplates and no shimFiles is valid
    const compositeTemplateOnly = parseAddonManifest(
      makeBaseManifest({
        strategy: 'composite',
        shimFiles: undefined,
        shimRoot: 'payload',
        shimTemplates: [{ source: 'tpl.ini', target: 'out.ini' }],
      })
    );
    assert.equal(compositeTemplateOnly.strategy, 'composite');

    // Invalid shimRoot values
    for (const badRoot of ['', '   ', '/abs/path', '../escape', 'a/../b', 'C:drive', 'foo:bar', 'a\\b', 'bad\0root']) {
      assert.throws(
        () => parseAddonManifest(makeBaseManifest({ shimRoot: badRoot })),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID',
        `Expected shimRoot "${badRoot}" to be rejected`
      );
    }

    // Invalid shimTemplates: traversal, duplicate targets, overlap with shimFiles
    assert.throws(
      () =>
        parseAddonManifest(
          makeBaseManifest({
            shimTemplates: [{ source: '../secret.ini', target: 'out.ini' }],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    assert.throws(
      () =>
        parseAddonManifest(
          makeBaseManifest({
            shimTemplates: [
              { source: 'a.tpl', target: 'BepInEx/config/a.ini' },
              { source: 'b.tpl', target: './BepInEx/config/a.ini' },
            ],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    assert.throws(
      () =>
        parseAddonManifest(
          makeBaseManifest({
            shimFiles: ['BepInEx/config/a.ini'],
            shimTemplates: [{ source: 'a.tpl', target: 'BepInEx/config/a.ini' }],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
  });

  it('parses manifest-only companion and task add-ons declaring externalExecutable and enforces allowedFileNames guards', () => {
    const companionManifest = parseAddonManifest({
      manifestVersion: 1,
      id: 'luna-companion',
      name: 'LunaTranslator',
      version: '1.0.0',
      author: 'YumeShelf',
      description: 'External companion',
      engineCompatibility: '*',
      category: 'translation',
      strategy: 'companion',
      externalExecutable: {
        label: 'LunaTranslator executable',
        description: 'Select LunaTranslator.exe',
        allowedFileNames: ['LunaTranslator.exe'],
        required: true,
      },
    });
    assert.equal(companionManifest.strategy, 'companion');
    assert.equal(companionManifest.variants, undefined);
    assert.deepEqual(companionManifest.externalExecutable, {
      label: 'LunaTranslator executable',
      description: 'Select LunaTranslator.exe',
      allowedFileNames: ['LunaTranslator.exe'],
      required: true,
    });

    const taskManifest = parseAddonManifest({
      manifestVersion: 1,
      id: 'external-ocr',
      name: 'External OCR',
      version: '1.0.0',
      author: 'YumeShelf',
      description: 'External task runner',
      engineCompatibility: '*',
      category: 'utility',
      strategy: 'task',
      externalExecutable: {
        label: 'OCR CLI',
        allowedFileNames: ['ocr-cli.exe', 'ocr-cli'],
      },
      actions: [{ id: 'scan', label: 'Scan', argsTemplate: ['--dir', '{{gameDir}}'] }],
    });
    assert.equal(taskManifest.strategy, 'task');
    assert.equal(taskManifest.variants, undefined);

    // Variant with omitted entryPoint is allowed when externalExecutable is declared
    const variantNoEntry = parseAddonManifest({
      manifestVersion: 1,
      id: 'companion-with-assets',
      name: 'Companion Assets',
      version: '1.0.0',
      author: 'YumeShelf',
      description: 'Companion with assets only',
      engineCompatibility: '*',
      category: 'translation',
      strategy: 'companion',
      externalExecutable: { label: 'Tool' },
      variants: [
        {
          downloadUrl: 'https://example.com/assets.zip',
          sha256: 'a'.repeat(64),
          companionArgs: ['--silent'],
        },
      ],
    });
    assert.equal(variantNoEntry.strategy, 'companion');
    assert.equal(variantNoEntry.variants?.[0]?.entryPoint, undefined);

    // Omitting variants or entryPoint without externalExecutable still fails
    assert.throws(
      () =>
        parseAddonManifest({
          manifestVersion: 1,
          id: 'missing-ext',
          name: 'Missing Ext',
          version: '1.0.0',
          author: 'YumeShelf',
          description: 'No external exe',
          engineCompatibility: '*',
          category: 'utility',
          strategy: 'companion',
        }),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );

    // Reject .bat/.cmd and path separators/traversal in allowedFileNames
    for (const badName of ['run.bat', 'RUN.CMD', '../tool.exe', 'dir/tool.exe', 'dir\\tool.exe', '']) {
      assert.throws(
        () =>
          parseAddonManifest({
            manifestVersion: 1,
            id: 'bad-ext',
            name: 'Bad Ext',
            version: '1.0.0',
            author: 'YumeShelf',
            description: 'Invalid allowedFileNames',
            engineCompatibility: '*',
            category: 'utility',
            strategy: 'companion',
            externalExecutable: { label: 'Tool', allowedFileNames: [badName] },
          }),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID',
        `Expected allowedFileNames "${badName}" to be rejected`
      );
    }
  });

  it('validateExternalExecutablePath validates regular files, rejects .bat/.cmd symlinks, directories, missing files, and disallowed basenames', async () => {
    const fs = new InMemoryAddonFileSystem();
    await fs.mkdir('/tools/luna', { recursive: true });
    await fs.writeFile('/tools/luna/LunaTranslator.exe', Buffer.from('MZ'));
    await fs.writeFile('/tools/luna/evil.bat', Buffer.from('@echo off'));
    fs.addSymlink('/tools/luna/sneaky.exe', '/tools/luna/evil.bat');

    // Valid match (case-insensitive)
    const resolved = await validateExternalExecutablePath(fs, '/tools/luna/LunaTranslator.exe', {
      label: 'Luna',
      allowedFileNames: ['lunatranslator.exe'],
    });
    assert.equal(resolved, '/tools/luna/LunaTranslator.exe');

    // Missing file -> EXTERNAL_EXECUTABLE_MISSING
    await assert.rejects(
      () => validateExternalExecutablePath(fs, '/tools/luna/missing.exe'),
      (err: unknown) => isAddonError(err) && err.code === 'EXTERNAL_EXECUTABLE_MISSING'
    );

    // Empty path -> EXTERNAL_EXECUTABLE_MISSING
    await assert.rejects(
      () => validateExternalExecutablePath(fs, '   '),
      (err: unknown) => isAddonError(err) && err.code === 'EXTERNAL_EXECUTABLE_MISSING'
    );

    // Directory -> EXTERNAL_EXECUTABLE_INVALID
    await assert.rejects(
      () => validateExternalExecutablePath(fs, '/tools/luna'),
      (err: unknown) => isAddonError(err) && err.code === 'EXTERNAL_EXECUTABLE_INVALID'
    );

    // Direct .bat and symlink resolving to .bat -> EXTERNAL_EXECUTABLE_INVALID
    await assert.rejects(
      () => validateExternalExecutablePath(fs, '/tools/luna/evil.bat'),
      (err: unknown) => isAddonError(err) && err.code === 'EXTERNAL_EXECUTABLE_INVALID'
    );
    await assert.rejects(
      () => validateExternalExecutablePath(fs, '/tools/luna/sneaky.exe'),
      (err: unknown) => isAddonError(err) && err.code === 'EXTERNAL_EXECUTABLE_INVALID'
    );

    // Disallowed basename -> EXTERNAL_EXECUTABLE_INVALID
    await assert.rejects(
      () =>
        validateExternalExecutablePath(fs, '/tools/luna/LunaTranslator.exe', {
          label: 'Other',
          allowedFileNames: ['OtherTool.exe'],
        }),
      (err: unknown) => isAddonError(err) && err.code === 'EXTERNAL_EXECUTABLE_INVALID'
    );
  });

  it('validates TaskVariantAsset.runtime across variants[], top-level, registry/local, non-task strategies, and externalExecutable', () => {
    const makeTaskBase = (overrides: Record<string, unknown> = {}) =>
      makeBaseManifest({
        id: 'node-task-addon',
        strategy: 'task',
        shimFiles: undefined,
        actions: [{ id: 'run', label: 'Run', argsTemplate: ['--dir', '{{gameDir}}'] }],
        ...overrides,
      });

    // Valid runtime: 'node' with .mjs/.cjs/.js and uppercase .MJS/.CJS/.JS (top-level & variants[])
    for (const ext of ['.mjs', '.cjs', '.js', '.MJS', '.CJS', '.JS']) {
      const topLevel = parseAddonManifest(
        makeTaskBase({
          entryPoint: `dist/cli${ext}`,
          runtime: 'node',
        })
      );
      assert.equal(topLevel.strategy, 'task');
      assert.equal(topLevel.variants?.[0]?.runtime, 'node');
      assert.equal(topLevel.variants?.[0]?.entryPoint, `dist/cli${ext}`);

      const viaVariants = parseAddonManifest(
        makeTaskBase({
          downloadUrl: undefined,
          sha256: undefined,
          variants: [
            {
              downloadUrl: 'https://example.com/addon.zip',
              sha256: VALID_SHA,
              entryPoint: `dist/cli${ext}`,
              runtime: 'node',
            },
          ],
        })
      );
      assert.equal(viaVariants.strategy, 'task');
      assert.equal(viaVariants.variants?.[0]?.runtime, 'node');
    }

    // Explicit normalized runtime assertions: 'native' and omitted (undefined) across variants[] & top-level (registry & local)
    const registryTopNative = parseAddonManifest(
      makeTaskBase({ entryPoint: 'bin/tool.exe', runtime: 'native' }),
      { source: 'registry' }
    );
    assert.equal(registryTopNative.strategy, 'task');
    assert.equal(registryTopNative.variants?.[0]?.runtime, 'native');

    const registryTopOmitted = parseAddonManifest(
      makeTaskBase({ entryPoint: 'bin/tool.exe' }),
      { source: 'registry' }
    );
    assert.equal(registryTopOmitted.strategy, 'task');
    assert.equal(registryTopOmitted.variants?.[0]?.runtime, undefined);

    const registryVariantsMixed = parseAddonManifest(
      makeTaskBase({
        downloadUrl: undefined,
        sha256: undefined,
        variants: [
          { downloadUrl: 'https://example.com/a.zip', sha256: VALID_SHA, entryPoint: 'dist/a.mjs', runtime: 'node' },
          { downloadUrl: 'https://example.com/b.zip', sha256: VALID_SHA, entryPoint: 'bin/b.exe', runtime: 'native' },
          { downloadUrl: 'https://example.com/c.zip', sha256: VALID_SHA, entryPoint: 'bin/c.exe' },
        ],
      }),
      { source: 'registry' }
    );
    assert.equal(registryVariantsMixed.strategy, 'task');
    assert.equal(registryVariantsMixed.variants?.[0]?.runtime, 'node');
    assert.equal(registryVariantsMixed.variants?.[1]?.runtime, 'native');
    assert.equal(registryVariantsMixed.variants?.[2]?.runtime, undefined);

    const localTopNode = parseAddonManifest(
      makeTaskBase({
        downloadUrl: undefined,
        sha256: undefined,
        entryPoint: 'dist/cli.mjs',
        runtime: 'node',
      }),
      { source: 'local' }
    );
    assert.equal(localTopNode.strategy, 'task');
    assert.equal(localTopNode.variants?.[0]?.runtime, 'node');

    const localTopNative = parseAddonManifest(
      makeTaskBase({
        downloadUrl: undefined,
        sha256: undefined,
        entryPoint: 'bin/tool.exe',
        runtime: 'native',
      }),
      { source: 'local' }
    );
    assert.equal(localTopNative.strategy, 'task');
    assert.equal(localTopNative.variants?.[0]?.runtime, 'native');

    const localTopOmitted = parseAddonManifest(
      makeTaskBase({
        downloadUrl: undefined,
        sha256: undefined,
        entryPoint: 'bin/tool.exe',
      }),
      { source: 'local' }
    );
    assert.equal(localTopOmitted.strategy, 'task');
    assert.equal(localTopOmitted.variants?.[0]?.runtime, undefined);

    const localVariants = parseAddonManifest(
      makeTaskBase({
        downloadUrl: undefined,
        sha256: undefined,
        variants: [
          { entryPoint: 'dist/cli.mjs', runtime: 'node' },
          { entryPoint: 'bin/tool.exe', runtime: 'native' },
          { entryPoint: 'bin/default.exe' },
        ],
      }),
      { source: 'local' }
    );
    assert.equal(localVariants.strategy, 'task');
    assert.equal(localVariants.variants?.[0]?.runtime, 'node');
    assert.equal(localVariants.variants?.[1]?.runtime, 'native');
    assert.equal(localVariants.variants?.[2]?.runtime, undefined);

    // Reject unknown runtime value (top-level & variants[])
    for (const badRuntime of ['python', 'deno', '', 123, null]) {
      assert.throws(
        () => parseAddonManifest(makeTaskBase({ entryPoint: 'dist/cli.mjs', runtime: badRuntime })),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
      );
      assert.throws(
        () =>
          parseAddonManifest(
            makeTaskBase({
              downloadUrl: undefined,
              sha256: undefined,
              variants: [
                {
                  downloadUrl: 'https://example.com/a.zip',
                  sha256: VALID_SHA,
                  entryPoint: 'dist/cli.mjs',
                  runtime: badRuntime,
                },
              ],
            })
          ),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
      );
    }

    // Epic 37: reject runtime: 'node' | 'native' when no actions capability exists
    const nonTaskCases: readonly Record<string, unknown>[] = [
      makeBaseManifest({ strategy: 'shim', shimFiles: ['a.dll'] }),
      makeBaseManifest({ strategy: 'companion', shimFiles: undefined, entryPoint: 'dist/cli.mjs' }),
      makeBaseManifest({ strategy: 'launch-args', shimFiles: undefined, launchArgs: ['--foo'] }),
      makeBaseManifest({ strategy: 'composite', shimFiles: ['a.dll'], entryPoint: 'dist/cli.mjs' }),
    ];
    for (const runtime of ['node', 'native'] as const) {
      for (const nonTask of nonTaskCases) {
        assert.throws(
          () => parseAddonManifest({ ...nonTask, runtime }),
          (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID',
          `Expected strategy=${String(nonTask.strategy)} without actions and top-level runtime=${runtime} to be rejected`
        );
        assert.throws(
          () =>
            parseAddonManifest({
              ...nonTask,
              downloadUrl: undefined,
              sha256: undefined,
              shimFiles: undefined,
              entryPoint: undefined,
              variants: [
                {
                  downloadUrl: 'https://example.com/a.zip',
                  sha256: VALID_SHA,
                  ...(nonTask.shimFiles !== undefined ? { shimFiles: nonTask.shimFiles } : {}),
                  ...(nonTask.entryPoint !== undefined ? { entryPoint: nonTask.entryPoint } : {}),
                  runtime,
                },
              ],
            }),
          (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID',
          `Expected strategy=${String(nonTask.strategy)} without actions and variant runtime=${runtime} to be rejected`
        );
      }

      // When actions ARE declared on a non-task legacy manifest, runtime is accepted and preserved.
      const withActions = parseAddonManifest({
        ...makeBaseManifest({
          strategy: 'shim',
          shimFiles: ['a.dll'],
          entryPoint: runtime === 'node' ? 'dist/cli.mjs' : 'bin/tool.exe',
          actions: [{ id: 'run', label: 'Run', argsTemplate: [] }],
        }),
        runtime,
      });
      assert.equal(withActions.strategy, 'shim');
      assert.equal(withActions.variants?.[0].runtime, runtime);
      assert.equal(withActions.actions?.length, 1);
    }

    // Reject runtime: 'node' without entryPoint
    assert.throws(
      () => parseAddonManifest(makeTaskBase({ runtime: 'node' })),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );

    // Reject runtime: 'node' with .exe / .bat / .sh
    for (const badEntry of ['bin/tool.exe', 'scripts/run.bat', 'scripts/run.sh']) {
      assert.throws(
        () => parseAddonManifest(makeTaskBase({ entryPoint: badEntry, runtime: 'node' })),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID',
        `Expected runtime=node with entryPoint="${badEntry}" to be rejected`
      );
    }

    // Reject top-level runtime: 'node' alongside variants[]
    assert.throws(
      () =>
        parseAddonManifest(
          makeTaskBase({
            downloadUrl: undefined,
            sha256: undefined,
            runtime: 'node',
            variants: [
              {
                downloadUrl: 'https://example.com/a.zip',
                sha256: VALID_SHA,
                entryPoint: 'dist/cli.mjs',
              },
            ],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );

    // Reject top-level runtime: 'node' / 'invalid' on registry manifest-only launch-args & externalExecutable-only companion/task
    for (const badRuntime of ['node', 'invalid']) {
      assert.throws(
        () =>
          parseAddonManifest(
            {
              manifestVersion: 1,
              id: 'manifest-only-launch',
              name: 'Launch Args',
              version: '1.0.0',
              author: 'YumeShelf',
              description: 'Manifest-only launch-args',
              engineCompatibility: '*',
              category: 'utility',
              strategy: 'launch-args',
              launchArgs: ['--flag'],
              runtime: badRuntime,
            },
            { source: 'registry' }
          ),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
      );
      assert.throws(
        () =>
          parseAddonManifest(
            {
              manifestVersion: 1,
              id: 'ext-only-companion',
              name: 'External Companion',
              version: '1.0.0',
              author: 'YumeShelf',
              description: 'External-only companion',
              engineCompatibility: '*',
              category: 'utility',
              strategy: 'companion',
              externalExecutable: { label: 'Tool' },
              runtime: badRuntime,
            },
            { source: 'registry' }
          ),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
      );
      assert.throws(
        () =>
          parseAddonManifest(
            {
              manifestVersion: 1,
              id: 'ext-only-task',
              name: 'External Task',
              version: '1.0.0',
              author: 'YumeShelf',
              description: 'External-only task',
              engineCompatibility: '*',
              category: 'utility',
              strategy: 'task',
              externalExecutable: { label: 'Tool' },
              actions: [{ id: 'run', label: 'Run', argsTemplate: [] }],
              runtime: badRuntime,
            },
            { source: 'registry' }
          ),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
      );
    }

    // Under source: 'local', reject orphan top-level runtime: 'native' without entryPoint/variants[]
    assert.throws(
      () =>
        parseAddonManifest(
          makeTaskBase({
            downloadUrl: undefined,
            sha256: undefined,
            externalExecutable: { label: 'Tool' },
            runtime: 'native',
          }),
          { source: 'local' }
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );

    // strategy: 'task' with externalExecutable: reject variants[] having runtime: 'node' without entryPoint, accept with dist/wrapper.mjs
    assert.throws(
      () =>
        parseAddonManifest(
          makeTaskBase({
            downloadUrl: undefined,
            sha256: undefined,
            externalExecutable: { label: 'External CLI' },
            variants: [
              {
                downloadUrl: 'https://example.com/a.zip',
                sha256: VALID_SHA,
                runtime: 'node',
              },
            ],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );

    const extWithNodeWrapper = parseAddonManifest(
      makeTaskBase({
        downloadUrl: undefined,
        sha256: undefined,
        externalExecutable: { label: 'External CLI' },
        variants: [
          {
            downloadUrl: 'https://example.com/a.zip',
            sha256: VALID_SHA,
            entryPoint: 'dist/wrapper.mjs',
            runtime: 'node',
          },
        ],
      })
    );
    assert.equal(extWithNodeWrapper.strategy, 'task');
    assert.equal(extWithNodeWrapper.variants?.[0]?.runtime, 'node');
    assert.equal(extWithNodeWrapper.variants?.[0]?.entryPoint, 'dist/wrapper.mjs');
  });

  it('hardens parseConfigSchema ingress validation and preserves valid falsy defaults and boolean required', () => {
    const valid = parseAddonManifest(
      makeBaseManifest({
        configSchema: [
          { key: 'prefix', type: 'string', label: 'Prefix', default: '', required: false },
          { key: 'threads', type: 'number', label: 'Threads', default: 0, required: true },
          { key: 'dryRun', type: 'boolean', label: 'Dry Run', default: false },
        ],
      })
    );
    assert.deepEqual(valid.configSchema, [
      { key: 'prefix', type: 'string', label: 'Prefix', default: '', required: false },
      { key: 'threads', type: 'number', label: 'Threads', default: 0, required: true },
      { key: 'dryRun', type: 'boolean', label: 'Dry Run', default: false },
    ]);

    // Duplicate configSchema[].key
    assert.throws(
      () =>
        parseAddonManifest(
          makeBaseManifest({
            configSchema: [
              { key: 'model', type: 'string', label: 'Model 1' },
              { key: 'model', type: 'string', label: 'Model 2' },
            ],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );

    // Forbidden configSchema[].key
    for (const forbidden of ['__proto__', 'constructor', 'prototype']) {
      assert.throws(
        () =>
          parseAddonManifest(
            makeBaseManifest({
              configSchema: [{ key: forbidden, type: 'string', label: 'Bad' }],
            })
          ),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
      );
    }

    // Non-boolean configSchema[].required
    for (const badReq of ['true', 1, 0, null, {}]) {
      assert.throws(
        () =>
          parseAddonManifest(
            makeBaseManifest({
              configSchema: [{ key: 'k', type: 'string', label: 'K', required: badReq }],
            })
          ),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
      );
    }

    // Non-primitive / non-finite / NUL-containing configSchema[].default
    for (const badDefault of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, null, {}, [], 'bad\0val']) {
      assert.throws(
        () =>
          parseAddonManifest(
            makeBaseManifest({
              configSchema: [{ key: 'k', type: 'string', label: 'K', default: badDefault }],
            })
          ),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
      );
    }
  });
});

function _typeContractChecks(): void {
  const nativeRuntime: AddonTaskRuntime = 'native';
  const nodeRuntime: AddonTaskRuntime = 'node';

  const validNativeTaskVariant: TaskVariantAsset = {
    downloadUrl: 'https://example.com/a.zip',
    sha256: VALID_SHA,
    entryPoint: 'bin/tool.exe',
    runtime: nativeRuntime,
  };
  const validNodeTaskVariant: TaskVariantAsset = {
    downloadUrl: 'https://example.com/b.zip',
    sha256: VALID_SHA,
    entryPoint: 'dist/cli.mjs',
    runtime: nodeRuntime,
  };

  // @ts-expect-error TaskVariantAsset.runtime is readonly
  validNodeTaskVariant.runtime = 'native';

  const invalidRuntimeTaskVariant: TaskVariantAsset = {
    downloadUrl: 'https://example.com/c.zip',
    sha256: VALID_SHA,
    entryPoint: 'script.py',
    // @ts-expect-error runtime must be 'native' | 'node'
    runtime: 'python',
  };

  // Epic 37: runtime is an optional capability field on AddonVariantAsset
  const validBaseVariantWithRuntime: AddonVariantAsset = {
    downloadUrl: 'https://example.com/d.zip',
    sha256: VALID_SHA,
    runtime: 'node',
  };
  const validShimVariantWithRuntime: ShimVariantAsset = {
    downloadUrl: 'https://example.com/e.zip',
    sha256: VALID_SHA,
    shimFiles: ['a.dll'],
    runtime: 'native',
  };
  const validCompanionVariantWithRuntime: CompanionVariantAsset = {
    downloadUrl: 'https://example.com/f.zip',
    sha256: VALID_SHA,
    entryPoint: 'helper.exe',
    runtime: 'native',
  };
  const validCompositeVariantWithRuntime: CompositeVariantAsset = {
    downloadUrl: 'https://example.com/g.zip',
    sha256: VALID_SHA,
    shimFiles: ['a.dll'],
    runtime: 'node',
  };

  void [
    validNativeTaskVariant,
    validNodeTaskVariant,
    invalidRuntimeTaskVariant,
    validBaseVariantWithRuntime,
    validShimVariantWithRuntime,
    validCompanionVariantWithRuntime,
    validCompositeVariantWithRuntime,
  ];
}
void _typeContractChecks;

function makeCapabilityManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const base = makeBaseManifest({
    strategy: undefined,
    shimFiles: undefined,
    ...overrides,
  });
  if (!('strategy' in overrides)) {
    delete base.strategy;
  }
  if (!('shimFiles' in overrides)) {
    delete base.shimFiles;
  }
  return base;
}

describe('Epic 37 capability-based manifests, itemsSchema, directorySwap, pinnedActions, and policies', () => {
  it('parses strategy-free capability manifests combining actions, runtime: node, itemsSchema, directorySwap, pinnedActions, and cleanOnExitDefault', () => {
    const manifest = parseAddonManifest(
      makeCapabilityManifest({
        id: 'rpgm-pretranslator-v2',
        entryPoint: 'dist/cli.mjs',
        runtime: 'node',
        cleanOnExitDefault: false,
        launchArgs: ['--enable-hooks'],
        launchEnv: { TEST_ENV: '1' },
        configSchema: [
          {
            key: 'activePack',
            type: 'select',
            label: 'Active Translation Pack',
          },
          {
            key: 'mode',
            type: 'select',
            label: 'Mode',
            options: ['fast', 'accurate'],
          },
        ],
        itemsSchema: [
          {
            id: 'translations',
            label: 'Translations',
            kind: 'directory-pattern',
            root: 'gameDir',
            patterns: ['data.item-*'],
            descriptorFile: '.yumeshelf-item.json',
            selectableAs: 'activePack',
          },
          {
            id: 'cache',
            label: 'Translation Cache',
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
          selectionSettingKey: 'activePack',
          targetCandidates: ['www/data', 'data'],
          backupSuffix: '.yumeshelf-orig',
        },
        actions: [
          { id: 'translate', label: 'Translate', argsTemplate: ['translate', '{{gameDir}}'] },
          { id: 'clear-cache', label: 'Clear Cache', argsTemplate: ['clear'] },
        ],
        pinnedActions: ['translate', 'actions_tab'],
      })
    );

    assert.equal(manifest.strategy, undefined);
    assert.equal(manifest.cleanOnExitDefault, false);
    assert.equal(manifest.itemsSchema?.length, 3);
    assert.equal(manifest.directorySwap?.itemCategoryId, 'translations');
    assert.deepEqual(manifest.pinnedActions, ['translate', 'actions_tab']);
    assert.equal(manifest.variants?.[0].runtime, 'node');
    assert.equal(manifest.actions?.length, 2);
    assert.deepEqual(manifest.launchArgs, ['--enable-hooks']);
    assert.deepEqual(manifest.launchEnv, { TEST_ENV: '1' });
  });

  it('rejects manifests with zero execution capabilities', () => {
    assert.throws(
      () => parseAddonManifest(makeCapabilityManifest({ downloadUrl: undefined, sha256: undefined })),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    assert.throws(
      () =>
        parseAddonManifest(
          makeCapabilityManifest({
            launchEnv: {},
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
  });

  it('preserves cross-strategy capability fields on legacy strategy-bearing manifests', () => {
    const legacy = parseAddonManifest(
      makeBaseManifest({
        strategy: 'shim',
        shimFiles: ['winhttp.dll'],
        launchArgs: ['--compat'],
        launchEnv: { FOO: 'bar' },
        cleanOnExitDefault: true,
        actions: [{ id: 'verify', label: 'Verify', argsTemplate: ['--verify'] }],
        pinnedActions: ['verify'],
      })
    );
    assert.equal(legacy.strategy, 'shim');
    assert.deepEqual(legacy.launchArgs, ['--compat']);
    assert.deepEqual(legacy.launchEnv, { FOO: 'bar' });
    assert.equal(legacy.cleanOnExitDefault, true);
    assert.equal(legacy.actions?.length, 1);
    assert.deepEqual(legacy.pinnedActions, ['verify']);
  });

  it('enforces hardened assertPlainObject and assertNoPrototypePollution guards', () => {
    class CustomManifest {}
    assert.throws(
      () => parseAddonManifest(Object.assign(new CustomManifest(), makeCapabilityManifest({ launchArgs: ['--x'] }))),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    assert.throws(
      () => parseAddonManifest(Object.assign(Object.create({ inherited: true }), makeCapabilityManifest({ launchArgs: ['--x'] }))),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );

    const withObjSym = makeCapabilityManifest({ launchArgs: ['--x'] });
    (withObjSym as Record<symbol, unknown>)[Symbol('bad')] = 1;
    assert.throws(
      () => parseAddonManifest(withObjSym),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );

    const arrWithSym = ['--x'] as string[] & Record<symbol, unknown>;
    arrWithSym[Symbol('arrBad')] = 1;
    assert.throws(
      () => parseAddonManifest(makeCapabilityManifest({ launchArgs: arrWithSym })),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );

    for (const badKey of ['__proto__', 'constructor', 'prototype']) {
      const obj = makeCapabilityManifest({ launchArgs: ['--x'] });
      Object.defineProperty(obj, badKey, { value: { polluted: true }, enumerable: false });
      assert.throws(
        () => parseAddonManifest(obj),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID',
        `Expected non-enumerable key "${badKey}" to be rejected`
      );
    }

    // Malformed non-object directorySwap values
    for (const badSwap of [null, [], 'swap', 42, true]) {
      assert.throws(
        () => parseAddonManifest(makeCapabilityManifest({ launchArgs: ['--x'], directorySwap: badSwap })),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
      );
    }
  });

  it('validates isReservedHostArtifact across host filenames, suffixes, and options', () => {
    assert.equal(isReservedHostArtifact('.yumeshelf-session.json'), true);
    assert.equal(isReservedHostArtifact('.YUMESHELF-SESSION.JSON'), true);
    assert.equal(isReservedHostArtifact('.yumeshelf-session.json.corrupt.12345'), true);
    assert.equal(isReservedHostArtifact('.yumeshelf-item.json'), true);
    assert.equal(isReservedHostArtifact('.yumeshelf-item.json', { allowDefaultDescriptorFile: true }), false);
    assert.equal(isReservedHostArtifact('winhttp.dll.yumeshelf-bak'), true);
    assert.equal(isReservedHostArtifact('www/data.yumeshelf-orig'), true);
    assert.equal(isReservedHostArtifact('www/data.custom-orig', { backupSuffix: '.custom-orig' }), true);
    assert.equal(isReservedHostArtifact('sub/meta.json', { descriptorFile: 'meta.json' }), true);
    assert.equal(isReservedHostArtifact('data.item-en'), false);
  });

  it('validates itemsSchema kinds, patterns, descriptorFile, reserved collisions, and cross-field overlaps', () => {
    const baseValid = (overrides: Record<string, unknown>) =>
      makeCapabilityManifest({
        launchArgs: ['--flag'],
        ...overrides,
      });

    // Reject bare *, **, traversal, backslash, colon, trailing space, reserved Windows device
    const badPatterns = ['*', '**', 'foo/*/bar', 'foo\\bar-*', 'C:foo-*', '../foo-*', 'CON-*', 'data.yumeshelf-*', '.yumeshelf-session.*', '.yumeshelf-session.json'];
    for (const bad of badPatterns) {
      if (bad === 'CON-*') continue; // only exact segment stem CON is reserved
      if (bad === 'data.yumeshelf-*') {
        assert.throws(
          () =>
            parseAddonManifest(
              baseValid({
                configSchema: [{ key: 'active', type: 'select', label: 'Active' }],
                itemsSchema: [
                  { id: 'packs', label: 'Packs', kind: 'directory-pattern', root: 'gameDir', patterns: [bad], selectableAs: 'active' },
                ],
                directorySwap: { itemCategoryId: 'packs', selectionSettingKey: 'active', targetCandidates: ['data'] },
              })
            ),
          (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID',
          `Expected pattern "${bad}" to be rejected against data.yumeshelf-orig`
        );
        continue;
      }
      assert.throws(
        () =>
          parseAddonManifest(
            baseValid({
              itemsSchema: [{ id: 'packs', label: 'Packs', kind: 'directory-pattern', root: 'gameDir', patterns: [bad] }],
            })
          ),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID',
        `Expected pattern "${bad}" to be rejected`
      );
    }

    // Reject winhttp.dll.yumeshelf-* against winhttp.dll.yumeshelf-bak and cross-directory mods-* vs mods-core/winhttp.dll
    assert.throws(
      () =>
        parseAddonManifest(
          baseValid({
            shimFiles: ['winhttp.dll'],
            itemsSchema: [{ id: 'packs', label: 'Packs', kind: 'directory-pattern', root: 'gameDir', patterns: ['winhttp.dll.yumeshelf-*'] }],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    assert.throws(
      () =>
        parseAddonManifest(
          baseValid({
            shimFiles: ['mods-core/winhttp.dll'],
            itemsSchema: [{ id: 'mods', label: 'Mods', kind: 'directory-pattern', root: 'gameDir', patterns: ['mods-*'] }],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );

    // Reject path category overlapping shimFiles/shimTemplates/directorySwap bidirectionally
    assert.throws(
      () =>
        parseAddonManifest(
          baseValid({
            shimFiles: ['BepInEx/plugins/tool.dll'],
            itemsSchema: [{ id: 'cache', label: 'Cache', kind: 'path', root: 'gameDir', paths: ['BepInEx/plugins'] }],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    assert.throws(
      () =>
        parseAddonManifest(
          baseValid({
            shimFiles: ['BepInEx'],
            itemsSchema: [{ id: 'cache', label: 'Cache', kind: 'path', root: 'gameDir', paths: ['BepInEx/Translation'] }],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );

    // Reject bad descriptorFile values
    for (const badDesc of ['a/b.json', 'a\\b.json', 'CON', '.yumeshelf-session.json', '.yumeshelf-session.json.corrupt.1', 'foo.yumeshelf-bak', 'foo.yumeshelf-orig', 'meta.']) {
      assert.throws(
        () =>
          parseAddonManifest(
            baseValid({
              itemsSchema: [{ id: 'packs', label: 'Packs', kind: 'directory-pattern', root: 'gameDir', patterns: ['data.item-*'], descriptorFile: badDesc }],
            })
          ),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID',
        `Expected descriptorFile "${badDesc}" to be rejected`
      );
    }

    // Reject deployed-shims with root: 'addonDataDir'
    assert.throws(
      () =>
        parseAddonManifest(
          baseValid({
            itemsSchema: [{ id: 'shims', label: 'Shims', kind: 'deployed-shims', root: 'addonDataDir' }],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );

    // Reject unbound select configSchema field without options
    assert.throws(
      () =>
        parseAddonManifest(
          baseValid({
            configSchema: [{ key: 'mode', type: 'select', label: 'Mode' }],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );

    // Reject dangling selectableAs when configSchema or directorySwap is omitted
    assert.throws(
      () =>
        parseAddonManifest(
          baseValid({
            itemsSchema: [{ id: 'packs', label: 'Packs', kind: 'directory-pattern', root: 'gameDir', patterns: ['data.item-*'], selectableAs: 'missing' }],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );

    // Reject non-select configSchema field referenced by selectableAs
    assert.throws(
      () =>
        parseAddonManifest(
          baseValid({
            configSchema: [{ key: 'active', type: 'string', label: 'Active' }],
            itemsSchema: [{ id: 'packs', label: 'Packs', kind: 'directory-pattern', root: 'gameDir', patterns: ['data.item-*'], selectableAs: 'active' }],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );

    // Reject duplicate/overlapping targetCandidates and candidate overlapping shimFiles
    assert.throws(
      () =>
        parseAddonManifest(
          baseValid({
            configSchema: [{ key: 'active', type: 'select', label: 'Active' }],
            itemsSchema: [{ id: 'packs', label: 'Packs', kind: 'directory-pattern', root: 'gameDir', patterns: ['data.item-*'], selectableAs: 'active' }],
            directorySwap: { itemCategoryId: 'packs', selectionSettingKey: 'active', targetCandidates: ['www/data', 'www/data/sub'] },
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    assert.throws(
      () =>
        parseAddonManifest(
          baseValid({
            shimFiles: ['data/winhttp.dll'],
            configSchema: [{ key: 'active', type: 'select', label: 'Active' }],
            itemsSchema: [{ id: 'packs', label: 'Packs', kind: 'directory-pattern', root: 'gameDir', patterns: ['data.item-*'], selectableAs: 'active' }],
            directorySwap: { itemCategoryId: 'packs', selectionSettingKey: 'active', targetCandidates: ['data'] },
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );

    // Reject invalid backupSuffix
    assert.throws(
      () =>
        parseAddonManifest(
          baseValid({
            configSchema: [{ key: 'active', type: 'select', label: 'Active' }],
            itemsSchema: [{ id: 'packs', label: 'Packs', kind: 'directory-pattern', root: 'gameDir', patterns: ['data.item-*'], selectableAs: 'active' }],
            directorySwap: { itemCategoryId: 'packs', selectionSettingKey: 'active', targetCandidates: ['data'], backupSuffix: 'no-dot' },
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
  });

  it('validates pinnedActions and reserves action.id === "actions_tab"', () => {
    assert.throws(
      () =>
        parseAddonManifest(
          makeCapabilityManifest({
            actions: [{ id: 'actions_tab', label: 'Bad', argsTemplate: [] }],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    assert.throws(
      () =>
        parseAddonManifest(
          makeCapabilityManifest({
            launchArgs: ['--flag'],
            pinnedActions: ['actions_tab'],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    assert.throws(
      () =>
        parseAddonManifest(
          makeCapabilityManifest({
            actions: [{ id: 'run', label: 'Run', argsTemplate: [] }],
            pinnedActions: ['run', 'run'],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
    assert.throws(
      () =>
        parseAddonManifest(
          makeCapabilityManifest({
            actions: [{ id: 'run', label: 'Run', argsTemplate: [] }],
            pinnedActions: ['unknown'],
          })
        ),
      (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID'
    );
  });

  it('derives capabilities and pinned menu entries purely from capabilities with anti-ghost-pin invariant', () => {
    // Actions-only CLI with entryPoint and no companionArgs -> hasCompanion === false, anti-ghost-pin
    const actionOnly = parseAddonManifest(
      makeCapabilityManifest({
        entryPoint: 'dist/cli.mjs',
        runtime: 'node',
        actions: [{ id: 'scan', label: 'Scan', argsTemplate: ['scan'] }],
      })
    );
    assert.equal(isCompanionVariantEligible(actionOnly, actionOnly.variants?.[0]), false);
    assert.deepEqual(resolveAddonCapabilities(actionOnly), {
      hasLaunchBehavior: false,
      hasCompanion: false,
      hasActions: true,
      hasItems: false,
      hasFileDeployment: false,
    });
    assert.deepEqual(resolvePinnedMenuEntries(actionOnly), [{ kind: 'open-actions-tab' }]);

    // Hybrid actions + companionArgs -> hasCompanion === true, hasLaunchBehavior === true
    const hybrid = parseAddonManifest(
      makeCapabilityManifest({
        entryPoint: 'dist/cli.mjs',
        runtime: 'node',
        companionArgs: ['--watch'],
        actions: [{ id: 'scan', label: 'Scan', argsTemplate: ['scan'] }],
        pinnedActions: ['scan', 'actions_tab'],
      })
    );
    assert.equal(isCompanionVariantEligible(hybrid, hybrid.variants?.[0]), true);
    assert.equal(resolveAddonCapabilities(hybrid).hasCompanion, true);
    assert.equal(resolveAddonCapabilities(hybrid).hasLaunchBehavior, true);
    assert.deepEqual(
      resolvePinnedMenuEntries(hybrid).map((e) => e.kind),
      ['toggle', 'action', 'open-actions-tab']
    );

    // Empty launchEnv: {} without launchArgs -> hasLaunchBehavior === false
    const emptyEnvManifest = parseAddonManifest(
      makeCapabilityManifest({
        launchEnv: {},
        actions: [{ id: 'scan', label: 'Scan', argsTemplate: ['scan'] }],
      })
    );
    assert.equal(resolveAddonCapabilities(emptyEnvManifest).hasLaunchBehavior, false);

    // launchArgs + empty launchEnv -> hasLaunchBehavior === true
    const launchArgsAndEmptyEnv = parseAddonManifest(
      makeCapabilityManifest({
        launchArgs: ['--flag'],
        launchEnv: {},
      })
    );
    assert.equal(resolveAddonCapabilities(launchArgsAndEmptyEnv).hasLaunchBehavior, true);
    assert.deepEqual(resolvePinnedMenuEntries(launchArgsAndEmptyEnv), [{ kind: 'toggle' }]);
  });

  it('evaluates all truth-table combinations of resolveEffectiveCleanOnExit', () => {
    const overrides: readonly (GameAddonCleanOnExitOverride | undefined)[] = [undefined, 'inherit', true, false];
    const globals: readonly (AddonCleanOnExitGlobalMode | undefined)[] = [undefined, 'default', 'always', 'never'];
    const defaults: readonly (boolean | undefined)[] = [undefined, false, true];

    for (const perGame of overrides) {
      for (const globalMode of globals) {
        for (const manifestDefault of defaults) {
          const expected =
            perGame === true
              ? true
              : perGame === false
                ? false
                : globalMode === 'always'
                  ? true
                  : globalMode === 'never'
                    ? false
                    : manifestDefault === true;
          assert.equal(
            resolveEffectiveCleanOnExit(perGame, globalMode, manifestDefault),
            expected,
            `Mismatch for perGame=${String(perGame)}, global=${String(globalMode)}, default=${String(manifestDefault)}`
          );
        }
      }
    }
  });

  it('computes deterministic computeGameDirHash across win32, darwin, and linux', () => {
    // win32: case-insensitive, slash-normalized, trailing-separator stripped
    const w1 = computeGameDirHash('C:\\Games\\MyGame\\', 'win32');
    const w2 = computeGameDirHash('c:/games/mygame', 'win32');
    assert.equal(w1, w2);
    assert.match(w1, /^[a-f0-9]{64}$/);

    // darwin: case-insensitive, NFC-normalized
    const d1 = computeGameDirHash('/Users/Test/Café/', 'darwin');
    const d2 = computeGameDirHash('/users/test/Cafe\u0301', 'darwin');
    assert.equal(d1, d2);

    // linux: case-sensitive, trailing-separator stripped, NFC-normalized
    const l1 = computeGameDirHash('/home/user/Game/', 'linux');
    const l2 = computeGameDirHash('/home/user/Game', 'linux');
    const l3 = computeGameDirHash('/home/user/game', 'linux');
    assert.equal(l1, l2);
    assert.notEqual(l1, l3);
  });

  it('validates visibleWhen and optionLabels on configSchema and actions[].inputSchema and preserves legacy manifests', () => {
    const legacy = parseAddonManifest(
      makeCapabilityManifest({
        configSchema: [
          {
            key: 'mode',
            type: 'select',
            label: 'Mode',
            options: ['fast', 'deep'],
            default: 'fast',
          },
        ],
        actions: [
          {
            id: 'run',
            label: 'Run',
            argsTemplate: ['--mode', '{{mode}}'],
            inputSchema: [
              {
                key: 'target',
                type: 'string',
                label: 'Target',
              },
            ],
          },
        ],
      })
    );
    assert.equal(legacy.configSchema?.[0].visibleWhen, undefined);
    assert.equal(legacy.configSchema?.[0].optionLabels, undefined);
    assert.equal(legacy.actions?.[0].inputSchema?.[0].visibleWhen, undefined);
    assert.equal(legacy.actions?.[0].inputSchema?.[0].optionLabels, undefined);

    const valid = parseAddonManifest(
      makeCapabilityManifest({
        configSchema: [
          {
            key: 'mode',
            type: 'select',
            label: 'Mode',
            options: ['gtx', 'ollama', 'openai'],
            optionLabels: {
              gtx: 'Google GTX',
              ollama: 'Ollama (Local LLM)',
            },
            default: 'gtx',
          },
          {
            key: 'baseUrl',
            type: 'string',
            label: 'Base URL',
            visibleWhen: { field: 'mode', oneOf: ['ollama', 'openai'] },
          },
          {
            key: 'ollamaTag',
            type: 'string',
            label: 'Ollama Tag',
            visibleWhen: { field: 'mode', equals: 'ollama' },
          },
        ],
        actions: [
          {
            id: 'run',
            label: 'Run',
            argsTemplate: ['--mode', '{{mode}}'],
            inputSchema: [
              {
                key: 'provider',
                type: 'select',
                label: 'Provider',
                options: ['a', 'b'],
                optionLabels: { a: 'Alpha' },
                default: 'a',
              },
              {
                key: 'detail',
                type: 'string',
                label: 'Detail',
                visibleWhen: { field: 'provider', equals: 'b' },
              },
            ],
          },
        ],
      })
    );
    assert.deepEqual(valid.configSchema?.[0].optionLabels, {
      gtx: 'Google GTX',
      ollama: 'Ollama (Local LLM)',
    });
    assert.deepEqual(valid.configSchema?.[1].visibleWhen, {
      field: 'mode',
      oneOf: ['ollama', 'openai'],
    });
    assert.deepEqual(valid.actions?.[0].inputSchema?.[0].optionLabels, { a: 'Alpha' });
    assert.deepEqual(valid.actions?.[0].inputSchema?.[1].visibleWhen, {
      field: 'provider',
      equals: 'b',
    });

    const invalidCases: readonly { name: string; configSchema?: unknown; inputSchema?: unknown }[] = [
      {
        name: 'unknown visibleWhen.field',
        configSchema: [
          { key: 'a', type: 'string', label: 'A', visibleWhen: { field: 'missing', equals: 'x' } },
        ],
      },
      {
        name: 'self-referential visibleWhen',
        configSchema: [
          { key: 'a', type: 'string', label: 'A', visibleWhen: { field: 'a', equals: 'x' } },
        ],
      },
      {
        name: '2-node cycle in configSchema',
        configSchema: [
          { key: 'a', type: 'string', label: 'A', visibleWhen: { field: 'b', equals: 'x' } },
          { key: 'b', type: 'string', label: 'B', visibleWhen: { field: 'a', equals: 'y' } },
        ],
      },
      {
        name: '2-node cycle in inputSchema',
        inputSchema: [
          { key: 'a', type: 'string', label: 'A', visibleWhen: { field: 'b', equals: 'x' } },
          { key: 'b', type: 'string', label: 'B', visibleWhen: { field: 'a', equals: 'y' } },
        ],
      },
      {
        name: 'both equals and oneOf',
        configSchema: [
          { key: 'p', type: 'string', label: 'P' },
          { key: 'a', type: 'string', label: 'A', visibleWhen: { field: 'p', equals: 'x', oneOf: ['x'] } },
        ],
      },
      {
        name: 'neither equals nor oneOf',
        configSchema: [
          { key: 'p', type: 'string', label: 'P' },
          { key: 'a', type: 'string', label: 'A', visibleWhen: { field: 'p' } },
        ],
      },
      {
        name: 'empty oneOf',
        configSchema: [
          { key: 'p', type: 'string', label: 'P' },
          { key: 'a', type: 'string', label: 'A', visibleWhen: { field: 'p', oneOf: [] } },
        ],
      },
      {
        name: 'forbidden prototype key in visibleWhen.field',
        configSchema: [
          { key: 'a', type: 'string', label: 'A', visibleWhen: { field: 'constructor', equals: 'x' } },
        ],
      },
      {
        name: 'non-finite number in visibleWhen.equals',
        configSchema: [
          { key: 'p', type: 'number', label: 'P' },
          { key: 'a', type: 'string', label: 'A', visibleWhen: { field: 'p', equals: Number.NaN } },
        ],
      },
      {
        name: 'null byte in visibleWhen.equals',
        configSchema: [
          { key: 'p', type: 'string', label: 'P' },
          { key: 'a', type: 'string', label: 'A', visibleWhen: { field: 'p', equals: 'a\0b' } },
        ],
      },
      {
        name: 'non-finite default in actionInputSchema',
        inputSchema: [{ key: 'n', type: 'number', label: 'N', default: Number.POSITIVE_INFINITY }],
      },
      {
        name: 'null byte default in actionInputSchema',
        inputSchema: [{ key: 's', type: 'string', label: 'S', default: 'a\0b' }],
      },
      {
        name: 'non-plain-object optionLabels',
        configSchema: [
          { key: 'p', type: 'select', label: 'P', options: ['ollama'], optionLabels: ['Ollama'] },
        ],
      },
      {
        name: 'empty optionLabels value',
        configSchema: [
          { key: 'p', type: 'select', label: 'P', options: ['ollama'], optionLabels: { ollama: '' } },
        ],
      },
      {
        name: 'whitespace optionLabels value',
        configSchema: [
          { key: 'p', type: 'select', label: 'P', options: ['ollama'], optionLabels: { ollama: '   ' } },
        ],
      },
      {
        name: 'null byte optionLabels value',
        configSchema: [
          { key: 'p', type: 'select', label: 'P', options: ['ollama'], optionLabels: { ollama: 'a\0b' } },
        ],
      },
      {
        name: 'non-string optionLabels value',
        configSchema: [
          { key: 'p', type: 'select', label: 'P', options: ['ollama'], optionLabels: { ollama: 123 } },
        ],
      },
      {
        name: 'optionLabels key missing from static options',
        configSchema: [
          { key: 'p', type: 'select', label: 'P', options: ['ollama'], optionLabels: { unknown: 'Unknown' } },
        ],
      },
    ];

    for (const tc of invalidCases) {
      assert.throws(
        () =>
          parseAddonManifest(
            makeCapabilityManifest({
              ...(tc.configSchema !== undefined ? { configSchema: tc.configSchema } : {}),
              actions: [
                {
                  id: 'run',
                  label: 'Run',
                  argsTemplate: [],
                  ...(tc.inputSchema !== undefined ? { inputSchema: tc.inputSchema } : {}),
                },
              ],
            })
          ),
        (err: unknown) => isAddonError(err) && err.code === 'MANIFEST_INVALID',
        `Expected "${tc.name}" to fail with MANIFEST_INVALID`
      );
    }
  });
});
