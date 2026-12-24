import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { SaveFieldDto } from '../dist/types.d.ts';
import {
  YUMESHELF_SAVE_PATCHER_SKILL,
  parseAndResolveSavePatchPayload,
  evaluateArithmeticExpression,
  IMPORTANT_VARIABLE_IDS,
  isImportantField,
  isUnnamedField,
  isEmptyField,
  type ArithmeticEvalOptions,
  type ArithmeticEvalResult,
} from '@yumeshelf/engine/save-patch';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distDir = path.resolve(__dirname, '../dist');
const require = createRequire(import.meta.url);

function makeFieldsMap(fields: SaveFieldDto[]): ReadonlyMap<string, SaveFieldDto> {
  return new Map(fields.map((f) => [f.id, f]));
}

describe('@yumeshelf/engine/save-patch bundle & browser-safety contract', () => {
  it('exports matching runtime symbols from both ESM and CJS builds and emits index.d.ts', () => {
    const dtsPath = path.join(distDir, 'save-patch', 'index.d.ts');
    assert.equal(fs.existsSync(dtsPath), true, `Expected declaration file at ${dtsPath}`);

    const cjsMod = require('../dist/save-patch.cjs') as Record<string, unknown>;
    const expectedExports = [
      'YUMESHELF_SAVE_PATCHER_SKILL',
      'parseAndResolveSavePatchPayload',
      'evaluateArithmeticExpression',
      'IMPORTANT_VARIABLE_IDS',
      'isImportantField',
      'isUnnamedField',
      'isEmptyField',
    ];
    for (const name of expectedExports) {
      assert.ok(name in cjsMod, `CJS bundle missing export "${name}"`);
    }
    assert.equal(typeof cjsMod.parseAndResolveSavePatchPayload, 'function');
    assert.equal(typeof cjsMod.evaluateArithmeticExpression, 'function');
    assert.equal(typeof cjsMod.isImportantField, 'function');
    assert.equal(typeof cjsMod.isUnnamedField, 'function');
    assert.equal(typeof cjsMod.isEmptyField, 'function');
    assert.equal(typeof cjsMod.YUMESHELF_SAVE_PATCHER_SKILL, 'string');
    assert.equal(cjsMod.IMPORTANT_VARIABLE_IDS instanceof Set, true);
  });

  it('contains zero node: specifiers or Node builtin import/require calls in both ESM and CJS bundles', () => {
    const nodeBuiltinRe =
      /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"](?:node:[^'"]+|fs|path|os|crypto|child_process|util)(?:\/[^'"]*)?['"]/;

    for (const fileName of ['save-patch.js', 'save-patch.cjs']) {
      const content = fs.readFileSync(path.join(distDir, fileName), 'utf8');
      assert.equal(
        /['"]node:[^'"]+['"]/.test(content),
        false,
        `${fileName} must not contain node: specifiers`
      );
      assert.equal(
        nodeBuiltinRe.test(content),
        false,
        `${fileName} must not contain Node builtin imports or requires`
      );
    }
  });
});

describe('save-patch-dsl', () => {
  const sampleFields: SaveFieldDto[] = [
    { id: 'variables:1', tabId: 'variables', key: '1', label: 'Gold', value: 100, type: 'number' },
    { id: 'variables:2', tabId: 'variables', key: '2', label: 'Atk', value: 20, type: 'number' },
    { id: 'switches:5', tabId: 'switches', key: '5', label: 'Debug', value: false, type: 'boolean' },
    { id: 'actors:1.name', tabId: 'actors', key: '1.name', label: 'Name', value: 'Hero', type: 'string' },
    { id: 'meta:version', tabId: 'meta', key: 'version', label: 'Version', value: 1, type: 'number', readOnly: true },
    { id: 'section:my key', tabId: 'section', key: 'my key', label: 'Quoted Key', value: 5, type: 'number' },
  ];
  const fieldsMap = makeFieldsMap(sampleFields);

  it('includes essential contract sections in YUMESHELF_SAVE_PATCHER_SKILL', () => {
    assert.ok(YUMESHELF_SAVE_PATCHER_SKILL.includes('name: yumeshelf-save-patcher'));
    assert.ok(YUMESHELF_SAVE_PATCHER_SKILL.includes('`field.id`'));
    assert.ok(YUMESHELF_SAVE_PATCHER_SKILL.includes('# UNMATCHED:'));
  });

  it('parses Line DSL operators (=, +=, -=, *=, /=), comments, fenced code blocks, and quoted IDs/strings', () => {
    const payload = [
      '```dsl',
      '# top comment',
      'variables:1 += 500 // add gold',
      'variables:2 *= 3',
      'variables:2 -= 10',
      'variables:2 /= 2 # divide result',
      'switches:5 = true',
      'actors:1.name = "Luna #1 // Star"',
      '"section:my key" += 15',
      '```',
    ].join('\n');

    const res = parseAndResolveSavePatchPayload(payload, fieldsMap, {});
    assert.deepEqual(res, {
      ok: true,
      updates: [
        { id: 'variables:1', value: 600 },
        { id: 'variables:2', value: 25 },
        { id: 'switches:5', value: true },
        { id: 'actors:1.name', value: 'Luna #1 // Star' },
        { id: 'section:my key', value: 20 },
      ],
    });
  });

  it('accumulates relative number math from dirty modifiedFields baseline', () => {
    const res = parseAndResolveSavePatchPayload(
      'variables:1 += 250',
      fieldsMap,
      { 'variables:1': 1000 }
    );
    assert.deepEqual(res, {
      ok: true,
      updates: [{ id: 'variables:1', value: 1250 }],
    });
  });

  it('supports plain JSON object fallback with full type/readOnly validation', () => {
    const okRes = parseAndResolveSavePatchPayload(
      JSON.stringify({
        'variables:1': 9999,
        'switches:5': true,
        'actors:1.name': 'Aria',
      }),
      fieldsMap,
      {}
    );
    assert.deepEqual(okRes, {
      ok: true,
      updates: [
        { id: 'variables:1', value: 9999 },
        { id: 'switches:5', value: true },
        { id: 'actors:1.name', value: 'Aria' },
      ],
    });

    const errRes = parseAndResolveSavePatchPayload(
      JSON.stringify({
        'variables:1': 'not-a-number',
        'meta:version': 2,
        'unknown:99': 1,
      }),
      fieldsMap,
      {}
    );
    assert.equal(errRes.ok, false);
    if (!errRes.ok) {
      assert.equal(errRes.errors.length, 3);
    }
  });

  it('collects all line errors atomically without allowing partial valid lines through', () => {
    const payload = [
      'variables:1 = 500',
      'variables:missing = 10',
      'meta:version = 99',
      'switches:5 += true',
      'variables:2 /= 0',
      'actors:1.name = unquoted',
      '__proto__ = 1',
    ].join('\n');

    const res = parseAndResolveSavePatchPayload(payload, fieldsMap, {});
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.errors.length, 6);
      assert.equal(res.errors[0].line, 2);
      assert.ok(res.errors[0].message.includes('Unknown field ID'));
      assert.equal(res.errors[1].line, 3);
      assert.ok(res.errors[1].message.includes('read-only'));
      assert.equal(res.errors[2].line, 4);
      assert.ok(res.errors[2].message.includes('boolean'));
      assert.equal(res.errors[3].line, 5);
      assert.ok(res.errors[3].message.includes('Division by zero'));
      assert.equal(res.errors[4].line, 6);
      assert.ok(res.errors[4].message.includes('double-quoted'));
      assert.equal(res.errors[5].line, 7);
      assert.ok(res.errors[5].message.includes('Disallowed field key'));
    }
  });

  it('rejects empty or comment-only payloads', () => {
    const commentOnly = parseAndResolveSavePatchPayload('# UNMATCHED: weapon box', fieldsMap, {});
    assert.deepEqual(commentOnly, {
      ok: false,
      errors: [{ line: 1, message: 'No field updates found in payload.' }],
    });
  });

  it('atomically rejects raw JSON string literals with __proto__, dangerous segments, and C0/DEL control chars', () => {
    const mixedProto = parseAndResolveSavePatchPayload(
      '{"__proto__":{"polluted":true},"variables:1":999}',
      fieldsMap,
      {}
    );
    assert.equal(mixedProto.ok, false);
    if (!mixedProto.ok) {
      assert.ok(mixedProto.errors.some((e) => e.message.includes('Disallowed field key')));
    }
    assert.equal(({} as Record<string, unknown>).polluted, undefined);

    const standaloneProto = parseAndResolveSavePatchPayload('{"__proto__":1}', fieldsMap, {});
    assert.equal(standaloneProto.ok, false);
    if (!standaloneProto.ok) {
      assert.ok(standaloneProto.errors.some((e) => e.message.includes('Disallowed field key')));
    }

    const adversarialKeys = [
      'constructor',
      'prototype',
      'data:a.__proto__.b',
      'tab:a[constructor]',
      'tab:a\0b',
      'tab:a\rb',
      'tab:a\nb',
      'tab:a\tb',
      'tab:a\x01b',
      'tab:a\x1fb',
      'tab:a\x7fb',
    ];
    for (const badKey of adversarialKeys) {
      const jsonPayload = `{"${badKey.replace(/[\x00-\x1f\x7f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}":1}`;
      const jsonRes = parseAndResolveSavePatchPayload(jsonPayload, fieldsMap, {});
      assert.equal(jsonRes.ok, false, `Expected JSON fallback to reject ${JSON.stringify(badKey)}`);
      if (!jsonRes.ok) {
        assert.ok(
          jsonRes.errors.some((e) => e.message.includes('Disallowed field key')),
          `Expected Disallowed field key error for JSON key ${JSON.stringify(badKey)}, got ${JSON.stringify(jsonRes.errors)}`
        );
      }

      const dslRes = parseAndResolveSavePatchPayload(
        `${JSON.stringify(badKey)} = 1`,
        fieldsMap,
        {}
      );
      assert.equal(dslRes.ok, false, `Expected Line DSL to reject ${JSON.stringify(badKey)}`);
      if (!dslRes.ok) {
        assert.ok(
          dslRes.errors.some((e) => e.message.includes('Disallowed field key')),
          `Expected Disallowed field key error for DSL key ${JSON.stringify(badKey)}, got ${JSON.stringify(dslRes.errors)}`
        );
      }
    }
  });
});

describe('evaluateArithmeticExpression', () => {
  it('evaluates valid arithmetic expressions and normalizes empty/divide_by_zero/invalid', () => {
    assert.deepEqual(evaluateArithmeticExpression(''), { ok: false, reason: 'empty' });
    assert.deepEqual(evaluateArithmeticExpression('  -  '), { ok: false, reason: 'empty' });
    assert.deepEqual(evaluateArithmeticExpression('10 / 0'), { ok: false, reason: 'divide_by_zero' });
    assert.deepEqual(evaluateArithmeticExpression('-0'), { ok: true, value: 0 });
    assert.deepEqual(evaluateArithmeticExpression('(2 + 3) * 4 - 5 / 2'), { ok: true, value: 17.5 });
    assert.deepEqual(evaluateArithmeticExpression('1e3'), { ok: true, value: 1000 });
    assert.deepEqual(evaluateArithmeticExpression('abc'), { ok: false, reason: 'invalid' });
  });

  it('enforces maxInputLength=1024 before raw.trim() and before numeric-literal fast path', () => {
    const exact1024 = '0'.repeat(1024);
    const over1025 = '0'.repeat(1025);
    const padded1025 = `${' '.repeat(1024)}1`;

    assert.deepEqual(evaluateArithmeticExpression(exact1024), { ok: true, value: 0 });
    assert.deepEqual(evaluateArithmeticExpression(over1025), { ok: false, reason: 'invalid' });
    assert.deepEqual(evaluateArithmeticExpression(padded1025), { ok: false, reason: 'invalid' });
  });

  it('enforces maxDepth=64 by value across nested parens and unary chains while allowing 65 siblings', () => {
    const parens64 = `${'('.repeat(64)}1${')'.repeat(64)}`;
    const parens65 = `${'('.repeat(65)}1${')'.repeat(65)}`;
    const unary64 = `${'-'.repeat(64)}1`;
    const unary65 = `${'-'.repeat(65)}1`;
    const siblings65 = `(1)${'+(1)'.repeat(64)}`;

    assert.deepEqual(evaluateArithmeticExpression(parens64), { ok: true, value: 1 });
    assert.deepEqual(evaluateArithmeticExpression(parens65), { ok: false, reason: 'invalid' });
    assert.deepEqual(evaluateArithmeticExpression(unary64), { ok: true, value: 1 });
    assert.deepEqual(evaluateArithmeticExpression(unary65), { ok: false, reason: 'invalid' });
    assert.deepEqual(evaluateArithmeticExpression(siblings65), { ok: true, value: 65 });
  });

  it('normalizes custom ArithmeticEvalOptions overrides and satisfies the exported type', () => {
    const opts = { maxInputLength: 5, maxDepth: 2 } satisfies ArithmeticEvalOptions;
    const okResult: ArithmeticEvalResult = evaluateArithmeticExpression('1+2', opts);
    assert.deepEqual(okResult, { ok: true, value: 3 });
    assert.deepEqual(evaluateArithmeticExpression('1+2+3', opts), { ok: true, value: 6 });
    assert.deepEqual(evaluateArithmeticExpression('1+2+34', opts), { ok: false, reason: 'invalid' });
    assert.deepEqual(evaluateArithmeticExpression('(((1)))', opts), { ok: false, reason: 'invalid' });

    // Non-positive, non-finite, and fractional (< 1) overrides fall back to defaults (1024 / 64)
    const fallbackOpts = {
      maxInputLength: 0,
      maxDepth: 0.5,
    } satisfies ArithmeticEvalOptions;
    assert.deepEqual(evaluateArithmeticExpression('0'.repeat(1024), fallbackOpts), { ok: true, value: 0 });
    assert.deepEqual(evaluateArithmeticExpression('0'.repeat(1025), fallbackOpts), { ok: false, reason: 'invalid' });
    assert.deepEqual(
      evaluateArithmeticExpression(`${'('.repeat(64)}1${')'.repeat(64)}`, fallbackOpts),
      { ok: true, value: 1 }
    );
    assert.deepEqual(
      evaluateArithmeticExpression(`${'('.repeat(65)}1${')'.repeat(65)}`, fallbackOpts),
      { ok: false, reason: 'invalid' }
    );

    assert.deepEqual(
      evaluateArithmeticExpression('1+2', { maxInputLength: Number.NaN, maxDepth: Number.POSITIVE_INFINITY }),
      { ok: true, value: 3 }
    );
    assert.deepEqual(
      evaluateArithmeticExpression('1+2', { maxInputLength: -10, maxDepth: -5 }),
      { ok: true, value: 3 }
    );
  });
});

describe('field-classifiers', () => {
  it('classifies important, unnamed, and empty fields with pre-310 semantics', () => {
    assert.equal(IMPORTANT_VARIABLE_IDS.has(12), true);
    assert.equal(IMPORTANT_VARIABLE_IDS.has(999), false);

    assert.equal(
      isUnnamedField({ id: 'variables:5', tabId: 'variables', key: '5', label: 'Variable 5', value: 0, type: 'number' }),
      true
    );
    assert.equal(
      isUnnamedField({ id: 'variables:12', tabId: 'variables', key: '12', label: 'Day Counter', value: 0, type: 'number' }),
      false
    );
    assert.equal(
      isImportantField({ id: 'variables:15', tabId: 'variables', key: '15', label: 'Variable 15', value: 0, type: 'number' }),
      true
    );
    assert.equal(
      isImportantField({ id: 'switches:12', tabId: 'switches', key: '12', label: 'Switch 12', value: true, type: 'boolean' }),
      false
    );
    assert.equal(
      isEmptyField({ id: 'items:1', tabId: 'items', key: '1', label: 'Potion', value: 0, type: 'number' }),
      true
    );
    assert.equal(
      isEmptyField({ id: 'variables:2', tabId: 'variables', key: '2', label: 'Mana', value: 0, type: 'number' }),
      false
    );
    assert.equal(
      isEmptyField({ id: 'switches:1', tabId: 'switches', key: '1', label: 'Switch 1', value: false, type: 'boolean' }),
      true
    );
  });
});
