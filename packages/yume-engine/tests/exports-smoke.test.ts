import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as esmExports from '../dist/index.js';
import {
  YumeEngine,
  SaveCodecError,
  JSON_SCHEMA_DIALECTS,
  FungusTypedVariablesDialect,
  GenericJsonDialect,
  resolveJsonSchemaDialect,
  extractGenericJsonSchema,
  applyGenericJsonDelta,
  type AddSaveFieldFn,
  type SetSaveTabLabelFn,
  type JsonDialectExtractContext,
  type JsonSchemaDeltaEntry,
  type JsonSchemaDialect,
  type GenericJsonExtractOptions,
  type GenericJsonDeltaOptions,
  type SaveSchemaOptions,
  type SaveCodecOptions,
  type EngineLogger,
  type OsRootKind,
  type OsRootEntry,
  type CollectAppDataRootsOptions,
  type GodotProjectMetadata,
} from '../dist/index.js';
import type {
  IFileSystem,
  IWritableFileSystem,
  PlatformType,
  SaveEngineFamily,
  AddSaveFieldFn as SubpathAddSaveFieldFn,
  SetSaveTabLabelFn as SubpathSetSaveTabLabelFn,
  JsonDialectExtractContext as SubpathJsonDialectExtractContext,
  JsonSchemaDeltaEntry as SubpathJsonSchemaDeltaEntry,
  JsonSchemaDialect as SubpathJsonSchemaDialect,
  GenericJsonExtractOptions as SubpathGenericJsonExtractOptions,
  GenericJsonDeltaOptions as SubpathGenericJsonDeltaOptions,
  SaveSchemaOptions as SubpathSaveSchemaOptions,
  SaveCodecOptions as SubpathSaveCodecOptions,
} from '../dist/types.js';

const require = createRequire(import.meta.url);
const cjsExports = require('../dist/index.cjs') as Record<string, unknown>;
const esmEngine = esmExports;
const cjsEngine = cjsExports as typeof esmExports;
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

// Non-executed compile-time contract checks enforced by `tsc --noEmit -p tsconfig.test.json`
const _assertDialectContracts = (
  addField: AddSaveFieldFn,
  setTabLabel: SetSaveTabLabelFn,
  ctx: JsonDialectExtractContext,
  entry: JsonSchemaDeltaEntry,
  dialect: JsonSchemaDialect,
  extractOpts: GenericJsonExtractOptions,
  deltaOpts: GenericJsonDeltaOptions,
  schemaOpts: SaveSchemaOptions,
  codecOpts: SaveCodecOptions,
  logger: EngineLogger
): void => {
  // Subpath type equivalence (bidirectional assignability)
  const _subAddField: SubpathAddSaveFieldFn = addField;
  const _mainAddField: AddSaveFieldFn = _subAddField;
  const _subSetTabLabel: SubpathSetSaveTabLabelFn = setTabLabel;
  const _mainSetTabLabel: SetSaveTabLabelFn = _subSetTabLabel;
  const _subCtx: SubpathJsonDialectExtractContext = ctx;
  const _mainCtx: JsonDialectExtractContext = _subCtx;
  const _subEntry: SubpathJsonSchemaDeltaEntry = entry;
  const _mainEntry: JsonSchemaDeltaEntry = _subEntry;
  const _subDialect: SubpathJsonSchemaDialect = dialect;
  const _mainDialect: JsonSchemaDialect = _subDialect;
  const _subExtractOpts: SubpathGenericJsonExtractOptions = extractOpts;
  const _mainExtractOpts: GenericJsonExtractOptions = _subExtractOpts;
  const _subDeltaOpts: SubpathGenericJsonDeltaOptions = deltaOpts;
  const _mainDeltaOpts: GenericJsonDeltaOptions = _subDeltaOpts;
  const _subSchemaOpts: SubpathSaveSchemaOptions = schemaOpts;
  const _mainSchemaOpts: SaveSchemaOptions = _subSchemaOpts;
  const _subCodecOpts: SubpathSaveCodecOptions = codecOpts;
  const _mainCodecOpts: SaveCodecOptions = _subCodecOpts;

  // satisfies checks
  const _validCtx = {
    addField: _mainAddField,
    setTabLabel: _mainSetTabLabel,
    shouldCancel: () => false,
    logger,
  } satisfies JsonDialectExtractContext;
  const _validEntry = {
    tabId: 'variables',
    key: 'hp',
    rawVal: 10,
  } satisfies JsonSchemaDeltaEntry;
  const _validDialect = {
    id: 'custom',
    match: () => true,
    extract: () => {},
    applyDelta: () => {},
    applyDeltas: () => {},
  } satisfies JsonSchemaDialect;
  const _validExtractOpts = {
    excludedRootKeys: new Set(['meta']),
    reservedTabIds: new Set(['save-info']),
    initialVisits: 10,
  } satisfies GenericJsonExtractOptions;
  const _validDeltaOpts = {
    excludedRootKeys: new Set(['meta']),
    reservedTabIds: new Set(['save-info']),
  } satisfies GenericJsonDeltaOptions;
  const _validSchemaOpts = {
    dialects: [_validDialect],
  } satisfies SaveSchemaOptions;
  const _validCodecOpts = {
    dialects: [_validDialect],
  } satisfies SaveCodecOptions;

  // readonly mutation checks
  // @ts-expect-error: JSON_SCHEMA_DIALECTS is readonly
  JSON_SCHEMA_DIALECTS.push(_validDialect);
  // @ts-expect-error: JsonSchemaDialect.id is readonly
  _mainDialect.id = 'mutated';
  // @ts-expect-error: JsonDialectExtractContext.addField is readonly
  _mainCtx.addField = addField;
  // @ts-expect-error: JsonDialectExtractContext.setTabLabel is readonly
  _mainCtx.setTabLabel = setTabLabel;
  // @ts-expect-error: JsonSchemaDeltaEntry.tabId is readonly
  _mainEntry.tabId = 'x';
  // @ts-expect-error: GenericJsonExtractOptions.initialVisits is readonly
  _mainExtractOpts.initialVisits = 5;
  // @ts-expect-error: GenericJsonDeltaOptions.reservedTabIds is readonly
  _mainDeltaOpts.reservedTabIds = new Set();
  // @ts-expect-error: SaveSchemaOptions.dialects is readonly
  _mainSchemaOpts.dialects = [];
  // @ts-expect-error: SaveCodecOptions.dialects is readonly
  _mainCodecOpts.dialects = [];

  // excess-property checks (zero loose index signatures)
  const _badCtx: JsonDialectExtractContext = {
    addField,
    setTabLabel,
    // @ts-expect-error: excess property on JsonDialectExtractContext
    extraProp: 1,
  };
  const _badEntry: JsonSchemaDeltaEntry = {
    tabId: 'variables',
    key: 'hp',
    rawVal: 1,
    // @ts-expect-error: excess property on JsonSchemaDeltaEntry
    extraProp: 1,
  };
  const _badDialect: JsonSchemaDialect = {
    id: 'x',
    match: () => false,
    extract: () => {},
    applyDelta: () => {},
    // @ts-expect-error: excess property on JsonSchemaDialect
    extraProp: 1,
  };
  const _badExtractOpts: GenericJsonExtractOptions = {
    // @ts-expect-error: excess property on GenericJsonExtractOptions
    extraProp: 1,
  };
  const _badDeltaOpts: GenericJsonDeltaOptions = {
    // @ts-expect-error: excess property on GenericJsonDeltaOptions
    extraProp: 1,
  };
  const _badSchemaOpts: SaveSchemaOptions = {
    dialects: [_validDialect],
    // @ts-expect-error: excess property on SaveSchemaOptions
    extraProp: 1,
  };
  const _badCodecOpts: SaveCodecOptions = {
    dialects: [_validDialect],
    // @ts-expect-error: excess property on SaveCodecOptions
    extraProp: 1,
  };

  // Optional 3rd logger?: EngineLogger parameter checks on both resolveJsonSchemaDialect & YumeEngine facade
  const _r1: JsonSchemaDialect = resolveJsonSchemaDialect({}, [_validDialect], logger);
  const _r2: JsonSchemaDialect = YumeEngine.resolveJsonSchemaDialect({}, [_validDialect], logger);
  // @ts-expect-error: 3rd argument to resolveJsonSchemaDialect must be EngineLogger | undefined
  resolveJsonSchemaDialect({}, [_validDialect], 123);
  // @ts-expect-error: 3rd argument to YumeEngine.resolveJsonSchemaDialect must be EngineLogger | undefined
  YumeEngine.resolveJsonSchemaDialect({}, [_validDialect], 123);

  void [
    _validCtx,
    _validEntry,
    _validExtractOpts,
    _validDeltaOpts,
    _validSchemaOpts,
    _validCodecOpts,
    _badCtx,
    _badEntry,
    _badDialect,
    _badExtractOpts,
    _badDeltaOpts,
    _badSchemaOpts,
    _badCodecOpts,
    _r1,
    _r2,
  ];
};
void _assertDialectContracts;

describe('ESM / CJS / Subpath & Type Contracts', () => {
  it('exports frozen JSON_SCHEMA_DIALECTS, frozen GenericJsonDialect, resolver, and generic helpers identically across ESM and CJS', () => {
    assert.equal(Object.isFrozen(JSON_SCHEMA_DIALECTS), true);
    assert.equal(Object.isFrozen(cjsEngine.JSON_SCHEMA_DIALECTS), true);
    assert.equal(Object.isFrozen(GenericJsonDialect), true);
    assert.equal(Object.isFrozen(cjsEngine.GenericJsonDialect), true);

    assert.equal(JSON_SCHEMA_DIALECTS.length, 2);
    assert.equal(JSON_SCHEMA_DIALECTS[0], FungusTypedVariablesDialect);
    assert.equal(JSON_SCHEMA_DIALECTS[1], GenericJsonDialect);
    assert.equal(cjsEngine.JSON_SCHEMA_DIALECTS.length, 2);
    assert.equal(cjsEngine.JSON_SCHEMA_DIALECTS[0], cjsEngine.FungusTypedVariablesDialect);
    assert.equal(cjsEngine.JSON_SCHEMA_DIALECTS[1], cjsEngine.GenericJsonDialect);
    assert.equal(GenericJsonDialect.id, 'generic-json');
    assert.equal(cjsEngine.GenericJsonDialect.id, 'generic-json');

    assert.equal(typeof resolveJsonSchemaDialect, 'function');
    assert.equal(typeof cjsEngine.resolveJsonSchemaDialect, 'function');
    assert.equal(typeof YumeEngine.resolveJsonSchemaDialect, 'function');
    assert.equal(typeof cjsEngine.YumeEngine.resolveJsonSchemaDialect, 'function');
    assert.equal(typeof extractGenericJsonSchema, 'function');
    assert.equal(typeof cjsEngine.extractGenericJsonSchema, 'function');
    assert.equal(typeof applyGenericJsonDelta, 'function');
    assert.equal(typeof cjsEngine.applyGenericJsonDelta, 'function');

    assert.equal(resolveJsonSchemaDialect({ hp: 10 }), GenericJsonDialect);
    assert.equal(YumeEngine.resolveJsonSchemaDialect({ hp: 10 }), GenericJsonDialect);
    assert.equal(cjsEngine.resolveJsonSchemaDialect({ hp: 10 }), cjsEngine.GenericJsonDialect);
    assert.equal(
      cjsEngine.YumeEngine.resolveJsonSchemaDialect({ hp: 10 }),
      cjsEngine.GenericJsonDialect
    );

    // readSafeDialectId MUST remain package-private
    assert.equal('readSafeDialectId' in esmEngine, false);
    assert.equal('readSafeDialectId' in cjsEngine, false);

    // app-data-denylist internals MUST remain package-private
    assert.equal('APP_DATA_DENYLIST' in esmEngine, false);
    assert.equal('APP_DATA_DENYLIST' in cjsEngine, false);
    assert.equal('DENIED_BRAND_PREFIXES' in esmEngine, false);
    assert.equal('DENIED_BRAND_PREFIXES' in cjsEngine, false);
    assert.equal('isDeniedAppDataName' in esmEngine, false);
    assert.equal('isDeniedAppDataName' in cjsEngine, false);

    // Ticket 01 public save-resolver helper exports parity
    assert.equal(typeof esmEngine.normalizeUnicodeExact, 'function');
    assert.equal(typeof cjsEngine.normalizeUnicodeExact, 'function');
    assert.equal(typeof esmEngine.collectAppDataRoots, 'function');
    assert.equal(typeof cjsEngine.collectAppDataRoots, 'function');
    assert.equal(typeof esmEngine.hasRealSaveFiles, 'function');
    assert.equal(typeof cjsEngine.hasRealSaveFiles, 'function');

    // Ticket 02 preserved heuristics public exports parity & private helper hiding
    for (const name of [
      'SAVE_DIR_NAMES',
      'GENERIC_SAVE_EXTENSIONS',
      'isDirectory',
      'scanDirectoryForSaveFiles',
      'deepenSaveFolder',
      'rankSaveCandidates',
      'heuristicSaveScan',
      'appDataFuzzyMatch',
    ] as const) {
      assert.notEqual((esmEngine as Record<string, unknown>)[name], undefined, `Expected ESM export ${name}`);
      assert.notEqual((cjsEngine as Record<string, unknown>)[name], undefined, `Expected CJS export ${name}`);
    }
    assert.equal('matchStemScore' in esmEngine, false);
    assert.equal('matchStemScore' in cjsEngine, false);
    assert.equal('hasRoamingSaveFileEvidence' in esmEngine, false);
    assert.equal('hasRoamingSaveFileEvidence' in cjsEngine, false);

    // Ticket 03 Godot metadata reader public exports parity
    for (const name of [
      'parseProjectGodotText',
      'parseGodotProjectBinary',
      'readGodotProjectMetadata',
    ] as const) {
      assert.equal(typeof (esmEngine as Record<string, unknown>)[name], 'function', `Expected ESM fn ${name}`);
      assert.equal(typeof (cjsEngine as Record<string, unknown>)[name], 'function', `Expected CJS fn ${name}`);
    }
    for (const name of [
      'MAX_GODOT_CONFIG_BYTES',
      'MAX_PCK_FILE_COUNT',
      'MAX_PCK_PATH_BYTES',
      'MAX_PCK_DIR_BYTES',
      'PCK_DIR_CHUNK_BYTES',
    ] as const) {
      assert.equal(typeof (esmEngine as Record<string, unknown>)[name], 'number', `Expected ESM number ${name}`);
      assert.equal(typeof (cjsEngine as Record<string, unknown>)[name], 'number', `Expected CJS number ${name}`);
    }
    const _godotMeta: GodotProjectMetadata = { useCustomUserDir: true, source: 'project.godot' };
    void _godotMeta;

    const _kind: OsRootKind = 'linux-xdg';
    const _entry: OsRootEntry = { path: '/x', source: 'appdata', kind: _kind };
    const _opts: CollectAppDataRootsOptions = { includeUnscopedWineRoaming: true };
    void [_entry, _opts];
  });

  it('throws cjs.SaveCodecError with SAVE_VISIT_LIMIT_EXCEEDED on cjs.extractGenericJsonSchema initialVisits overflow', () => {
    assert.throws(
      () => {
        cjsEngine.extractGenericJsonSchema({}, () => {}, undefined, { initialVisits: 100_001 });
      },
      (err: unknown) =>
        err instanceof cjsEngine.SaveCodecError &&
        err.code === 'SAVE_VISIT_LIMIT_EXCEEDED' &&
        err.meta?.limitVisits === 100_000
    );

    assert.throws(
      () => {
        extractGenericJsonSchema({}, () => {}, undefined, { initialVisits: 100_001 });
      },
      (err: unknown) =>
        err instanceof SaveCodecError &&
        err.code === 'SAVE_VISIT_LIMIT_EXCEEDED' &&
        err.meta?.limitVisits === 100_000
    );
  });
});
