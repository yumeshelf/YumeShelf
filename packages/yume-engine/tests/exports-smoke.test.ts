import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as esmExports from '../dist/index.js';
import type {
  IFileSystem,
  IWritableFileSystem,
  PlatformType,
  SaveEngineFamily,
} from '../dist/types.js';

const require = createRequire(import.meta.url);
const cjsExports = require('../dist/index.cjs') as Record<string, unknown>;
const cjsSavePatchExports = require('../dist/save-patch.cjs') as Record<string, unknown>;
const savePatchEsmUrl = new URL('../dist/save-patch.js', import.meta.url).href;
const typesEsmPath = fileURLToPath(new URL('../dist/types.js', import.meta.url));
const typesCjsPath = fileURLToPath(new URL('../dist/types.cjs', import.meta.url));

describe('@yumeshelf/engine dual-format export smoke', () => {
  const requiredFunctionExports = [
    'createNodeWritableFileSystem',
    'createAbortError',
    'throwIfCancelled',
    'recoverFromEs3KeyFailure',
    'sweepOrphanedTmpFiles',
    'formatSaveTooLargeCodecMessage',
    'SaveMappingLoader',
    'SaveWorkspaceEngine',
  ];

  it('exports all save-workspace symbols from ESM dist/index.js', () => {
    for (const name of requiredFunctionExports) {
      assert.equal(
        typeof (esmExports as Record<string, unknown>)[name],
        'function',
        `Expected ESM export ${name} to be a function`
      );
    }
  });

  it('exports all save-workspace symbols from CJS dist/index.cjs', () => {
    for (const name of requiredFunctionExports) {
      assert.equal(
        typeof cjsExports[name],
        'function',
        `Expected CJS export ${name} to be a function`
      );
    }
  });

  it('returns an IWritableFileSystem from createNodeWritableFileSystem in both ESM and CJS', () => {
    const esmFs = esmExports.createNodeWritableFileSystem();
    const cjsFs = (cjsExports.createNodeWritableFileSystem as typeof esmExports.createNodeWritableFileSystem)();
    for (const fsObj of [esmFs, cjsFs]) {
      for (const method of ['open', 'readFile', 'stat', 'readdir', 'exists', 'mkdir', 'copyFile', 'unlink', 'openWrite', 'rename', 'chmod', 'readdirWithTypes'] as const) {
        assert.equal(typeof fsObj[method], 'function', `Expected method ${method} on writable FS`);
      }
    }
  });

  const requiredSavePatchFunctions = [
    'parseAndResolveSavePatchPayload',
    'evaluateArithmeticExpression',
    'isImportantField',
    'isUnnamedField',
    'isEmptyField',
  ];

  it('exports all ./save-patch symbols from ESM dist/save-patch.js', async () => {
    const esmSavePatch = (await import(savePatchEsmUrl)) as Record<string, unknown>;
    for (const name of requiredSavePatchFunctions) {
      assert.equal(typeof esmSavePatch[name], 'function', `Expected ESM ./save-patch export ${name} to be a function`);
    }
    assert.equal(typeof esmSavePatch.YUMESHELF_SAVE_PATCHER_SKILL, 'string');
    assert.ok(esmSavePatch.IMPORTANT_VARIABLE_IDS instanceof Set);
    const evalFn = esmSavePatch.evaluateArithmeticExpression as (raw: string) => { ok: boolean; value?: number };
    assert.deepEqual(evalFn('2 + 3'), { ok: true, value: 5 });
  });

  it('exports all ./save-patch symbols from CJS dist/save-patch.cjs', () => {
    for (const name of requiredSavePatchFunctions) {
      assert.equal(typeof cjsSavePatchExports[name], 'function', `Expected CJS ./save-patch export ${name} to be a function`);
    }
    assert.equal(typeof cjsSavePatchExports.YUMESHELF_SAVE_PATCHER_SKILL, 'string');
    assert.ok(cjsSavePatchExports.IMPORTANT_VARIABLE_IDS instanceof Set);
    const evalFn = cjsSavePatchExports.evaluateArithmeticExpression as (raw: string) => { ok: boolean; value?: number };
    assert.deepEqual(evalFn('2 + 3'), { ok: true, value: 5 });
  });

  it('emits ./types ESM/CJS entrypoints and compiles type-only subpath imports', () => {
    assert.equal(existsSync(typesEsmPath), true, 'Expected dist/types.js to exist per exports["./types"]');
    assert.equal(existsSync(typesCjsPath), true, 'Expected dist/types.cjs to exist per exports["./types"]');

    const platform: PlatformType = 'windows';
    const family: SaveEngineFamily = 'rpg-maker';
    type WritableExtendsReadable = IWritableFileSystem extends IFileSystem ? true : false;
    const writableCheck: WritableExtendsReadable = true;
    assert.equal(platform, 'windows');
    assert.equal(family, 'rpg-maker');
    assert.equal(writableCheck, true);
  });
});
