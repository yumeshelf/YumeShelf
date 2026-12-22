import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const VALIDATOR_BUNDLE_URL = pathToFileURL(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'manifest-validator.mjs')
).href;

describe('@yumeshelf/addons dual-format exports smoke test', () => {
  it('exports core runtime symbols from both ESM and CJS builds with cross-realm isAddonError()', async () => {
    const esm = await import('../dist/index.js');
    const cjs = require('../dist/index.cjs') as typeof esm;

    const requiredExports = [
      'parseAddonManifest',
      'AddonError',
      'ShimFileCollisionError',
      'isAddonError',
      'InMemoryAddonFileSystem',
      'NodeAddonFileSystem',
      'SSRFValidator',
      'safeFetch',
      'AddonRegistryClient',
      'InstalledAddonStore',
      'ZipExtractor',
      'AddonInstaller',
      'LocalArchiveImporter',
      'resolveContainedAddonDataPath',
      'AddonLifecycleEngine',
      'CompanionSupervisor',
      'TaskRunnerService',
      'interpolateTaskArgs',
      'validateTaskActionInputs',
      'LineBufferedProgressParser',
      'redactSecretValues',
      'createSecretRedactor',
      'isBlockedCredentialEnvVar',
      'validateExternalExecutablePath',
      'planAddonUpdates',
      'executePlannedAddonUpdates',
      'SentRequestsStore',
      'validateHttpOrHttpsUrl',
      'buildGitHubSearchIssueUrl',
      'buildGitHubDraftIssueUrl',
      'AddonDocFetcher',
      'normalizeGameDirPath',
      'computeGameDirHash',
      'isReservedHostArtifact',
      'resolveEffectiveCleanOnExit',
      'isAddonFieldVisible',
      'isCompanionVariantEligible',
      'resolveAddonCapabilities',
      'resolvePinnedMenuEntries',
      'resolveDefaultAddonDataDir',
      'AddonCatalogCoordinator',
      'AddonSessionCoordinator',
    ] as const;

    for (const key of requiredExports) {
      assert.equal(typeof esm[key], 'function', `ESM missing export ${key}`);
      assert.equal(typeof cjs[key], 'function', `CJS missing export ${key}`);
    }

    assert.equal(esm.DEFAULT_FETCH_TIMEOUT_MS, 30_000);
    assert.equal(cjs.DEFAULT_FETCH_TIMEOUT_MS, 30_000);
    assert.equal(esm.DEFAULT_GRACEFUL_SHUTDOWN_TIMEOUT_MS, 5_000);
    assert.equal(cjs.DEFAULT_GRACEFUL_SHUTDOWN_TIMEOUT_MS, 5_000);
    assert.equal(esm.DEFAULT_LOCAL_MAX_UNCOMPRESSED_BYTES, 16 * 1024 ** 3);
    assert.equal(cjs.DEFAULT_LOCAL_MAX_UNCOMPRESSED_BYTES, 16 * 1024 ** 3);
    assert.equal(esm.DEFAULT_MAX_ENTRY_BUFFER_BYTES, 16 * 1024 * 1024);
    assert.equal(cjs.DEFAULT_MAX_ENTRY_BUFFER_BYTES, 16 * 1024 * 1024);
    assert.equal(esm.SENT_REQUESTS_SCHEMA_VERSION, 1);
    assert.equal(cjs.SENT_REQUESTS_SCHEMA_VERSION, 1);
    assert.equal(esm.MAX_ADDON_DOC_BYTES, 1_048_576);
    assert.equal(cjs.MAX_ADDON_DOC_BYTES, 1_048_576);
    assert.equal(esm.MAX_AUTO_UPDATE_CONCURRENCY, 3);
    assert.equal(cjs.MAX_AUTO_UPDATE_CONCURRENCY, 3);
    assert.equal(esm.MAX_RECOVERY_CONCURRENCY, 16);
    assert.equal(cjs.MAX_RECOVERY_CONCURRENCY, 16);
    assert.equal(esm.MIGRATED_AUTO_INSTALL_ALLOWLIST instanceof Set, true);
    assert.equal(cjs.MIGRATED_AUTO_INSTALL_ALLOWLIST instanceof Set, true);
    assert.equal(esm.MIGRATED_AUTO_INSTALL_ALLOWLIST.has('background-chromium'), true);
    assert.equal(cjs.MIGRATED_AUTO_INSTALL_ALLOWLIST.has('xunity-autotranslator'), true);

    const cjsErr = new cjs.AddonError('MANIFEST_INVALID', 'x');
    const esmCollision = new esm.ShimFileCollisionError(['a', 'b'], 'foo.dll');

    assert.equal(esm.isAddonError(cjsErr), true);
    assert.equal(cjs.isAddonError(esmCollision), true);
    assert.equal(esm.isAddonError(new Error('plain')), false);
    assert.equal(cjs.isAddonError(null), false);

    // Subpath export: @yumeshelf/addons/capabilities
    const capEsm = await import('../dist/capabilities.js');
    const capCjs = require('../dist/capabilities.cjs') as typeof capEsm;
    const capExports = [
      'resolveEffectiveCleanOnExit',
      'isAddonFieldVisible',
      'isCompanionVariantEligible',
      'resolveAddonCapabilities',
      'resolvePinnedMenuEntries',
    ] as const;
    for (const key of capExports) {
      assert.equal(typeof capEsm[key], 'function', `capabilities ESM missing export ${key}`);
      assert.equal(typeof capCjs[key], 'function', `capabilities CJS missing export ${key}`);
    }

    // Standalone validator bundle: @yumeshelf/addons/manifest-validator
    const validatorEsm = (await import(VALIDATOR_BUNDLE_URL)) as Record<string, unknown>;
    assert.deepEqual(Object.keys(validatorEsm).sort(), ['AddonError', 'parseAddonManifest']);
    assert.equal(typeof validatorEsm.parseAddonManifest, 'function');
    assert.equal(typeof validatorEsm.AddonError, 'function');
  });
});
