import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as esmEngine from '../dist/index.js';
import {
  YumeEngine,
  SaveCodecError,
  JSON_SCHEMA_DIALECTS,
  FungusTypedVariablesDialect,
  GenericJsonDialect,
  resolveJsonSchemaDialect,
  applyGenericJsonDelta,
  toFungusFlowchartTabId,
  encodeFungusVariableKey,
  decodeFungusVariableKey,
  extractSaveSchema,
  applySaveUpdates,
  encodeSaveFile,
  decodeSaveFile,
  type JsonDialectExtractContext,
  type JsonSchemaDeltaEntry,
  type FungusVariableSlot,
  type FungusDecodedVariableKey,
  type EngineLogger,
  type UnityAesKeyDescriptor,
} from '../dist/index.js';

const require = createRequire(import.meta.url);
const cjsEngine = require('../dist/index.cjs') as typeof esmEngine;

// Non-executed compile-time Fungus codec contract checks enforced by `tsc --noEmit -p tsconfig.test.json`
const _assertFungusKeyContracts = (parts: FungusDecodedVariableKey): void => {
  const _slot = 'vector2Value~x' satisfies FungusVariableSlot;
  const _validParts = {
    containerProp: 'savedVariables',
    flowchart: 'Main',
    varKey: 'Love',
    occurrence: 0,
    slot: _slot,
  } satisfies FungusDecodedVariableKey;

  // @ts-expect-error: FungusDecodedVariableKey.containerProp is readonly
  parts.containerProp = 'mutated';
  // @ts-expect-error: FungusDecodedVariableKey.flowchart is readonly
  parts.flowchart = 'mutated';
  // @ts-expect-error: FungusDecodedVariableKey.varKey is readonly
  parts.varKey = 'mutated';
  // @ts-expect-error: FungusDecodedVariableKey.occurrence is readonly
  parts.occurrence = 1;
  // @ts-expect-error: FungusDecodedVariableKey.slot is readonly
  parts.slot = 'intValue';

  // @ts-expect-error: encodeFungusVariableKey expects a single FungusDecodedVariableKey object, not positional args
  encodeFungusVariableKey('savedVariables', 'Main', 'Love', 0, 'floatValue');

  const _badParts: FungusDecodedVariableKey = {
    containerProp: 'savedVariables',
    flowchart: 'Main',
    varKey: 'Love',
    occurrence: 0,
    slot: 'intValue',
    // @ts-expect-error: excess property on FungusDecodedVariableKey
    extraProp: true,
  };

  // @ts-expect-error: invalid FungusVariableSlot literal
  const _badSlot: FungusVariableSlot = 'invalidSlot';

  void [_validParts, _badParts, _badSlot];
};
void _assertFungusKeyContracts;

interface LogCall {
  level: 'debug' | 'info' | 'warn' | 'error';
  message: string;
  context?: Record<string, unknown>;
}

function createSpyLogger(): {
  logger: EngineLogger;
  debugCalls: LogCall[];
  infoCalls: LogCall[];
  warnCalls: LogCall[];
  errorCalls: LogCall[];
  reset: () => void;
} {
  const debugCalls: LogCall[] = [];
  const infoCalls: LogCall[] = [];
  const warnCalls: LogCall[] = [];
  const errorCalls: LogCall[] = [];
  const logger: EngineLogger = {
    debug(message, context) {
      debugCalls.push({ level: 'debug', message, context });
    },
    info(message, context) {
      infoCalls.push({ level: 'info', message, context });
    },
    warn(message, context) {
      warnCalls.push({ level: 'warn', message, context });
    },
    error(message, context) {
      errorCalls.push({ level: 'error', message, context });
    },
  };
  return {
    logger,
    debugCalls,
    infoCalls,
    warnCalls,
    errorCalls,
    reset() {
      debugCalls.length = 0;
      infoCalls.length = 0;
      warnCalls.length = 0;
      errorCalls.length = 0;
    },
  };
}

function assertNoSecretLeak(calls: readonly LogCall[], secrets: readonly string[]): void {
  const serialized = JSON.stringify(calls, (_k, v) => (typeof v === 'symbol' ? String(v) : v));
  for (const secret of secrets) {
    assert.equal(serialized.includes(secret), false, `Log unexpectedly leaked "${secret}"`);
  }
}

describe('Pure Bijective Fungus Key & Flowchart Tab-ID Codecs (Ticket 02.1)', () => {
  it('encodes IPC-safe, collision-disjoint single-table and multi-table flowchart tab IDs with normalized labels', () => {
    const IPC_SAFE_TAB_ID_RE = /^[a-zA-Z0-9_-]+$/;

    // Canonical single-table and multi-table expectations
    assert.deepEqual(toFungusFlowchartTabId('Main'), {
      tabId: 'flow_Main',
      label: 'Main',
    });
    assert.deepEqual(toFungusFlowchartTabId('Opening & Dialogue'), {
      tabId: 'flow_Opening_20_26_20Dialogue',
      label: 'Opening & Dialogue',
    });
    assert.deepEqual(toFungusFlowchartTabId('Chapter 1: Prologue'), {
      tabId: 'flow_Chapter_201_3A_20Prologue',
      label: 'Chapter 1: Prologue',
    });

    // Missing / blank / non-string flowchartName falls back to 'Variables'
    for (const blank of [undefined, null, '', '  \r\n\t  ', 123]) {
      assert.deepEqual(toFungusFlowchartTabId(blank), {
        tabId: 'flow_Variables',
        label: 'Variables',
      });
    }

    // Empty or non-string tablePrefix uses single-table format (no '-')
    assert.deepEqual(toFungusFlowchartTabId('Main', ''), {
      tabId: 'flow_Main',
      label: 'Main',
    });
    assert.deepEqual(toFungusFlowchartTabId('Main', 123 as unknown as string), {
      tabId: 'flow_Main',
      label: 'Main',
    });

    // Exact collision-disjoint encodings
    assert.equal(toFungusFlowchartTabId('my flow').tabId, 'flow_my_20flow');
    assert.equal(toFungusFlowchartTabId('my_flow').tabId, 'flow_my_5Fflow');
    assert.equal(toFungusFlowchartTabId('my_20flow').tabId, 'flow_my_5F20flow');
    assert.equal(toFungusFlowchartTabId('my-flow').tabId, 'flow_my_2Dflow');
    assert.equal(
      toFungusFlowchartTabId('extraVariables-Main').tabId,
      'flow_extraVariables_2DMain'
    );
    assert.deepEqual(toFungusFlowchartTabId('Main', 'extraVariables'), {
      tabId: 'flow_extraVariables-Main',
      label: 'extraVariables / Main',
    });

    // Concrete multi-table hyphen-in-prefix boundary splits
    assert.equal(
      toFungusFlowchartTabId('Main', 'extra-vars').tabId,
      'flow_extra_2Dvars-Main'
    );
    assert.equal(
      toFungusFlowchartTabId('vars-Main', 'extra').tabId,
      'flow_extra-vars_2DMain'
    );
    assert.equal(
      toFungusFlowchartTabId('extra-vars-Main').tabId,
      'flow_extra_2Dvars_2DMain'
    );

    // tablePrefix with whitespace, CRLF, NFD Unicode, '~', and '-'
    const normalizedPrefixRes = toFungusFlowchartTabId('Main', '  Cafe\u0301\r\n~a-b  ');
    assert.equal(normalizedPrefixRes.label, 'Caf\u00e9 ~a-b / Main');
    assert.match(normalizedPrefixRes.tabId, IPC_SAFE_TAB_ID_RE);
    assert.equal(normalizedPrefixRes.tabId.split('-').length, 2);
    assert.equal(
      normalizedPrefixRes.tabId,
      toFungusFlowchartTabId('Main', 'Caf\u00e9 ~a-b').tabId
    );

    // Whitespace-only secondary tablePrefix remains disjoint from single-table IDs and IPC-safe
    const whitespacePrefixRes = toFungusFlowchartTabId('Main', '   ');
    assert.equal(whitespacePrefixRes.tabId, 'flow__20_20_20-Main');
    assert.equal(whitespacePrefixRes.label, '    / Main');
    assert.match(whitespacePrefixRes.tabId, IPC_SAFE_TAB_ID_RE);
    assert.notEqual(whitespacePrefixRes.tabId, toFungusFlowchartTabId('Main').tabId);

    // Exhaustive IPC-safe & disjointness check across punctuation, CJK, surrogates, and prefixes
    const cases: Array<[unknown, string?]> = [
      ['my flow'],
      ['my_flow'],
      ['my_20flow'],
      ['my-flow'],
      ['extraVariables-Main'],
      ['Main', 'extraVariables'],
      ['Main', 'extra-vars'],
      ['vars-Main', 'extra'],
      ['extra-vars-Main'],
      ["a&b:c~d-e_f!g'h(i)j*k"],
      ['\u7b2c1\u7ae0\uff1a\u30d7\u30ed\u30ed\u30fc\u30b0'],
      ['Cafe\u0301'],
      ['lone\uD800high'],
      ['lone\uDC00low'],
      ['lone\uFFFDreplacement'],
      ['emoji\uD83D\uDE00flow'],
      ['Main', 'Cafe\u0301~a-b'],
      ['Main', '   '],
    ];
    const emittedIds = cases.map(([flow, prefix]) => {
      const res = toFungusFlowchartTabId(flow, prefix);
      assert.match(res.tabId, IPC_SAFE_TAB_ID_RE, `Non-IPC-safe tabId: ${res.tabId}`);
      assert.equal(res.tabId.includes(':'), false);
      return res.tabId;
    });
    assert.equal(new Set(emittedIds).size, emittedIds.length);
  });

  it('bijectively round-trips Fungus variable keys across dangerous names, delimiters, surrogates, and all 13 slots', () => {
    const allSlots: readonly FungusVariableSlot[] = [
      'boolValue',
      'intValue',
      'floatValue',
      'stringValue',
      'vector2Value~x',
      'vector2Value~y',
      'vector3Value~x',
      'vector3Value~y',
      'vector3Value~z',
      'colorValue~r',
      'colorValue~g',
      'colorValue~b',
      'colorValue~a',
    ];

    const specialNames = [
      '.constructor',
      '.__proto__',
      '.prototype',
      'a~b~c',
      '\uD800',
      '\uDC00',
      '\uFFFD',
      'pre\uD800mid\uDC00post',
      '%uD800',
      '\uD83D\uDE00',
      'nested/path\\slot[0]:x',
    ];

    // All 13 slots round-trip cleanly with 0 and MAX_SAFE_INTEGER occurrences
    for (let i = 0; i < allSlots.length; i += 1) {
      const input: FungusDecodedVariableKey = {
        containerProp: 'savedVariables',
        flowchart: 'Main',
        varKey: `var_${i}`,
        occurrence: i === allSlots.length - 1 ? Number.MAX_SAFE_INTEGER : i,
        slot: allSlots[i],
      };
      const encoded = encodeFungusVariableKey(input);
      assert.equal(/[.:/\\[\]]/.test(encoded), false, `Forbidden char in encoded key: ${encoded}`);
      assert.deepEqual(decodeFungusVariableKey(encoded), input);
    }

    // Special characters across containerProp, flowchart, and varKey
    const encodedSpecials = new Map<string, string>();
    for (const name of specialNames) {
      const input: FungusDecodedVariableKey = {
        containerProp: name,
        flowchart: name,
        varKey: name,
        occurrence: 0,
        slot: 'stringValue',
      };
      const encoded = encodeFungusVariableKey(input);
      assert.equal(/[.:/\\[\]]/.test(encoded), false, `Forbidden char in encoded key: ${encoded}`);
      assert.deepEqual(decodeFungusVariableKey(encoded), input);
      encodedSpecials.set(name, encoded);
    }

    // Strict bijective distinction between lone surrogates, replacement char, and literal '%uD800'
    assert.notEqual(encodedSpecials.get('\uD800'), encodedSpecials.get('\uFFFD'));
    assert.notEqual(encodedSpecials.get('\uDC00'), encodedSpecials.get('\uFFFD'));
    assert.notEqual(encodedSpecials.get('\uD800'), encodedSpecials.get('\uDC00'));
    assert.notEqual(encodedSpecials.get('%uD800'), encodedSpecials.get('\uD800'));
    assert.equal(encodedSpecials.get('%uD800')?.includes('%25uD800'), true);
    assert.equal(encodedSpecials.get('\uD800')?.includes('%uD800'), true);
  });

  it('returns null without throwing on all 14 invalid decodeFungusVariableKey inputs', () => {
    const invalidInputs: readonly unknown[] = [
      null,
      undefined,
      123,
      'fv~savedVariables~Main~HP~-1~intValue',
      'fv~savedVariables~Main~HP~01~intValue',
      'fv~savedVariables~Main~HP~1e2~intValue',
      'fv~savedVariables~Main~HP~9007199254740992~intValue',
      'fv~a~b~c~0~vector2Value~x~extra',
      'fv~~Main~HP~0~intValue',
      'fv~__proto__~Main~HP~0~intValue',
      'fv~%24type~Main~HP~0~intValue',
      'fv~_userMappings~Main~HP~0~intValue',
      'fv~savedVariables~Main~%E0%A4%A~0~intValue',
      'fv~savedVariables~Main~%u0041~0~intValue',
    ];

    assert.equal(invalidInputs.length, 14);
    for (const bad of invalidInputs) {
      assert.equal(decodeFungusVariableKey(bad as unknown as string), null);
    }

    // Additional boundary rejections: prototype property slot, empty flowchart/varKey, wrong prefix
    assert.equal(decodeFungusVariableKey('fv~savedVariables~Main~HP~0~toString'), null);
    assert.equal(decodeFungusVariableKey('fv~savedVariables~~HP~0~intValue'), null);
    assert.equal(decodeFungusVariableKey('fv~savedVariables~Main~~0~intValue'), null);
    assert.equal(decodeFungusVariableKey('xx~savedVariables~Main~HP~0~intValue'), null);
  });

  it('exports Fungus codecs identically across ESM and CJS with ordered JSON_SCHEMA_DIALECTS', () => {
    assert.equal(typeof toFungusFlowchartTabId, 'function');
    assert.equal(typeof encodeFungusVariableKey, 'function');
    assert.equal(typeof decodeFungusVariableKey, 'function');
    assert.equal(typeof cjsEngine.toFungusFlowchartTabId, 'function');
    assert.equal(typeof cjsEngine.encodeFungusVariableKey, 'function');
    assert.equal(typeof cjsEngine.decodeFungusVariableKey, 'function');

    assert.deepEqual(
      cjsEngine.toFungusFlowchartTabId('Main', 'extra-vars'),
      toFungusFlowchartTabId('Main', 'extra-vars')
    );

    const sample: FungusDecodedVariableKey = {
      containerProp: 'savedVariables',
      flowchart: 'Opening & Dialogue',
      varKey: '.constructor~%uD800',
      occurrence: 2,
      slot: 'colorValue~a',
    };
    const encodedEsm = encodeFungusVariableKey(sample);
    const encodedCjs = cjsEngine.encodeFungusVariableKey(sample);
    assert.equal(encodedCjs, encodedEsm);
    assert.deepEqual(cjsEngine.decodeFungusVariableKey(encodedCjs), sample);
    assert.equal(cjsEngine.decodeFungusVariableKey('fv~%24type~Main~HP~0~intValue'), null);

    // Ordered JSON_SCHEMA_DIALECTS registers FungusTypedVariablesDialect ahead of GenericJsonDialect
    assert.equal(JSON_SCHEMA_DIALECTS.length, 2);
    assert.equal(JSON_SCHEMA_DIALECTS[0], FungusTypedVariablesDialect);
    assert.equal(JSON_SCHEMA_DIALECTS[1], GenericJsonDialect);
    assert.equal(cjsEngine.JSON_SCHEMA_DIALECTS.length, 2);
    assert.equal(cjsEngine.JSON_SCHEMA_DIALECTS[0], cjsEngine.FungusTypedVariablesDialect);
    assert.equal(cjsEngine.JSON_SCHEMA_DIALECTS[1], cjsEngine.GenericJsonDialect);
  });
});

describe('FungusTypedVariablesDialect Matcher, Extraction & Batch applyDeltas (Ticket 02.2)', () => {
  it('round-trips multi-flowchart Fungus saves across all 5 declared JSON strategies, rejects near-miss/sparse arrays, and guards non-plain/malformed/sparse-batch/getter-snapshot ingress', async () => {
    const createMultiFlowchartPayload = (): Record<string, unknown> => ({
      saveDate: '2026-01-01',
      savedVariables: [
        { flowchartName: 'Main', key: 'HP', variableType: 'Integer', intValue: 100, floatValue: 9.5 },
        { flowchartName: 'Opening & Dialogue', key: 'Love', variableType: 'Float', floatValue: 1.5 },
        { flowchartName: 'Chapter 1: Prologue', key: 'IntroDone', variableType: 'Boolean', boolValue: false },
        { flowchartName: 'all', key: 'Rank', variableType: 'String', stringValue: 'Bronze' },
        { flowchartName: 'switches', key: 'FlagA', variableType: 'Boolean', boolValue: true },
        { flowchartName: '', key: 'DefaultVar', variableType: 'Integer', intValue: 7 },
      ],
    });

    // 1. Wire round-trips across pure-json, keyed-json, and unity-aes-json
    const unityAesKey: UnityAesKeyDescriptor = {
      keyHex: '00112233445566778899aabbccddeeff',
      algorithm: 'aes-128-cbc',
      ivMode: 'prepended-iv',
      encoding: 'base64',
    };
    const wireConfigs = [
      { strategy: 'pure-json' as const, opts: undefined },
      { strategy: 'keyed-json' as const, opts: undefined },
      { strategy: 'unity-aes-json' as const, opts: { unityAesKey } },
    ];

    for (const cfg of wireConfigs) {
      const payload = createMultiFlowchartPayload();
      assert.equal(resolveJsonSchemaDialect(payload), FungusTypedVariablesDialect);
      const rawBuf = await encodeSaveFile(
        cfg.strategy,
        payload,
        cfg.opts ? { options: cfg.opts } : undefined
      );
      const decodedBefore = await decodeSaveFile(
        cfg.strategy,
        rawBuf,
        cfg.opts ? { options: cfg.opts } : undefined
      );
      const dto = extractSaveSchema(cfg.strategy, decodedBefore);

      const tabLabels = new Map(dto.tabs.map((t) => [t.id, t.label]));
      assert.equal(tabLabels.get('save-info'), 'Save Info');
      assert.equal(tabLabels.get('flow_Main'), 'Main');
      assert.equal(tabLabels.get('flow_Opening_20_26_20Dialogue'), 'Opening & Dialogue');
      assert.equal(tabLabels.get('flow_Chapter_201_3A_20Prologue'), 'Chapter 1: Prologue');
      assert.equal(tabLabels.get('flow_all'), 'all');
      assert.equal(tabLabels.get('flow_switches'), 'switches');
      assert.equal(tabLabels.get('flow_Variables'), 'Variables');

      const updatedBuf = await applySaveUpdates(
        cfg.strategy,
        rawBuf,
        {
          'save-info:meta~saveDate': '2026-04-01',
          'flow_Main:fv~savedVariables~Main~HP~0~intValue': 250,
          'flow_Opening_20_26_20Dialogue:fv~savedVariables~Opening%20%26%20Dialogue~Love~0~floatValue': 4.25,
          'flow_Chapter_201_3A_20Prologue:fv~savedVariables~Chapter%201%3A%20Prologue~IntroDone~0~boolValue': true,
          'flow_all:fv~savedVariables~all~Rank~0~stringValue': 'Gold',
          'flow_switches:fv~savedVariables~switches~FlagA~0~boolValue': false,
          'flow_Variables:fv~savedVariables~Variables~DefaultVar~0~intValue': 42,
        },
        cfg.opts
      );
      const decodedAfter = await decodeSaveFile(
        cfg.strategy,
        updatedBuf,
        cfg.opts ? { options: cfg.opts } : undefined
      );
      assert.equal(decodedAfter.saveDate, '2026-04-01');
      assert.equal(decodedAfter.savedVariables[0].intValue, 250);
      assert.equal(decodedAfter.savedVariables[0].floatValue, 9.5); // inactive union slot preserved
      assert.equal(decodedAfter.savedVariables[1].floatValue, 4.25);
      assert.equal(decodedAfter.savedVariables[2].boolValue, true);
      assert.equal(decodedAfter.savedVariables[3].stringValue, 'Gold');
      assert.equal(decodedAfter.savedVariables[4].boolValue, false);
      assert.equal(decodedAfter.savedVariables[5].intValue, 42);
    }

    // 2. In-memory extraction parity for unity-binary-formatter and generic (all 5 PRD strategies)
    const pureBaseline = extractSaveSchema('pure-json', createMultiFlowchartPayload());
    for (const memStrategy of ['unity-binary-formatter', 'generic'] as const) {
      const memDto = extractSaveSchema(memStrategy, createMultiFlowchartPayload());
      assert.deepEqual(memDto.tabs, pureBaseline.tabs);
      assert.deepEqual(memDto.fields, pureBaseline.fields);
    }

    // 3. Near-miss and sparse-array structural rejections fall back to GenericJsonDialect with zero TypeError
    const validRecord = { flowchartName: 'Main', key: 'HP', variableType: 'Integer', intValue: 1 };
    const sparseAllHoles = new Array<unknown>(3);
    const sparseWithHole = new Array<unknown>(2);
    sparseWithHole[0] = validRecord;

    const nearMissPayloads: Record<string, unknown>[] = [
      { savedVariables: [] },
      { savedVariables: sparseAllHoles },
      { savedVariables: sparseWithHole },
      { savedVariables: [{ flowchartName: 'Main', key: 'HP', variableType: 'Integer', customSlot: 1 }] },
      { savedVariables: [{ flowchartName: 'Main', key: '   ', variableType: 'Integer', intValue: 1 }] },
      {
        savedVariables: [
          validRecord,
          { flowchartName: 'Main', key: 'Bad', variableType: 123, intValue: 1 },
        ],
      },
      { savedVariables: [validRecord, 'primitive'] },
    ];

    for (const payload of nearMissPayloads) {
      assert.equal(FungusTypedVariablesDialect.match(payload), false);
      assert.equal(resolveJsonSchemaDialect(payload), GenericJsonDialect);
    }

    // 4. Direct non-plain-object ingress guards on match, extract, applyDeltas, and applyDelta
    assert.equal(FungusTypedVariablesDialect.match(null as unknown as Record<string, unknown>), false);
    assert.equal(FungusTypedVariablesDialect.match([] as unknown as Record<string, unknown>), false);
    assert.equal(FungusTypedVariablesDialect.match('str' as unknown as Record<string, unknown>), false);

    const emitted: unknown[] = [];
    const safeCtx: JsonDialectExtractContext = {
      addField: (tabId, key, rawVal) => {
        emitted.push({ tabId, key, rawVal });
      },
      setTabLabel: () => {},
    };
    for (const badRoot of [null, [], 'str']) {
      FungusTypedVariablesDialect.extract(badRoot as unknown as Record<string, unknown>, safeCtx);
    }
    assert.equal(emitted.length, 0);

    assert.ok(FungusTypedVariablesDialect.applyDeltas);
    const applyDeltasFn = FungusTypedVariablesDialect.applyDeltas;
    const spy = createSpyLogger();

    const arrTarget = ['a', 'b'];
    const nonPlainTarget = Object.assign(new Map<string, number>(), { hp: 1 });
    const nonPlainCases: Array<{
      root: unknown;
      tabId: string;
      key: string;
      expectedRawType: string;
    }> = [
      { root: null, tabId: 'variables', key: 'hp', expectedRawType: 'null' },
      { root: arrTarget, tabId: 'variables', key: '0', expectedRawType: 'array' },
      { root: 'str', tabId: 'variables', key: '0', expectedRawType: 'string' },
      { root: nonPlainTarget, tabId: 'save-info', key: 'meta~hp', expectedRawType: 'object' },
    ];

    for (const tc of nonPlainCases) {
      // Narrowed applyDeltas
      spy.reset();
      applyDeltasFn(
        tc.root as Record<string, unknown>,
        [{ tabId: tc.tabId, key: tc.key, rawVal: 'SECRET_SENTINEL' }],
        spy.logger
      );
      assert.equal(spy.warnCalls.length, 1);
      assert.equal(
        spy.warnCalls[0].message,
        '[FungusTypedVariablesDialect] Non-plain-object root payload passed to applyDeltas'
      );
      assert.deepEqual(spy.warnCalls[0].context, { rawType: tc.expectedRawType });
      assertNoSecretLeak(spy.warnCalls, ['SECRET_SENTINEL']);

      // applyDelta symmetry
      spy.reset();
      FungusTypedVariablesDialect.applyDelta(
        tc.root as Record<string, unknown>,
        tc.tabId,
        tc.key,
        'SECRET_SENTINEL',
        spy.logger
      );
      assert.equal(spy.warnCalls.length, 1);
      assert.equal(
        spy.warnCalls[0].message,
        '[FungusTypedVariablesDialect] Non-plain-object root payload passed to applyDeltas'
      );
      assert.deepEqual(spy.warnCalls[0].context, { rawType: tc.expectedRawType });
      assertNoSecretLeak(spy.warnCalls, ['SECRET_SENTINEL']);
    }
    assert.deepEqual(arrTarget, ['a', 'b']);
    assert.equal((nonPlainTarget as unknown as { hp: number }).hp, 1);

    // 5. Direct applyDeltas/applyDelta ingress: (a) non-array entries, (b) malformed applyDelta, (c) sparse mixed batch + single-read getter snapshot
    const ingressRoot: Record<string, unknown> = {
      savedVariables: [
        { flowchartName: 'Main', key: 'HP', variableType: 'Integer', intValue: 10 },
        { flowchartName: 'Main', key: 'MP', variableType: 'Integer', intValue: 20 },
      ],
    };

    // (a) Non-array entries
    for (const [badEntries, rawType] of [
      [null, 'null'],
      [{}, 'object'],
    ] as const) {
      spy.reset();
      applyDeltasFn(
        ingressRoot,
        badEntries as unknown as readonly JsonSchemaDeltaEntry[],
        spy.logger
      );
      assert.equal(spy.warnCalls.length, 1);
      assert.equal(
        spy.warnCalls[0].message,
        '[FungusTypedVariablesDialect] Ignoring non-array entries passed to applyDeltas'
      );
      assert.deepEqual(spy.warnCalls[0].context, { rawType });
    }
    assert.equal((ingressRoot.savedVariables as Array<{ intValue: number }>)[0].intValue, 10);

    // (b) Malformed applyDelta calls
    spy.reset();
    FungusTypedVariablesDialect.applyDelta(
      ingressRoot,
      null as unknown as string,
      'fv~savedVariables~Main~HP~0~intValue',
      'SECRET_SENTINEL',
      spy.logger
    );
    FungusTypedVariablesDialect.applyDelta(
      ingressRoot,
      'flow_Main',
      null as unknown as string,
      'SECRET_SENTINEL',
      spy.logger
    );
    assert.equal(spy.warnCalls.length, 2);
    for (const c of spy.warnCalls) {
      assert.equal(c.message, '[FungusTypedVariablesDialect] Skipping malformed delta entry');
    }
    assertNoSecretLeak(spy.warnCalls, ['SECRET_SENTINEL']);
    assert.equal((ingressRoot.savedVariables as Array<{ intValue: number }>)[0].intValue, 10);

    // (c) True sparse mixed batch + single-read getter-backed snapshot entry
    let tabIdReads = 0;
    let keyReads = 0;
    let rawValReads = 0;
    const getterBackedEntry = {
      get tabId(): string {
        tabIdReads += 1;
        return tabIdReads === 1 ? 'flow_Main' : '__proto__';
      },
      get key(): string {
        keyReads += 1;
        return keyReads === 1 ? 'fv~savedVariables~Main~MP~0~intValue' : 'corrupted';
      },
      get rawVal(): unknown {
        rawValReads += 1;
        return rawValReads === 1 ? 88 : 999999;
      },
    };

    const mixedBatch: unknown[] = new Array(8);
    mixedBatch[0] = null;
    // index 1 intentionally left as sparse hole
    mixedBatch[2] = 'not-an-object';
    mixedBatch[3] = { tabId: 123, key: 'k', rawVal: 'SECRET_SENTINEL' };
    mixedBatch[4] = { tabId: '', key: 'k', rawVal: 'SECRET_SENTINEL' };
    mixedBatch[5] = { tabId: 'flow_Main', key: '', rawVal: 'SECRET_SENTINEL' };
    mixedBatch[6] = {
      tabId: 'flow_Main',
      key: 'fv~savedVariables~Main~HP~0~intValue',
      rawVal: 77,
    };
    mixedBatch[7] = getterBackedEntry;

    spy.reset();
    applyDeltasFn(
      ingressRoot,
      mixedBatch as unknown as readonly JsonSchemaDeltaEntry[],
      spy.logger
    );

    assert.equal(spy.warnCalls.length, 5);
    for (const call of spy.warnCalls) {
      assert.equal(call.message, '[FungusTypedVariablesDialect] Skipping malformed delta entry');
    }
    const idx4Ctx = spy.warnCalls.find((c) => c.context?.entryIndex === 4)?.context;
    const idx5Ctx = spy.warnCalls.find((c) => c.context?.entryIndex === 5)?.context;
    assert.ok(idx4Ctx);
    assert.equal(idx4Ctx.emptyTabId, true);
    assert.equal(Object.hasOwn(idx4Ctx, 'emptyKey'), false);
    assert.ok(idx5Ctx);
    assert.equal(idx5Ctx.emptyKey, true);
    assert.equal(Object.hasOwn(idx5Ctx, 'emptyTabId'), false);
    assertNoSecretLeak(spy.warnCalls, ['SECRET_SENTINEL']);

    assert.equal(tabIdReads, 1);
    assert.equal(keyReads, 1);
    assert.equal(rawValReads, 1);
    assert.equal((ingressRoot.savedVariables as Array<{ intValue: number }>)[0].intValue, 77);
    assert.equal((ingressRoot.savedVariables as Array<{ intValue: number }>)[1].intValue, 88);
  });

  it('handles active slots, variableType aliases, inactive/malformed Vector2 parity, duplicate/multi-table disambiguation, IPC regex conformance, and special-character/flowchartName round-trips', async () => {
    // 1. All 7 types + shorthand/case/whitespace variableType aliases across fvCount === 1 and fvCount >= 2
    const aliasPayload = {
      savedVariables: [
        { flowchartName: 'Main', key: 'B', variableType: 'bool', boolValue: false, intValue: 99 },
        { flowchartName: 'Main', key: 'I', variableType: '  int  ', intValue: 1 },
        { flowchartName: 'Main', key: 'D', variableType: '  DOUBLE  ', floatValue: 1.25 },
        { flowchartName: 'Main', key: 'N', variableType: 'number', floatValue: 2.5 },
        { flowchartName: 'Main', key: 'S', variableType: 'String', stringValue: 'hi' },
        { flowchartName: 'Main', key: 'V2', variableType: 'VECTOR2', vector2Value: { x: 1, y: 2 } },
        { flowchartName: 'Main', key: 'V3', variableType: 'Vector3', vector3Value: { x: 1, y: 2, z: 3 } },
        { flowchartName: 'Main', key: 'C', variableType: ' color ', colorValue: { r: 0.1, g: 0.2, b: 0.3, a: 1 } },
        { flowchartName: 'Main', key: 'UnknownRef', variableType: 'GameObject', stringValue: 'keep-unknown' },
      ],
    };

    const aliasDto = extractSaveSchema('pure-json', aliasPayload);
    const aliasMap = new Map(aliasDto.fields.map((f) => [f.id, f]));
    assert.equal(aliasMap.get('flow_Main:fv~savedVariables~Main~B~0~boolValue')?.type, 'boolean');
    assert.equal(aliasMap.get('flow_Main:fv~savedVariables~Main~B~0~boolValue')?.value, false);
    assert.equal(aliasMap.get('flow_Main:fv~savedVariables~Main~I~0~intValue')?.type, 'number');
    assert.equal(aliasMap.get('flow_Main:fv~savedVariables~Main~D~0~floatValue')?.value, 1.25);
    assert.equal(aliasMap.get('flow_Main:fv~savedVariables~Main~N~0~floatValue')?.value, 2.5);
    assert.equal(aliasMap.get('flow_Main:fv~savedVariables~Main~S~0~stringValue')?.value, 'hi');
    assert.equal(aliasMap.get('flow_Main:fv~savedVariables~Main~V2~0~vector2Value~x')?.value, 1);
    assert.equal(aliasMap.get('flow_Main:fv~savedVariables~Main~V2~0~vector2Value~y')?.value, 2);
    assert.equal(aliasMap.get('flow_Main:fv~savedVariables~Main~V3~0~vector3Value~z')?.value, 3);
    assert.equal(aliasMap.get('flow_Main:fv~savedVariables~Main~C~0~colorValue~r')?.value, 0.1);
    assert.equal(aliasMap.get('flow_Main:fv~savedVariables~Main~C~0~colorValue~a')?.value, 1);
    assert.equal(aliasDto.fields.some((f) => f.key.includes('UnknownRef')), false);

    // fvCount === 1 per-alias single-update round-trips
    const aliasBuf = Buffer.from(JSON.stringify(aliasPayload), 'utf8');
    const singleAliasCases: Array<{
      id: string;
      val: number | string | boolean;
      check: (d: typeof aliasPayload) => void;
    }> = [
      {
        id: 'flow_Main:fv~savedVariables~Main~B~0~boolValue',
        val: true,
        check: (d) => {
          assert.equal(d.savedVariables[0].boolValue, true);
          assert.equal(d.savedVariables[0].intValue, 99);
          assert.equal(d.savedVariables[0].variableType, 'bool');
        },
      },
      {
        id: 'flow_Main:fv~savedVariables~Main~I~0~intValue',
        val: '9.8',
        check: (d) => {
          assert.equal(d.savedVariables[1].intValue, 9);
          assert.equal(d.savedVariables[1].variableType, '  int  ');
        },
      },
      {
        id: 'flow_Main:fv~savedVariables~Main~D~0~floatValue',
        val: 7.75,
        check: (d) => {
          assert.equal(d.savedVariables[2].floatValue, 7.75);
          assert.equal(d.savedVariables[2].variableType, '  DOUBLE  ');
        },
      },
      {
        id: 'flow_Main:fv~savedVariables~Main~N~0~floatValue',
        val: 8.5,
        check: (d) => {
          assert.equal(d.savedVariables[3].floatValue, 8.5);
          assert.equal(d.savedVariables[3].variableType, 'number');
        },
      },
      {
        id: 'flow_Main:fv~savedVariables~Main~V2~0~vector2Value~x',
        val: 11.5,
        check: (d) => {
          assert.equal(d.savedVariables[5].vector2Value?.x, 11.5);
          assert.equal(d.savedVariables[5].vector2Value?.y, 2);
          assert.equal(d.savedVariables[5].variableType, 'VECTOR2');
        },
      },
      {
        id: 'flow_Main:fv~savedVariables~Main~C~0~colorValue~g',
        val: 0.9,
        check: (d) => {
          assert.equal(d.savedVariables[7].colorValue?.g, 0.9);
          assert.equal(d.savedVariables[7].variableType, ' color ');
        },
      },
    ];
    for (const sc of singleAliasCases) {
      const updated = await applySaveUpdates('pure-json', aliasBuf, { [sc.id]: sc.val });
      const redecoded = (await decodeSaveFile('pure-json', updated)) as typeof aliasPayload;
      sc.check(redecoded);
      assert.equal(redecoded.savedVariables[8].stringValue, 'keep-unknown');
    }

    // fvCount >= 2 batch update across all aliases preserving raw variableType strings
    const batchUpdatedAlias = await applySaveUpdates('pure-json', aliasBuf, {
      'flow_Main:fv~savedVariables~Main~B~0~boolValue': 'TRUE',
      'flow_Main:fv~savedVariables~Main~I~0~intValue': '9.8',
      'flow_Main:fv~savedVariables~Main~D~0~floatValue': 3.5,
      'flow_Main:fv~savedVariables~Main~N~0~floatValue': 4.5,
      'flow_Main:fv~savedVariables~Main~S~0~stringValue': 'world',
      'flow_Main:fv~savedVariables~Main~V2~0~vector2Value~y': 22.5,
      'flow_Main:fv~savedVariables~Main~V3~0~vector3Value~z': 33.5,
      'flow_Main:fv~savedVariables~Main~C~0~colorValue~a': 0.5,
    });
    const batchDecodedAlias = (await decodeSaveFile('pure-json', batchUpdatedAlias)) as typeof aliasPayload;
    assert.equal(batchDecodedAlias.savedVariables[0].boolValue, true);
    assert.equal(batchDecodedAlias.savedVariables[0].variableType, 'bool');
    assert.equal(batchDecodedAlias.savedVariables[1].intValue, 9);
    assert.equal(batchDecodedAlias.savedVariables[1].variableType, '  int  ');
    assert.equal(batchDecodedAlias.savedVariables[2].floatValue, 3.5);
    assert.equal(batchDecodedAlias.savedVariables[2].variableType, '  DOUBLE  ');
    assert.equal(batchDecodedAlias.savedVariables[3].floatValue, 4.5);
    assert.equal(batchDecodedAlias.savedVariables[3].variableType, 'number');
    assert.equal(batchDecodedAlias.savedVariables[4].stringValue, 'world');
    assert.equal(batchDecodedAlias.savedVariables[5].vector2Value?.y, 22.5);
    assert.equal(batchDecodedAlias.savedVariables[5].variableType, 'VECTOR2');
    assert.equal(batchDecodedAlias.savedVariables[6].vector3Value?.z, 33.5);
    assert.equal(batchDecodedAlias.savedVariables[7].colorValue?.a, 0.5);
    assert.equal(batchDecodedAlias.savedVariables[7].variableType, ' color ');
    assert.equal(batchDecodedAlias.savedVariables[8].stringValue, 'keep-unknown');

    // 2. Inactive/unknown & malformed Vector2 preceding active record + non-reserved tab for malformed-only flowchart
    const inactiveParityPayload = {
      savedVariables: [
        { flowchartName: 'Main', key: 'Pos', variableType: 'Vector2', vector2Value: null },
        { flowchartName: 'Main', key: 'Pos', variableType: 'Float', floatValue: 3.5 },
        { flowchartName: 'Main', key: 'Tag', variableType: 'GameObject', stringValue: 'obj' },
        { flowchartName: 'Main', key: 'Tag', variableType: 'String', stringValue: 'real' },
        { flowchartName: 'OnlyBad', key: 'BrokenVec', variableType: 'Vector2', vector2Value: null },
      ],
      flow_OnlyBad: { siblingVal: 1 },
    };
    const inactiveDto = extractSaveSchema('pure-json', inactiveParityPayload);
    const posField = inactiveDto.fields.find(
      (f) => f.id === 'flow_Main:fv~savedVariables~Main~Pos~0~floatValue'
    );
    assert.ok(posField);
    assert.equal(posField.label, 'Pos');
    assert.equal(posField.value, 3.5);
    const tagField = inactiveDto.fields.find(
      (f) => f.id === 'flow_Main:fv~savedVariables~Main~Tag~0~stringValue'
    );
    assert.ok(tagField);
    assert.equal(tagField.label, 'Tag');
    // Colliding flow_OnlyBad container was NOT reserved by malformed Vector2
    assert.equal(inactiveDto.fields.find((f) => f.id === 'flow_OnlyBad:siblingVal')?.value, 1);

    const inactiveBuf = Buffer.from(JSON.stringify(inactiveParityPayload), 'utf8');
    const inactiveUpdated = await applySaveUpdates('pure-json', inactiveBuf, {
      'flow_Main:fv~savedVariables~Main~Pos~0~floatValue': 8.25,
      'flow_Main:fv~savedVariables~Main~Tag~0~stringValue': 'updated',
      'flow_OnlyBad:siblingVal': 99,
    });
    const inactiveDecoded = await decodeSaveFile('pure-json', inactiveUpdated);
    assert.equal(inactiveDecoded.savedVariables[0].vector2Value, null);
    assert.equal(inactiveDecoded.savedVariables[1].floatValue, 8.25);
    assert.equal(inactiveDecoded.savedVariables[2].stringValue, 'obj');
    assert.equal(inactiveDecoded.savedVariables[3].stringValue, 'updated');
    assert.equal(inactiveDecoded.flow_OnlyBad.siblingVal, 99);

    // 3. Duplicate disambiguation + multi-table saves across fvCount === 1 and fvCount >= 2
    const multiTablePayload = {
      savedVariables: [
        { flowchartName: 'Main', key: 'HP', variableType: 'Integer', intValue: 10 },
        { flowchartName: 'Main', key: 'HP', variableType: 'Integer', intValue: 20 },
      ],
      extraVariables: [
        { flowchartName: 'Main', key: 'HP', variableType: 'Integer', intValue: 30 },
        { flowchartName: 'Main', key: 'HP', variableType: 'Integer', intValue: 40 },
      ],
    };
    const multiDto = extractSaveSchema('pure-json', multiTablePayload);
    const multiTabs = new Map(multiDto.tabs.map((t) => [t.id, t.label]));
    assert.equal(multiTabs.get('flow_Main'), 'Main');
    assert.equal(multiTabs.get('flow_extraVariables-Main'), 'extraVariables / Main');
    assert.equal(
      multiDto.fields.find((f) => f.id === 'flow_Main:fv~savedVariables~Main~HP~0~intValue')?.label,
      'HP'
    );
    assert.equal(
      multiDto.fields.find((f) => f.id === 'flow_Main:fv~savedVariables~Main~HP~1~intValue')?.label,
      'HP (#2)'
    );
    assert.equal(
      multiDto.fields.find(
        (f) => f.id === 'flow_extraVariables-Main:fv~extraVariables~Main~HP~1~intValue'
      )?.label,
      'HP (#2)'
    );

    const multiBuf = Buffer.from(JSON.stringify(multiTablePayload), 'utf8');
    // fvCount === 1 targeting secondary table occurrence 1
    const singleMulti = await applySaveUpdates('pure-json', multiBuf, {
      'flow_extraVariables-Main:fv~extraVariables~Main~HP~1~intValue': 444,
    });
    const singleMultiDec = await decodeSaveFile('pure-json', singleMulti);
    assert.equal(singleMultiDec.extraVariables[0].intValue, 30);
    assert.equal(singleMultiDec.extraVariables[1].intValue, 444);

    // fvCount >= 2 targeting both tables and occurrences 0 & 1
    const batchMulti = await applySaveUpdates('pure-json', multiBuf, {
      'flow_Main:fv~savedVariables~Main~HP~1~intValue': 222,
      'flow_extraVariables-Main:fv~extraVariables~Main~HP~1~intValue': 555,
    });
    const batchMultiDec = await decodeSaveFile('pure-json', batchMulti);
    assert.equal(batchMultiDec.savedVariables[0].intValue, 10);
    assert.equal(batchMultiDec.savedVariables[1].intValue, 222);
    assert.equal(batchMultiDec.extraVariables[0].intValue, 30);
    assert.equal(batchMultiDec.extraVariables[1].intValue, 555);

    // 4. Emitted full-save tab.id/field.id IPC regex conformance, flowchartName normalization, and special-char/meta~ round-trips
    const TAB_ID_IPC_RE = /^[a-zA-Z0-9_-]+$/;
    const FIELD_ID_IPC_RE = /^[a-zA-Z0-9_-]+:[^\0\r\n\t]+$/;

    const cafePayload = {
      savedVariables: [
        { flowchartName: '  Cafe\u0301\r\nScene  ', key: 'HP', variableType: 'Integer', intValue: 5 },
        { flowchartName: '  Cafe\u0301\r\nScene  ', key: '  Var\u0301\r\nName  ', variableType: 'Integer', intValue: 6 },
      ],
    };
    const cafeDto = extractSaveSchema('pure-json', cafePayload);
    const cafeTab = cafeDto.tabs.find((t) => t.id === 'flow_Caf_C3_A9_20Scene');
    assert.ok(cafeTab);
    assert.equal(cafeTab.label, 'Caf\u00e9 Scene');
    const cafeHpField = cafeDto.fields.find(
      (f) => f.key === 'fv~savedVariables~Caf%C3%A9%20Scene~HP~0~intValue'
    );
    assert.ok(cafeHpField);
    const cafeVarField = cafeDto.fields.find(
      (f) => f.key === 'fv~savedVariables~Caf%C3%A9%20Scene~Var%CC%81%20Name~0~intValue' ||
        f.key === 'fv~savedVariables~Caf%C3%A9%20Scene~Var%CC%81Name~0~intValue' ||
        f.label === 'Var\u0301 Name'.normalize('NFC')
    );
    assert.ok(cafeVarField);

    const cafeBuf = Buffer.from(JSON.stringify(cafePayload), 'utf8');
    // fvCount === 1
    const cafeSingle = await applySaveUpdates('pure-json', cafeBuf, {
      'flow_Caf_C3_A9_20Scene:fv~savedVariables~Caf%C3%A9%20Scene~HP~0~intValue': 77,
    });
    const cafeSingleDec = await decodeSaveFile('pure-json', cafeSingle);
    assert.equal(cafeSingleDec.savedVariables[0].intValue, 77);
    assert.equal(cafeSingleDec.savedVariables[0].flowchartName, '  Cafe\u0301\r\nScene  ');

    // fvCount >= 2 (also verifying whitespace/NFD record.key round-trip preserving raw on-disk key)
    const cafeBatch = await applySaveUpdates('pure-json', cafeBuf, {
      'flow_Caf_C3_A9_20Scene:fv~savedVariables~Caf%C3%A9%20Scene~HP~0~intValue': 88,
      [cafeVarField.id]: 99,
    });
    const cafeBatchDec = await decodeSaveFile('pure-json', cafeBatch);
    assert.equal(cafeBatchDec.savedVariables[0].intValue, 88);
    assert.equal(cafeBatchDec.savedVariables[0].flowchartName, '  Cafe\u0301\r\nScene  ');
    assert.equal(cafeBatchDec.savedVariables[1].intValue, 99);
    assert.equal(cafeBatchDec.savedVariables[1].key, '  Var\u0301\r\nName  ');

    // Special characters: .constructor, .__proto__, .prototype, ~, lone surrogates vs U+FFFD, literal %uD800, emoji, empty root key ''
    const specialPayload: Record<string, unknown> = {
      '': 'ignored-empty-root',
      $type: 'KeepType',
      _userMappings: 'KeepMappings',
      '.constructor': 'meta0',
      '.__proto__': 'meta1',
      '.prototype': 'meta2',
      'meta~tilde': 'meta3',
      'meta\uD800lone': 'meta4',
      'meta\uDC00lone': 'meta5',
      'meta\uFFFDrep': 'meta6',
      'meta%uD800lit': 'meta7',
      'meta\uD83D\uDE00emoji': 'meta8',
      '.constructor~tbl': [
        { flowchartName: '.constructor~flow', key: '.constructor', variableType: 'String', stringValue: 's0' },
        { flowchartName: '.__proto__', key: '.__proto__', variableType: 'String', stringValue: 's1' },
        { flowchartName: '.prototype', key: '.prototype', variableType: 'String', stringValue: 's2' },
        { flowchartName: 'flow~tilde', key: 'var~tilde', variableType: 'String', stringValue: 's3' },
        { flowchartName: 'lone\uD800', key: 'k\uD800', variableType: 'String', stringValue: 's4' },
        { flowchartName: 'lone\uDC00', key: 'k\uDC00', variableType: 'String', stringValue: 's5' },
        { flowchartName: 'lone\uFFFD', key: 'k\uFFFD', variableType: 'String', stringValue: 's6' },
        { flowchartName: 'lit%uD800', key: 'k%uD800', variableType: 'String', stringValue: 's7' },
        { flowchartName: 'emoji\uD83D\uDE00', key: 'k\uD83D\uDE00', variableType: 'String', stringValue: 's8' },
        { flowchartName: "a&b:c~d-e_f!g'h(i)j*k \u7b2c1\u7ae0", key: 'cjk', variableType: 'String', stringValue: 's9' },
      ],
      'extra-tbl': [
        { flowchartName: 'Main', key: 'x', variableType: 'Integer', intValue: 1 },
      ],
    };

    const specialDto = extractSaveSchema('pure-json', specialPayload);
    for (const tab of specialDto.tabs) {
      assert.match(tab.id, TAB_ID_IPC_RE, `Invalid tab.id: ${tab.id}`);
    }
    for (const field of specialDto.fields) {
      assert.match(field.id, FIELD_ID_IPC_RE, `Invalid field.id: ${field.id}`);
    }
    assert.equal(specialDto.fields.some((f) => f.id === 'save-info:meta~'), false);
    assert.equal(specialDto.fields.some((f) => f.label === '$type'), false);
    assert.equal(specialDto.fields.some((f) => f.label === '_userMappings'), false);

    // Mutate every extracted special field + attempt blocked/malformed meta~ writes
    const updates: Record<string, number | string | boolean> = {
      'save-info:meta~%24type': 'HACKED',
      'save-info:meta~_userMappings': 'HACKED',
      'save-info:meta~%E0%A4%A': 'HACKED',
      'save-info:meta~': 'HACKED',
    };
    for (const f of specialDto.fields) {
      updates[f.id] = f.type === 'number' ? 99 : `patched:${f.value}`;
    }

    const specialBuf = Buffer.from(JSON.stringify(specialPayload), 'utf8');
    const specialUpdatedBuf = await applySaveUpdates('pure-json', specialBuf, updates);
    const specialDec = await decodeSaveFile('pure-json', specialUpdatedBuf);

    assert.equal(specialDec[''], 'ignored-empty-root');
    assert.notEqual(specialDec.$type, 'HACKED');
    assert.notEqual(specialDec._userMappings, 'HACKED');
    const inMemoryMetaGuardRoot: Record<string, unknown> = {
      $type: 'KeepType',
      _userMappings: 'KeepMappings',
      savedVariables: [{ flowchartName: 'Main', key: 'HP', variableType: 'Integer', intValue: 1 }],
    };
    assert.ok(FungusTypedVariablesDialect.applyDeltas);
    FungusTypedVariablesDialect.applyDeltas(inMemoryMetaGuardRoot, [
      { tabId: 'save-info', key: 'meta~%24type', rawVal: 'HACKED' },
      { tabId: 'save-info', key: 'meta~_userMappings', rawVal: 'HACKED' },
      { tabId: 'save-info', key: 'meta~%E0%A4%A', rawVal: 'HACKED' },
      { tabId: 'save-info', key: 'meta~', rawVal: 'HACKED' },
    ]);
    assert.equal(inMemoryMetaGuardRoot.$type, 'KeepType');
    assert.equal(inMemoryMetaGuardRoot._userMappings, 'KeepMappings');
    assert.equal(specialDec['.constructor'], 'patched:meta0');
    assert.equal(specialDec['.__proto__'], 'patched:meta1');
    assert.equal(specialDec['.prototype'], 'patched:meta2');
    assert.equal(specialDec['meta~tilde'], 'patched:meta3');
    assert.equal(specialDec['meta\uD800lone'], 'patched:meta4');
    assert.equal(specialDec['meta\uDC00lone'], 'patched:meta5');
    assert.equal(specialDec['meta\uFFFDrep'], 'patched:meta6');
    assert.equal(specialDec['meta%uD800lit'], 'patched:meta7');
    assert.equal(specialDec['meta\uD83D\uDE00emoji'], 'patched:meta8');

    const tbl = specialDec['.constructor~tbl'] as Array<{ stringValue: string }>;
    for (let i = 0; i <= 9; i += 1) {
      assert.equal(tbl[i].stringValue, `patched:s${i}`);
    }
    assert.equal(specialDec['extra-tbl'][0].intValue, 99);
  });

  it('enforces non-finite Fungus extraction, bypass/collision rejection, save-info:meta~ boundaries, container/non-scalar leaf guards, strict coercion, value-free telemetry, and throwing-logger resilience', async () => {
    assert.ok(FungusTypedVariablesDialect.applyDeltas);
    const applyDeltasFn = FungusTypedVariablesDialect.applyDeltas;
    const spy = createSpyLogger();

    // 1. In-memory extractSaveSchema non-finite projection across root metadata, scalar slots, and nested Vector2 slots
    const nonFiniteFungusPayload = {
      infMeta: Number.POSITIVE_INFINITY,
      negInfMeta: Number.NEGATIVE_INFINITY,
      nanMeta: Number.NaN,
      savedVariables: [
        { flowchartName: 'Main', key: 'InfFloat', variableType: 'Float', floatValue: Number.NEGATIVE_INFINITY },
        { flowchartName: 'Main', key: 'NanInt', variableType: 'Integer', intValue: Number.NaN },
        { flowchartName: 'Main', key: 'InfPos', variableType: 'Vector2', vector2Value: { x: Number.POSITIVE_INFINITY, y: 2 } },
      ],
    };
    const nfDto = extractSaveSchema('pure-json', nonFiniteFungusPayload);
    const byId = new Map(nfDto.fields.map((f) => [f.id, f]));
    assert.deepEqual(byId.get('save-info:meta~infMeta'), {
      id: 'save-info:meta~infMeta',
      tabId: 'save-info',
      key: 'meta~infMeta',
      label: 'infMeta',
      value: 'Infinity',
      type: 'string',
      readOnly: true,
    });
    assert.equal(byId.get('save-info:meta~negInfMeta')?.value, '-Infinity');
    assert.equal(byId.get('save-info:meta~negInfMeta')?.type, 'string');
    assert.equal(byId.get('save-info:meta~negInfMeta')?.readOnly, true);
    assert.equal(byId.get('save-info:meta~nanMeta')?.value, 'NaN');
    assert.equal(byId.get('save-info:meta~nanMeta')?.readOnly, true);
    assert.equal(byId.get('flow_Main:fv~savedVariables~Main~InfFloat~0~floatValue')?.value, '-Infinity');
    assert.equal(byId.get('flow_Main:fv~savedVariables~Main~InfFloat~0~floatValue')?.type, 'string');
    assert.equal(byId.get('flow_Main:fv~savedVariables~Main~InfFloat~0~floatValue')?.readOnly, true);
    assert.equal(byId.get('flow_Main:fv~savedVariables~Main~NanInt~0~intValue')?.value, 'NaN');
    assert.equal(byId.get('flow_Main:fv~savedVariables~Main~NanInt~0~intValue')?.readOnly, true);
    assert.equal(byId.get('flow_Main:fv~savedVariables~Main~InfPos~0~vector2Value~x')?.value, 'Infinity');
    assert.equal(byId.get('flow_Main:fv~savedVariables~Main~InfPos~0~vector2Value~x')?.type, 'string');
    assert.equal(byId.get('flow_Main:fv~savedVariables~Main~InfPos~0~vector2Value~x')?.readOnly, true);
    assert.equal(byId.get('flow_Main:fv~savedVariables~Main~InfPos~0~vector2Value~y')?.value, 2);
    assert.equal(byId.get('flow_Main:fv~savedVariables~Main~InfPos~0~vector2Value~y')?.type, 'number');
    assert.equal(byId.get('flow_Main:fv~savedVariables~Main~InfPos~0~vector2Value~y')?.readOnly, undefined);

    // 2. Generic-syntax bypasses, fvCount === 0 reserved-tab bypass, fvCount === 1 miss owned-tab collision, and sibling collisions
    const bypassPayload = {
      saveDate: '2026-01-01',
      savedVariables: [{ flowchartName: 'Main', key: 'HP', variableType: 'Integer', intValue: 10 }],
      flow_Main: {
        secret: 1,
        'fv~savedVariables~Main~Missing~0~intValue': 1,
      },
      'save-info': { chapter: 3 },
      variables: { legacyVar: 4 },
      int_map: { mapVar: 5 },
      siblingBox: { 'fv~savedVariables~Main~HP~0~intValue': 7 },
    };

    const bypassBuf = Buffer.from(JSON.stringify(bypassPayload), 'utf8');
    // Generic-syntax bypasses rejected
    const afterGenericBypass = await applySaveUpdates('pure-json', bypassBuf, {
      'savedVariables:[0].key': 'HACKED',
      'savedVariables:[0].intValue': 999,
      'variables:savedVariables[0].variableType': 'String',
      'variables:saveDate': '1999-01-01',
    });
    const afterGenericDec = await decodeSaveFile('pure-json', afterGenericBypass);
    assert.equal(afterGenericDec.saveDate, '2026-01-01');
    assert.equal(afterGenericDec.savedVariables[0].key, 'HP');
    assert.equal(afterGenericDec.savedVariables[0].intValue, 10);
    assert.equal(afterGenericDec.savedVariables[0].variableType, 'Integer');

    // fvCount === 0 direct reserved-tab bypass rejected with warning; remapped variables:flow_Main.secret succeeds
    const fv0Root = {
      savedVariables: [{ flowchartName: 'Main', key: 'HP', variableType: 'Integer', intValue: 10 }],
      flow_Main: { secret: 1 },
    };
    spy.reset();
    applyDeltasFn(fv0Root, [{ tabId: 'flow_Main', key: 'secret', rawVal: 999 }], spy.logger);
    assert.equal(fv0Root.flow_Main.secret, 1);
    assert.equal(spy.warnCalls.length, 1);
    assert.equal(
      spy.warnCalls[0].message,
      '[applyGenericJsonDelta] Rejected dangerous or reserved tab'
    );
    assert.deepEqual(spy.warnCalls[0].context, { tabId: 'flow_Main', key: 'secret' });

    spy.reset();
    applyDeltasFn(
      fv0Root,
      [{ tabId: 'variables', key: 'flow_Main.secret', rawVal: 999 }],
      spy.logger
    );
    assert.equal(fv0Root.flow_Main.secret, 999);
    assert.equal(spy.warnCalls.length, 0);

    // fvCount === 1 direct-scan-miss owned-tab collision rejected without mutating colliding flow_Main sibling
    const fv1MissRoot = {
      savedVariables: [{ flowchartName: 'Main', key: 'HP', variableType: 'Integer', intValue: 10 }],
      flow_Main: { 'fv~savedVariables~Main~Missing~0~intValue': 1 },
    };
    spy.reset();
    applyDeltasFn(
      fv1MissRoot,
      [{ tabId: 'flow_Main', key: 'fv~savedVariables~Main~Missing~0~intValue', rawVal: 999 }],
      spy.logger
    );
    assert.equal(fv1MissRoot.flow_Main['fv~savedVariables~Main~Missing~0~intValue'], 1);
    assert.equal(spy.warnCalls.length, 1);
    assert.equal(
      spy.warnCalls[0].message,
      '[FungusTypedVariablesDialect] Unmatched Fungus variable key'
    );

    // Colliding siblings ('save-info', 'flow_Main', 'variables', 'int_map', literal 'fv~...') extract & round-trip
    const siblingDto = extractSaveSchema('pure-json', bypassPayload);
    const siblingMap = new Map(siblingDto.fields.map((f) => [f.id, f]));
    assert.equal(siblingMap.get('variables:save-info.chapter')?.value, 3);
    assert.equal(siblingMap.get('variables:flow_Main.secret')?.value, 1);
    assert.equal(siblingMap.get('variables:legacyVar')?.value, 4);
    assert.equal(siblingMap.get('variables:mapVar')?.value, 5);
    assert.equal(siblingMap.get('siblingBox:fv~savedVariables~Main~HP~0~intValue')?.value, 7);

    const siblingUpdatedBuf = await applySaveUpdates('pure-json', bypassBuf, {
      'variables:save-info.chapter': 9,
      'variables:flow_Main.secret': 88,
      'variables:legacyVar': 44,
      'variables:mapVar': 55,
      'siblingBox:fv~savedVariables~Main~HP~0~intValue': 77,
    });
    const siblingDec = await decodeSaveFile('pure-json', siblingUpdatedBuf);
    assert.equal(siblingDec['save-info'].chapter, 9);
    assert.equal(siblingDec.flow_Main.secret, 88);
    assert.equal(siblingDec.variables.legacyVar, 44);
    assert.equal(siblingDec.int_map.mapVar, 55);
    assert.equal(siblingDec.siblingBox['fv~savedVariables~Main~HP~0~intValue'], 77);

    // Fungus table under root.variables alongside a non-identifier sibling container
    const varsTablePayload = {
      variables: [{ flowchartName: 'Main', key: 'HP', variableType: 'Integer', intValue: 12 }],
      'weird.box': { score: 3 },
    };
    const varsTableDto = extractSaveSchema('pure-json', varsTablePayload);
    assert.equal(
      varsTableDto.fields.find((f) => f.id === 'flow_Main:fv~variables~Main~HP~0~intValue')?.value,
      12
    );
    assert.equal(
      varsTableDto.fields.find((f) => f.id === 'variables:weird\\.box.score')?.value,
      3
    );
    const varsTableBuf = Buffer.from(JSON.stringify(varsTablePayload), 'utf8');
    const varsTableUpdated = await applySaveUpdates('pure-json', varsTableBuf, {
      'flow_Main:fv~variables~Main~HP~0~intValue': 99,
      'variables:weird\\.box.score': 77,
    });
    const varsTableDec = await decodeSaveFile('pure-json', varsTableUpdated);
    assert.equal(varsTableDec.variables[0].intValue, 99);
    assert.equal(varsTableDec['weird.box'].score, 77);

    // Unrecognized-only flowchart alongside sibling flow_<name> container
    const unrecFlowPayload = {
      savedVariables: [
        { flowchartName: 'Ghost', key: 'Ref', variableType: 'GameObject', stringValue: 'x' },
      ],
      flow_Ghost: { flag: 1 },
    };
    const unrecDto = extractSaveSchema('pure-json', unrecFlowPayload);
    assert.equal(unrecDto.fields.find((f) => f.id === 'flow_Ghost:flag')?.value, 1);
    const unrecUpdated = await applySaveUpdates(
      'pure-json',
      Buffer.from(JSON.stringify(unrecFlowPayload), 'utf8'),
      { 'flow_Ghost:flag': 2 }
    );
    assert.equal((await decodeSaveFile('pure-json', unrecUpdated)).flow_Ghost.flag, 2);

    // 3. In-memory save-info:meta~ negative (7 warnings) and positive boundaries (incl. reserved-name root scalar)
    const metaRoot: Record<string, unknown> = {
      saveDate: '2026-01-01',
      saveVersion: 1,
      isAutoSave: false,
      nullMeta: null,
      infMeta: Number.POSITIVE_INFINITY,
      siblingObj: { nested: 1 },
      savedVariables: [{ flowchartName: 'Main', key: 'HP', variableType: 'Integer', intValue: 10 }],
    };

    spy.reset();
    applyDeltasFn(
      metaRoot,
      [
        { tabId: 'save-info', key: 'meta~savedVariables', rawVal: 999 },
        { tabId: 'save-info', key: 'meta~siblingObj', rawVal: 999 },
        { tabId: 'save-info', key: 'meta~nullMeta', rawVal: 999 },
        { tabId: 'save-info', key: 'meta~nonExistentProp', rawVal: 999 },
        { tabId: 'save-info', key: 'meta~infMeta', rawVal: 999 },
        { tabId: 'save-info', key: 'meta~saveVersion', rawVal: 'not-a-number' },
        { tabId: 'save-info', key: 'meta~isAutoSave', rawVal: 2 },
      ],
      spy.logger
    );
    assert.equal(
      Array.isArray(metaRoot.savedVariables) && metaRoot.savedVariables.length === 1,
      true
    );
    assert.deepEqual(metaRoot.siblingObj, { nested: 1 });
    assert.equal(metaRoot.nullMeta, null);
    assert.equal(Object.hasOwn(metaRoot, 'nonExistentProp'), false);
    assert.equal(Object.is(metaRoot.infMeta, Number.POSITIVE_INFINITY), true);
    assert.equal(metaRoot.saveVersion, 1);
    assert.equal(metaRoot.isAutoSave, false);
    assert.equal(spy.warnCalls.length, 7);
    assertNoSecretLeak(spy.warnCalls, ['999', 'not-a-number']);

    // Positive string, number ('float' mapping without truncation), boolean, and colliding root scalar 'variables': 42
    spy.reset();
    applyDeltasFn(
      metaRoot,
      [
        { tabId: 'save-info', key: 'meta~saveDate', rawVal: '2026-02-02' },
        { tabId: 'save-info', key: 'meta~saveVersion', rawVal: '2.5' },
        { tabId: 'save-info', key: 'meta~isAutoSave', rawVal: ' true ' },
      ],
      spy.logger
    );
    assert.equal(metaRoot.saveDate, '2026-02-02');
    assert.equal(metaRoot.saveVersion, 2.5);
    assert.equal(typeof metaRoot.saveVersion, 'number');
    assert.equal(metaRoot.isAutoSave, true);
    assert.equal(typeof metaRoot.isAutoSave, 'boolean');
    assert.equal(spy.warnCalls.length, 0);

    const reservedScalarRoot: Record<string, unknown> = {
      variables: 42,
      $type: 'Meta',
      _userMappings: {},
      savedVariables: [{ flowchartName: 'Main', key: 'HP', variableType: 'Integer', intValue: 10 }],
    };
    const resScalarDto = extractSaveSchema('pure-json', reservedScalarRoot);
    assert.equal(
      resScalarDto.fields.find((f) => f.id === 'save-info:meta~variables')?.value,
      42
    );
    assert.equal(resScalarDto.fields.some((f) => f.key.includes('%24type')), false);
    assert.equal(resScalarDto.fields.some((f) => f.key.includes('_userMappings')), false);
    applyDeltasFn(reservedScalarRoot, [
      { tabId: 'save-info', key: 'meta~variables', rawVal: 99 },
      { tabId: 'save-info', key: 'meta~%24type', rawVal: 'BAD' },
      { tabId: 'save-info', key: 'meta~_userMappings', rawVal: 'BAD' },
    ]);
    assert.equal(reservedScalarRoot.variables, 99);
    assert.equal(reservedScalarRoot.$type, 'Meta');
    assert.deepEqual(reservedScalarRoot._userMappings, {});

    // 4. Container/non-scalar (bigint, Date, Symbol) & non-finite refusal on top-level and nested Vector2/Color slots
    const slotSym = Symbol('slot');
    const leafGuardRoot = {
      savedVariables: [
        { flowchartName: 'Main', key: 'FObj', variableType: 'Float', floatValue: {} as unknown },
        { flowchartName: 'Main', key: 'IArr', variableType: 'Integer', intValue: [] as unknown },
        { flowchartName: 'Main', key: 'FInf', variableType: 'Float', floatValue: Number.POSITIVE_INFINITY },
        { flowchartName: 'Main', key: 'IBig', variableType: 'Integer', intValue: 1n as unknown },
        { flowchartName: 'Main', key: 'SDate', variableType: 'String', stringValue: new Date(0) as unknown },
        { flowchartName: 'Main', key: 'BSym', variableType: 'Boolean', boolValue: slotSym as unknown },
        { flowchartName: 'Main', key: 'VecInf', variableType: 'Vector2', vector2Value: { x: Number.POSITIVE_INFINITY, y: 2 } },
        { flowchartName: 'Main', key: 'VecBig', variableType: 'Vector2', vector2Value: { x: 1n as unknown, y: 2 } },
        { flowchartName: 'Main', key: 'ColObj', variableType: 'Color', colorValue: { r: {} as unknown, g: 0.5, b: 0.25, a: 1 } },
        { flowchartName: 'Main', key: 'ColDate', variableType: 'Color', colorValue: { r: new Date(0) as unknown, g: 0.5, b: 0.25, a: 1 } },
      ],
    };

    spy.reset();
    applyDeltasFn(
      leafGuardRoot,
      [
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~FObj~0~floatValue', rawVal: 'SECRET_VAL' },
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~IArr~0~intValue', rawVal: 55 },
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~FInf~0~floatValue', rawVal: 55 },
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~IBig~0~intValue', rawVal: 55 },
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~SDate~0~stringValue', rawVal: 'SECRET_VAL' },
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~BSym~0~boolValue', rawVal: true },
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~VecInf~0~vector2Value~x', rawVal: 99 },
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~VecInf~0~vector2Value~y', rawVal: 7.5 },
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~VecBig~0~vector2Value~x', rawVal: 99 },
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~VecBig~0~vector2Value~y', rawVal: 7.5 },
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~ColObj~0~colorValue~r', rawVal: 0.9 },
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~ColObj~0~colorValue~g', rawVal: 0.75 },
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~ColDate~0~colorValue~r', rawVal: 0.9 },
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~ColDate~0~colorValue~g', rawVal: 0.75 },
      ],
      spy.logger
    );

    assert.deepEqual(leafGuardRoot.savedVariables[0].floatValue, {});
    assert.deepEqual(leafGuardRoot.savedVariables[1].intValue, []);
    assert.equal(Object.is(leafGuardRoot.savedVariables[2].floatValue, Number.POSITIVE_INFINITY), true);
    assert.equal(leafGuardRoot.savedVariables[3].intValue, 1n);
    assert.equal(
      leafGuardRoot.savedVariables[4].stringValue instanceof Date &&
        leafGuardRoot.savedVariables[4].stringValue.getTime() === 0,
      true
    );
    assert.equal(leafGuardRoot.savedVariables[5].boolValue, slotSym);
    assert.equal(Object.is(leafGuardRoot.savedVariables[6].vector2Value?.x, Number.POSITIVE_INFINITY), true);
    assert.equal(leafGuardRoot.savedVariables[6].vector2Value?.y, 7.5);
    assert.equal(leafGuardRoot.savedVariables[7].vector2Value?.x, 1n);
    assert.equal(leafGuardRoot.savedVariables[7].vector2Value?.y, 7.5);
    assert.deepEqual(leafGuardRoot.savedVariables[8].colorValue?.r, {});
    assert.equal(leafGuardRoot.savedVariables[8].colorValue?.g, 0.75);
    assert.equal(
      leafGuardRoot.savedVariables[9].colorValue?.r instanceof Date &&
        leafGuardRoot.savedVariables[9].colorValue.r.getTime() === 0,
      true
    );
    assert.equal(leafGuardRoot.savedVariables[9].colorValue?.g, 0.75);
    assert.equal(spy.warnCalls.length, 10);
    assertNoSecretLeak(spy.warnCalls, ['SECRET_VAL', 'Symbol(slot)']);

    // Also test single-entry applyDelta on nested Vector2 non-finite leaf
    spy.reset();
    FungusTypedVariablesDialect.applyDelta(
      leafGuardRoot,
      'flow_Main',
      'fv~savedVariables~Main~VecInf~0~vector2Value~x',
      123,
      spy.logger
    );
    assert.equal(Object.is(leafGuardRoot.savedVariables[6].vector2Value?.x, Number.POSITIVE_INFINITY), true);
    assert.equal(spy.warnCalls.length, 1);

    // 5. Strict coercion boundaries, distinct warning telemetry, value-free logs & throwing-logger resilience
    const coerceRoot = {
      savedVariables: [
        { flowchartName: 'Main', key: 'I', variableType: 'Integer', intValue: 1 },
        { flowchartName: 'Main', key: 'F', variableType: 'Float', floatValue: 1.5 },
        { flowchartName: 'Main', key: 'B', variableType: 'Boolean', boolValue: true },
        { flowchartName: 'Main', key: 'S', variableType: 'String', stringValue: 'orig' },
      ],
    };

    // Valid coercions
    applyDeltasFn(coerceRoot, [
      { tabId: 'flow_Main', key: 'fv~savedVariables~Main~I~0~intValue', rawVal: '42.9' },
      { tabId: 'flow_Main', key: 'fv~savedVariables~Main~F~0~floatValue', rawVal: -0 },
      { tabId: 'flow_Main', key: 'fv~savedVariables~Main~B~0~boolValue', rawVal: '  FALSE  ' },
      { tabId: 'flow_Main', key: 'fv~savedVariables~Main~S~0~stringValue', rawVal: null },
    ]);
    assert.equal(coerceRoot.savedVariables[0].intValue, 42);
    assert.equal(coerceRoot.savedVariables[1].floatValue, 0);
    assert.equal(Object.is(coerceRoot.savedVariables[1].floatValue, -0), false);
    assert.equal(coerceRoot.savedVariables[2].boolValue, false);
    assert.equal(coerceRoot.savedVariables[3].stringValue, '');

    applyDeltasFn(coerceRoot, [
      { tabId: 'flow_Main', key: 'fv~savedVariables~Main~B~0~boolValue', rawVal: ' True ' },
      { tabId: 'flow_Main', key: 'fv~savedVariables~Main~S~0~stringValue', rawVal: undefined },
    ]);
    assert.equal(coerceRoot.savedVariables[2].boolValue, true);
    assert.equal(coerceRoot.savedVariables[3].stringValue, '');

    applyDeltasFn(coerceRoot, [
      { tabId: 'flow_Main', key: 'fv~savedVariables~Main~B~0~boolValue', rawVal: 0 },
    ]);
    assert.equal(coerceRoot.savedVariables[2].boolValue, false);
    applyDeltasFn(coerceRoot, [
      { tabId: 'flow_Main', key: 'fv~savedVariables~Main~B~0~boolValue', rawVal: 1 },
    ]);
    assert.equal(coerceRoot.savedVariables[2].boolValue, true);

    // Invalid coercions across numeric and boolean
    const badNumericAndBool: unknown[] = [
      '',
      '   ',
      Number.NaN,
      Number.POSITIVE_INFINITY,
      'not-a-number',
      [],
      {},
      Symbol('secret_sym'),
      Object.create(null),
      null,
      undefined,
    ];
    for (const badVal of badNumericAndBool) {
      spy.reset();
      applyDeltasFn(
        coerceRoot,
        [
          { tabId: 'flow_Main', key: 'fv~savedVariables~Main~I~0~intValue', rawVal: badVal },
          { tabId: 'flow_Main', key: 'fv~savedVariables~Main~F~0~floatValue', rawVal: badVal },
          { tabId: 'flow_Main', key: 'fv~savedVariables~Main~B~0~boolValue', rawVal: badVal },
        ],
        spy.logger
      );
      assert.equal(coerceRoot.savedVariables[0].intValue, 42);
      assert.equal(coerceRoot.savedVariables[1].floatValue, 0);
      assert.equal(coerceRoot.savedVariables[2].boolValue, true);
      assert.equal(spy.warnCalls.length, 3);
      assertNoSecretLeak(spy.warnCalls, ['not-a-number', 'secret_sym']);
    }
    // Non-binary numbers rejected on boolean slots
    for (const badBoolNum of [2, -1]) {
      spy.reset();
      applyDeltasFn(
        coerceRoot,
        [{ tabId: 'flow_Main', key: 'fv~savedVariables~Main~B~0~boolValue', rawVal: badBoolNum }],
        spy.logger
      );
      assert.equal(coerceRoot.savedVariables[2].boolValue, true);
      assert.equal(spy.warnCalls.length, 1);
    }
    // Invalid string coercions (non-primitives & non-finite numbers)
    for (const badStrVal of [Number.NaN, Number.POSITIVE_INFINITY, [], {}, Symbol('secret_sym'), Object.create(null)]) {
      spy.reset();
      applyDeltasFn(
        coerceRoot,
        [{ tabId: 'flow_Main', key: 'fv~savedVariables~Main~S~0~stringValue', rawVal: badStrVal }],
        spy.logger
      );
      assert.equal(coerceRoot.savedVariables[3].stringValue, '');
      assert.equal(spy.warnCalls.length, 1);
      assertNoSecretLeak(spy.warnCalls, ['secret_sym']);
    }

    // Distinct warning messages across rejected meta~, inactive/mismatched fv~, unmatched fv~, non-finite refusal, and coercion rejection
    const telemetryRoot = {
      saveDate: '2026-01-01',
      savedVariables: [
        { flowchartName: 'Main', key: 'I', variableType: 'Integer', intValue: 10 },
        { flowchartName: 'Main', key: 'Inf', variableType: 'Float', floatValue: Number.POSITIVE_INFINITY },
      ],
    };
    spy.reset();
    applyDeltasFn(
      telemetryRoot,
      [
        { tabId: 'save-info', key: 'meta~missing', rawVal: 'SECRET_VAL' },
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~I~0~floatValue', rawVal: 1.5 }, // inactive slot on Integer
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~NoSuch~0~intValue', rawVal: 5 }, // unmatched
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~Inf~0~floatValue', rawVal: 5 }, // non-finite
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~I~0~intValue', rawVal: 'SECRET_VAL' }, // coercion
      ],
      spy.logger
    );
    const messages = new Set(spy.warnCalls.map((c) => c.message));
    assert.equal(spy.warnCalls.length, 5);
    assert.equal(messages.size, 5);
    assertNoSecretLeak(spy.warnCalls, ['SECRET_VAL']);

    // Throwing EngineLogger.warn does not abort subsequent finite sibling mutations (safeLog isolation)
    const throwingLogger: EngineLogger = {
      debug() {},
      info() {},
      warn() {
        throw new Error('logger exploded');
      },
      error() {},
    };
    const resilientRoot = {
      savedVariables: [
        { flowchartName: 'Main', key: 'Bad', variableType: 'Float', floatValue: Number.POSITIVE_INFINITY },
        { flowchartName: 'Main', key: 'Good', variableType: 'Integer', intValue: 1 },
      ],
    };
    applyDeltasFn(
      resilientRoot,
      [
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~Bad~0~floatValue', rawVal: 5 },
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~Good~0~intValue', rawVal: 42 },
      ],
      throwingLogger
    );
    assert.equal(Object.is(resilientRoot.savedVariables[0].floatValue, Number.POSITIVE_INFINITY), true);
    assert.equal(resilientRoot.savedVariables[1].intValue, 42);
  });

  it('enforces visit-budget bounds, independent per-pass 60k-record regimes, direct unmasked cancellation, batch scale, and CJS frozen dialect parity', async () => {
    assert.ok(FungusTypedVariablesDialect.applyDeltas);
    const applyDeltasFn = FungusTypedVariablesDialect.applyDeltas;

    // 1. Fail-closed 100_001-element matcher overflow & O(1) save-info:meta~ fast-path bypass
    const sharedIntRec = { flowchartName: 'Main', key: 'HP', variableType: 'Integer', intValue: 1 };
    const oversized100001 = {
      saveDate: '2026-01-01',
      savedVariables: new Array(100_001).fill(sharedIntRec),
    };

    const isFungusValidationOverflow = (err: unknown): boolean =>
      err instanceof SaveCodecError &&
      err.code === 'SAVE_VISIT_LIMIT_EXCEEDED' &&
      err.meta?.limitVisits === 100_000 &&
      err.message.includes('Fungus schema validation exceeded maximum node visit limit');

    assert.throws(() => resolveJsonSchemaDialect(oversized100001), isFungusValidationOverflow);
    assert.throws(() => FungusTypedVariablesDialect.match(oversized100001), isFungusValidationOverflow);
    assert.throws(() => extractSaveSchema('pure-json', oversized100001), isFungusValidationOverflow);

    // Step 1 O(1) save-info:meta~ fast-path bypasses partitionFungusRoot on oversized100001
    applyDeltasFn(oversized100001, [
      { tabId: 'save-info', key: 'meta~saveDate', rawVal: '2026-03-01' },
    ]);
    assert.equal(oversized100001.saveDate, '2026-03-01');

    // Non-meta~ applyDeltas fails closed on oversized100001
    assert.throws(
      () =>
        applyDeltasFn(oversized100001, [
          { tabId: 'flow_Main', key: 'fv~savedVariables~Main~HP~0~intValue', rawVal: 2 },
        ]),
      (err: unknown) =>
        err instanceof SaveCodecError &&
        err.code === 'SAVE_VISIT_LIMIT_EXCEEDED' &&
        err.meta?.limitVisits === 100_000
    );

    // 2. Per-emitted-slot visit bounds: 60k ints + sibling OK; 25k Colors OK; 25k Colors + 1 scalar / 30k Colors / combined > 100k fail fast
    const sixtyKExtract = {
      savedVariables: new Array(60_000).fill(sharedIntRec),
      extra: { a: 1 },
    };
    const sixtyKDto = extractSaveSchema('pure-json', sixtyKExtract);
    assert.equal(sixtyKDto.fields.length, 60_001);

    const sharedColorRec = {
      flowchartName: 'Main',
      key: 'Col',
      variableType: 'Color',
      colorValue: { r: 1, g: 0, b: 0, a: 1 },
    };
    const exactColorDto = extractSaveSchema('pure-json', {
      savedVariables: new Array(25_000).fill(sharedColorRec),
    });
    assert.equal(exactColorDto.fields.length, 100_000);

    const isVisitLimitError = (err: unknown): boolean =>
      err instanceof SaveCodecError &&
      err.code === 'SAVE_VISIT_LIMIT_EXCEEDED' &&
      err.meta?.limitVisits === 100_000 &&
      /maximum node visit limit/i.test(err.message);

    assert.throws(
      () =>
        extractSaveSchema('pure-json', {
          saveDate: '2026-01-01',
          savedVariables: new Array(25_000).fill(sharedColorRec),
        }),
      isVisitLimitError
    );
    assert.throws(
      () =>
        extractSaveSchema('pure-json', {
          savedVariables: new Array(30_000).fill(sharedColorRec),
        }),
      isVisitLimitError
    );
    assert.throws(
      () =>
        extractSaveSchema('pure-json', {
          savedVariables: new Array(25_000).fill(sharedColorRec),
          sibling: { a: 1 },
        }),
      isVisitLimitError
    );

    // Verify legacy positional callers of SaveCodecError and JsonSchemaDialect methods remain compatible
    const legacyErr = new SaveCodecError('legacy', 'PARSE_FAILED', { cause: new Error('c') });
    assert.equal(legacyErr.meta, undefined);
    assert.ok(legacyErr.cause instanceof Error);

    // Verify allowLargeSaves / explicit maxNodeVisits forwarding across match, extract, applyDelta, applyDeltas
    assert.equal(
      FungusTypedVariablesDialect.match(oversized100001, { allowLargeSaves: true }),
      true
    );
    assert.equal(
      YumeEngine.resolveJsonSchemaDialect(oversized100001, undefined, undefined, {
        allowLargeSaves: true,
      }).id,
      'fungus-typed-variables'
    );
    assert.throws(
      () => FungusTypedVariablesDialect.match(oversized100001, { maxNodeVisits: 50 }),
      (err: unknown) =>
        err instanceof SaveCodecError &&
        err.code === 'SAVE_VISIT_LIMIT_EXCEEDED' &&
        err.meta?.limitVisits === 50
    );

    const largeSingleTarget = new Array<Record<string, unknown>>(100_001);
    for (let i = 0; i < 100_001; i += 1) {
      largeSingleTarget[i] =
        i === 0 || i === 100_000
          ? { flowchartName: 'Main', key: `Big${i}`, variableType: 'Integer', intValue: i }
          : sharedIntRec;
    }
    const largeFungusRoot = { savedVariables: largeSingleTarget };
    const largeDto = extractSaveSchema('pure-json', largeFungusRoot, { allowLargeSaves: true });
    assert.equal(largeDto.fields.length, 100_001);

    FungusTypedVariablesDialect.applyDelta(
      largeFungusRoot,
      'flow_Main',
      'fv~savedVariables~Main~Big100000~0~intValue',
      777,
      undefined,
      { allowLargeSaves: true }
    );
    assert.equal(largeFungusRoot.savedVariables[100_000].intValue, 777);

    applyDeltasFn(
      largeFungusRoot,
      [
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~Big0~0~intValue', rawVal: 123 },
        { tabId: 'flow_Main', key: 'fv~savedVariables~Main~Big100000~0~intValue', rawVal: 456 },
      ],
      undefined,
      { allowLargeSaves: true }
    );
    assert.equal(largeFungusRoot.savedVariables[0].intValue, 123);
    assert.equal(largeFungusRoot.savedVariables[100_000].intValue, 456);

    assert.throws(
      () =>
        FungusTypedVariablesDialect.applyDelta(
          largeFungusRoot,
          'flow_Main',
          'fv~savedVariables~Main~Big100000~0~intValue',
          999,
          undefined,
          { maxNodeVisits: 50 }
        ),
      (err: unknown) =>
        err instanceof SaveCodecError &&
        err.code === 'SAVE_VISIT_LIMIT_EXCEEDED' &&
        err.meta?.limitVisits === 50
    );

    // 3. Independent per-pass 60_000-record write-back across all 4 sub-cases (fvCount >= 2, === 1, mixed 1 + sibling, === 0)
    const createSixtyKWriteRoot = () => {
      const records = new Array<Record<string, unknown>>(60_000);
      for (let i = 0; i < 60_000; i += 1) {
        records[i] =
          i === 0 || i === 59_999
            ? { flowchartName: 'Main', key: `Var${i}`, variableType: 'Integer', intValue: i }
            : sharedIntRec;
      }
      return {
        savedVariables: records,
        flow_Sibling: { score: 1 },
      };
    };

    // (a) fvCount >= 2 with flow_-prefixed sibling prepended ahead of fv~ updates
    const rootA = createSixtyKWriteRoot();
    applyDeltasFn(rootA, [
      { tabId: 'flow_Sibling', key: 'score', rawVal: 2 },
      { tabId: 'flow_Main', key: 'fv~savedVariables~Main~Var0~0~intValue', rawVal: 111 },
      { tabId: 'flow_Main', key: 'fv~savedVariables~Main~Var59999~0~intValue', rawVal: 999 },
    ]);
    assert.equal(rootA.flow_Sibling.score, 2);
    assert.equal(rootA.savedVariables[0].intValue, 111);
    assert.equal(rootA.savedVariables[59_999].intValue, 999);

    // (b) fvCount === 1 via applyDelta targeting tail record 59_999
    const rootB = createSixtyKWriteRoot();
    FungusTypedVariablesDialect.applyDelta(
      rootB,
      'flow_Main',
      'fv~savedVariables~Main~Var59999~0~intValue',
      888
    );
    assert.equal(rootB.savedVariables[59_999].intValue, 888);

    // (c) mixed fvCount === 1 (targeting 59_999) + 1 Step 4 flow_-prefixed sibling update
    const rootC = createSixtyKWriteRoot();
    applyDeltasFn(rootC, [
      { tabId: 'flow_Main', key: 'fv~savedVariables~Main~Var59999~0~intValue', rawVal: 777 },
      { tabId: 'flow_Sibling', key: 'score', rawVal: 2 },
    ]);
    assert.equal(rootC.savedVariables[59_999].intValue, 777);
    assert.equal(rootC.flow_Sibling.score, 2);

    // (d) fvCount === 0 flow_-prefixed sibling-only update
    const rootD = createSixtyKWriteRoot();
    applyDeltasFn(rootD, [{ tabId: 'flow_Sibling', key: 'score', rawVal: 2 }]);
    assert.equal(rootD.flow_Sibling.score, 2);

    // 4. Direct unmasked FungusTypedVariablesDialect.extract cancellation contracts
    // 4a. partitionFungusRoot mid-array-loop cancellation (zero addField calls)
    {
      let cancelled = false;
      let secondRecordInspected = false;
      let cancelTrueCalls = 0;
      let addFieldCalls = 0;

      const record0: Record<string, unknown> = {
        flowchartName: 'Main',
        key: 'Inactive0',
        stringValue: '',
        get variableType(): string {
          cancelled = true;
          return 'GameObject';
        },
      };
      const record1: Record<string, unknown> = {
        flowchartName: 'Main',
        key: 'Inactive1',
        stringValue: '',
        get variableType(): string {
          secondRecordInspected = true;
          return 'GameObject';
        },
      };

      assert.throws(
        () => {
          FungusTypedVariablesDialect.extract(
            { savedVariables: [record0, record1] },
            {
              addField: () => {
                addFieldCalls += 1;
              },
              setTabLabel: () => {},
              shouldCancel: () => {
                if (cancelled) {
                  cancelTrueCalls += 1;
                }
                return cancelled;
              },
            }
          );
        },
        (err: unknown) =>
          err instanceof SaveCodecError &&
          err.code === 'PARSE_FAILED' &&
          err.message === 'Save schema extraction cancelled by user'
      );
      assert.equal(addFieldCalls, 0);
      assert.equal(secondRecordInspected, false);
      assert.equal(cancelTrueCalls, 1);
    }

    // 4b. Inactive-record-loop cancellation before isActiveFungusRecord
    {
      let cancelled = false;
      let inactiveInspectedAfterCancel = false;
      let addFieldCalls = 0;

      const activeRecord0 = {
        flowchartName: 'Main',
        key: 'Active0',
        variableType: 'Integer',
        intValue: 1,
      };
      const inactiveRecord1: Record<string, unknown> = {
        flowchartName: 'Main',
        key: 'Inactive1',
        stringValue: '',
        get variableType(): string {
          if (cancelled) {
            inactiveInspectedAfterCancel = true;
          }
          return 'GameObject';
        },
      };

      assert.throws(
        () => {
          FungusTypedVariablesDialect.extract(
            { savedVariables: [activeRecord0, inactiveRecord1] },
            {
              addField: () => {
                addFieldCalls += 1;
                cancelled = true;
              },
              setTabLabel: () => {},
              shouldCancel: () => cancelled,
            }
          );
        },
        (err: unknown) =>
          err instanceof SaveCodecError &&
          err.code === 'PARSE_FAILED' &&
          err.message === 'Save schema extraction cancelled by user'
      );
      assert.equal(addFieldCalls, 1);
      assert.equal(inactiveInspectedAfterCancel, false);
    }

    // 5. Batch scale (2,100 variables, 210 mixed updates) & CJS frozen dialect parity
    const scaleRecords = Array.from({ length: 2_100 }, (_, i) => ({
      flowchartName: `Flow${i % 10}`,
      key: `Var_${i}`,
      variableType: 'Integer',
      intValue: i,
    }));
    const scalePayload = {
      saveDate: '2026-01-01',
      savedVariables: scaleRecords,
      sibling: { counter: 0 },
    };
    const scaleUpdates: Record<string, number | string | boolean> = {
      'save-info:meta~saveDate': '2026-12-31',
      'sibling:counter': 42,
      'savedVariables:[0].key': 'BYPASS_REJECTED',
      'variables:saveDate': 'BYPASS_REJECTED',
    };
    for (let i = 0; i < 206; i += 1) {
      const idx = i * 10;
      const flow = `Flow${idx % 10}`;
      scaleUpdates[`flow_${flow}:fv~savedVariables~${flow}~Var_${idx}~0~intValue`] = idx + 10_000;
    }

    const scaleUpdatedBuf = await applySaveUpdates(
      'pure-json',
      Buffer.from(JSON.stringify(scalePayload), 'utf8'),
      scaleUpdates
    );
    const scaleDec = await decodeSaveFile('pure-json', scaleUpdatedBuf);
    assert.equal(scaleDec.saveDate, '2026-12-31');
    assert.equal(scaleDec.sibling.counter, 42);
    assert.equal(scaleDec.savedVariables[0].key, 'Var_0');
    for (let i = 0; i < 206; i += 1) {
      const idx = i * 10;
      assert.equal(scaleDec.savedVariables[idx].intValue, idx + 10_000);
    }
    assert.equal(scaleDec.savedVariables[1].intValue, 1);

    // CJS frozen dialect parity & cjs.SaveCodecError identity
    assert.equal(Object.isFrozen(JSON_SCHEMA_DIALECTS), true);
    assert.equal(Object.isFrozen(cjsEngine.JSON_SCHEMA_DIALECTS), true);
    assert.equal(Object.isFrozen(FungusTypedVariablesDialect), true);
    assert.equal(Object.isFrozen(cjsEngine.FungusTypedVariablesDialect), true);
    assert.deepEqual(
      JSON_SCHEMA_DIALECTS.map((d) => d.id),
      ['fungus-typed-variables', 'generic-json']
    );
    assert.deepEqual(
      cjsEngine.JSON_SCHEMA_DIALECTS.map((d) => d.id),
      ['fungus-typed-variables', 'generic-json']
    );
    assert.throws(
      () => cjsEngine.FungusTypedVariablesDialect.match(oversized100001),
      (err: unknown) =>
        err instanceof cjsEngine.SaveCodecError &&
        err.code === 'SAVE_VISIT_LIMIT_EXCEEDED' &&
        err.meta?.limitVisits === 100_000
    );
  });
});
