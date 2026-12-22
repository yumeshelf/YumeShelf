import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = path.join(PACKAGE_ROOT, 'dist', 'manifest-validator.mjs');

const VALID_SHA256 = 'a'.repeat(64);

function makeStrategyFreeCapabilityManifest(overrides: Record<string, unknown> = {}) {
  return {
    manifestVersion: 1,
    id: 'capability-bundle-addon',
    name: 'Capability Bundle Add-on',
    version: '2.0.0',
    author: 'loerei',
    repositoryUrl: 'https://github.com/yumeshelf/addon-capability',
    description: 'Strategy-free capability manifest for validator bundle testing.',
    category: 'translation',
    engineCompatibility: ['RPGM'],
    cleanOnExitDefault: false,
    pinnedActions: ['actions_tab'],
    configSchema: [
      {
        key: 'activeLanguage',
        type: 'select',
        label: 'Active Language',
        defaultValue: 'orig',
        options: ['orig'],
      },
    ],
    variants: [
      {
        downloadUrl: 'https://github.com/yumeshelf/addon-capability/releases/download/v2.0.0/pkg.zip',
        sha256: VALID_SHA256,
        entryPoint: 'index.mjs',
      },
    ],
    actions: [
      {
        id: 'translate',
        label: 'Translate',
        runtime: 'node',
        argsTemplate: ['--input', '{{gameDir}}'],
      },
    ],
    itemsSchema: [
      {
        id: 'translations',
        label: 'Translations',
        kind: 'directory-pattern',
        root: 'gameDir',
        patterns: ['www-*'],
        selectableAs: 'activeLanguage',
      },
    ],
    directorySwap: {
      itemCategoryId: 'translations',
      selectionSettingKey: 'activeLanguage',
      targetCandidates: ['www'],
      backupSuffix: '.yumeshelf-orig',
    },
    ...overrides,
  };
}

function makeLegacyV1Manifest(overrides: Record<string, unknown> = {}) {
  return {
    manifestVersion: 1,
    id: 'legacy-shim-addon',
    name: 'Legacy Shim Add-on',
    version: '1.0.0',
    author: 'loerei',
    repositoryUrl: 'https://github.com/yumeshelf/addon-legacy',
    description: 'Legacy v1 strategy manifest for validator bundle testing.',
    category: 'translation',
    engineCompatibility: ['Unity'],
    strategy: 'shim',
    variants: [
      {
        downloadUrl: 'https://github.com/yumeshelf/addon-legacy/releases/download/v1.0.0/pkg.zip',
        sha256: VALID_SHA256,
        shimFiles: ['winhttp.dll'],
      },
    ],
    ...overrides,
  };
}

describe('dist/manifest-validator.mjs standalone bundle', () => {
  it('exists and contains zero non-node: runtime import specifiers', () => {
    assert.equal(fs.existsSync(BUNDLE_PATH), true, 'dist/manifest-validator.mjs must exist after build');
    const source = fs.readFileSync(BUNDLE_PATH, 'utf8');

    const staticImportRe = /(?:^|\n)\s*(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
    const dynamicImportRe = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    const requireRe = /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

    const specifiers: string[] = [];
    for (const re of [staticImportRe, dynamicImportRe, requireRe]) {
      let match: RegExpExecArray | null;
      while ((match = re.exec(source)) !== null) {
        specifiers.push(match[1]);
      }
    }

    for (const spec of specifiers) {
      assert.equal(
        spec.startsWith('node:'),
        true,
        `Standalone validator bundle must only import node:* built-ins, found "${spec}"`
      );
    }
  });

  it('dynamically imports cleanly and exports only parseAddonManifest and AddonError', async () => {
    const mod = await import(pathToFileURL(BUNDLE_PATH).href);
    assert.deepEqual(Object.keys(mod).sort(), ['AddonError', 'parseAddonManifest']);
    assert.equal(typeof mod.parseAddonManifest, 'function');
    assert.equal(typeof mod.AddonError, 'function');
  });

  it('validates strategy-free capability manifests and legacy v1 strategy manifests', async () => {
    const { parseAddonManifest } = await import(pathToFileURL(BUNDLE_PATH).href);

    const v2 = parseAddonManifest(makeStrategyFreeCapabilityManifest(), { source: 'registry' });
    assert.equal(v2.id, 'capability-bundle-addon');
    assert.equal(v2.strategy, undefined);
    assert.equal(v2.cleanOnExitDefault, false);
    assert.deepEqual(v2.pinnedActions, ['actions_tab']);

    const v1 = parseAddonManifest(makeLegacyV1Manifest(), { source: 'registry' });
    assert.equal(v1.id, 'legacy-shim-addon');
    assert.equal(v1.strategy, 'shim');
  });

  it('rejects invalid manifests with AddonError MANIFEST_INVALID', async () => {
    const { parseAddonManifest, AddonError } = (await import(pathToFileURL(BUNDLE_PATH).href)) as {
      parseAddonManifest: (raw: unknown, opts?: { source?: string }) => unknown;
      AddonError: new (...args: never[]) => Error & { code: string };
    };

    assert.throws(
      () => parseAddonManifest(makeStrategyFreeCapabilityManifest({ pinnedActions: ['missing_id'] }), { source: 'registry' }),
      (err: unknown) => err instanceof AddonError && err.code === 'MANIFEST_INVALID'
    );

    assert.throws(
      () =>
        parseAddonManifest(
          {
            manifestVersion: 1,
            id: 'no-capabilities',
            name: 'No Capabilities',
            version: '1.0.0',
            author: 'loerei',
            description: 'Missing execution capabilities.',
            category: 'utility',
            engineCompatibility: ['Unity'],
          },
          { source: 'registry' }
        ),
      (err: unknown) => err instanceof AddonError && err.code === 'MANIFEST_INVALID'
    );
  });

  it('retains visibleWhen and optionLabels through dist/manifest-validator.mjs', async () => {
    const { parseAddonManifest } = await import(pathToFileURL(BUNDLE_PATH).href);
    const parsed = parseAddonManifest(
      makeStrategyFreeCapabilityManifest({
        configSchema: [
          {
            key: 'activeLanguage',
            type: 'select',
            label: 'Active Language',
            defaultValue: 'orig',
            options: ['orig'],
          },
          {
            key: 'mode',
            type: 'select',
            label: 'Mode',
            options: ['fast', 'ollama'],
            optionLabels: { fast: 'Fast Mode', ollama: 'Ollama (Local LLM)' },
            default: 'fast',
          },
          {
            key: 'endpoint',
            type: 'string',
            label: 'Endpoint',
            visibleWhen: { field: 'mode', equals: 'ollama' },
          },
        ],
        actions: [
          {
            id: 'translate',
            label: 'Translate',
            runtime: 'node',
            argsTemplate: ['--input', '{{gameDir}}'],
            inputSchema: [
              {
                key: 'provider',
                type: 'select',
                label: 'Provider',
                options: ['gtx', 'ollama', 'openai'],
                optionLabels: { ollama: 'Ollama (Local LLM)' },
                default: 'gtx',
              },
              {
                key: 'model',
                type: 'string',
                label: 'Model',
                visibleWhen: { field: 'provider', oneOf: ['ollama', 'openai'] },
              },
            ],
          },
        ],
      }),
      { source: 'registry' }
    );
    assert.deepEqual(parsed.configSchema[1].optionLabels, {
      fast: 'Fast Mode',
      ollama: 'Ollama (Local LLM)',
    });
    assert.deepEqual(parsed.configSchema[2].visibleWhen, {
      field: 'mode',
      equals: 'ollama',
    });
    assert.deepEqual(parsed.actions[0].inputSchema[0].optionLabels, {
      ollama: 'Ollama (Local LLM)',
    });
    assert.deepEqual(parsed.actions[0].inputSchema[1].visibleWhen, {
      field: 'provider',
      oneOf: ['ollama', 'openai'],
    });
  });
});
