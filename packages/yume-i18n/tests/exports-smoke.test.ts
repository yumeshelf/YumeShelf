import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

const EXPECTED_ROOT_EXPORTS: ReadonlyArray<readonly [string, string]> = [
  ['I18nError', 'function'],
  ['NOOP_LOGGER', 'object'],
  ['parseLanguageCode', 'function'],
  ['normalizeLanguageCode', 'function'],
  ['matchLocaleCandidate', 'function'],
  ['mergeLocaleStrings', 'function'],
  ['resolveLocaleStringsFromState', 'function'],
  ['compareVersions', 'function'],
  ['LanguagePackManager', 'function'],
  ['InMemoryI18nFileSystem', 'function'],
  ['MAX_LANGUAGE_CODE_LENGTH', 'number'],
  ['MAX_NORMALIZED_LOCALE_DISPLAY_LENGTH', 'number'],
];

const NODE_BUILTIN_SPECIFIER_RE =
  /(?:\bfrom\s+['"]|\bimport\s*\(\s*['"]|\brequire\s*\(\s*['"])(?:node:|(?:fs|path|crypto|os|util|stream|buffer|module|events)(?:\/|['"]))/;

describe('@yumeshelf/i18n exports smoke & browser purity', () => {
  it('exposes identical root exports in ESM and CJS with cross-format I18nError instanceof', async () => {
    const esmMod = (await import('../dist/index.js')) as Record<string, unknown>;
    const cjsMod = require('../dist/index.cjs') as Record<string, unknown>;

    for (const [label, mod] of [
      ['ESM', esmMod],
      ['CJS', cjsMod],
    ] as const) {
      for (const [exportName, expectedType] of EXPECTED_ROOT_EXPORTS) {
        assert.equal(
          typeof mod[exportName],
          expectedType,
          `${label} root export "${exportName}" must be typeof ${expectedType}`
        );
      }
      assert.equal(
        'NodeI18nFileSystem' in mod,
        false,
        `${label} root export must not expose NodeI18nFileSystem`
      );
      const cmp = mod.compareVersions as (a: string, b: string) => number;
      assert.equal(cmp('1.3', '1.3.0'), 0, `${label} compareVersions('1.3', '1.3.0') must equal 0`);
    }

    const esmParse = esmMod.parseLanguageCode as (raw: unknown) => string;
    const cjsParse = cjsMod.parseLanguageCode as (raw: unknown) => string;
    const EsmI18nError = esmMod.I18nError as new (...args: unknown[]) => Error & { code: string };
    const CjsI18nError = cjsMod.I18nError as new (...args: unknown[]) => Error & { code: string };

    let esmErr: unknown;
    try {
      esmParse('../evil');
    } catch (err: unknown) {
      esmErr = err;
    }
    assert.ok(esmErr instanceof EsmI18nError);
    assert.equal(esmErr.name, 'I18nError');
    assert.equal(esmErr.code, 'INVALID_LANGUAGE_CODE');
    assert.ok(esmErr instanceof CjsI18nError);

    let cjsErr: unknown;
    try {
      cjsParse('../evil');
    } catch (err: unknown) {
      cjsErr = err;
    }
    assert.ok(cjsErr instanceof CjsI18nError);
    assert.equal(cjsErr.name, 'I18nError');
    assert.equal(cjsErr.code, 'INVALID_LANGUAGE_CODE');
    assert.ok(cjsErr instanceof EsmI18nError);
  });

  it('exports instantiable NodeI18nFileSystem from both ESM and CJS ./node subpath', async () => {
    const esmNode = (await import('../dist/node.js')) as Record<string, unknown>;
    const cjsNode = require('../dist/node.cjs') as Record<string, unknown>;

    assert.equal(typeof esmNode.NodeI18nFileSystem, 'function');
    assert.equal(typeof cjsNode.NodeI18nFileSystem, 'function');

    const EsmFs = esmNode.NodeI18nFileSystem as new () => object;
    const CjsFs = cjsNode.NodeI18nFileSystem as new () => object;
    assert.ok(new EsmFs());
    assert.ok(new CjsFs());
  });

  it('contains zero node:* or bare Node built-in imports in dist/index.js and dist/index.cjs', () => {
    for (const relPath of ['../dist/index.js', '../dist/index.cjs'] as const) {
      const absPath = fileURLToPath(new URL(relPath, import.meta.url));
      const source = fs.readFileSync(absPath, 'utf8');
      assert.equal(
        NODE_BUILTIN_SPECIFIER_RE.test(source),
        false,
        `${relPath} must not import node:* or bare Node built-in modules`
      );
    }
  });
});
