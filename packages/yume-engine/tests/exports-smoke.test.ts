import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as esmExports from '../dist/index.js';

const require = createRequire(import.meta.url);
const cjsExports = require('../dist/index.cjs') as Record<string, unknown>;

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
});
