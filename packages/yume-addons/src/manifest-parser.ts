import path from 'node:path';
import type {
  EngineCompatibilityRule,
  EngineCompatibilityRules,
  F95EngineTag,
} from '@yumeshelf/engine';
import { AddonError } from './errors.js';
import {
  RESERVED_ACTIONS_TAB_TOKEN,
  assertNoItemPathOverlaps,
  parseCleanOnExitDefault,
  parseDirectorySwap,
  parseItemsSchema,
  parsePinnedActions,
  preExtractSwapBackupSuffix,
} from './items-manifest-parser.js';
import type {
  AddonActionInputField,
  AddonActionProgressFormat,
  AddonActionSpec,
  AddonCategory,
  AddonConfigField,
  AddonCredentialField,
  AddonFieldVisibilityRule,
  AddonManifest,
  AddonManifestBase,
  AddonStrategy,
  AddonTaskRuntime,
  AddonVariantAsset,
  ExternalExecutableSpec,
  ShimTemplateSpec,
} from './types.js';

const ADDON_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/;
const ACTION_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const CREDENTIAL_KEY_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const CREDENTIAL_ENV_VAR_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;
const MAX_CREDENTIAL_FIELDS = 16;
const SHA256_PATTERN = /^[a-fA-F0-9]{64}$/;
const BLOCKED_TASK_SCRIPT_EXT = /\.(?:bat|cmd)$/i;
const ALLOWED_NODE_TASK_SCRIPT_EXT = /\.(?:mjs|cjs|js)$/i;
const MAX_ARGS_TEMPLATE_LENGTH = 64;
const MAX_ARG_TEMPLATE_ITEM_CHARS = 1024;
const MAX_PROGRESS_REGEX_CHARS = 255;
const SEMVER_MAX_LENGTH = 256;
const SEMVER_NUMERIC_ID = /^(?:0|[1-9][0-9]*)$/;
const SEMVER_PRERELEASE_ID = /^[0-9A-Za-z-]+$/;
const SEMVER_BUILD_ID = /^[0-9A-Za-z-]+$/;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const BLOCKED_CREDENTIAL_ENV_EXACT = new Set([
  'PATH',
  'PATHEXT',
  'NODE_OPTIONS',
  'NODE_EXTRA_CA_CERTS',
  'ELECTRON_RUN_AS_NODE',
  'COMSPEC',
  'SYSTEMROOT',
  'WINDIR',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'PYTHONPATH',
  'PYTHONSTARTUP',
  'BASH_ENV',
  'ENV',
  'IFS',
  'OPENSSL_CONF',
  'YUMESHELF_GAME_EXE',
  'YUMESHELF_GAME_DIR',
  'YUMESHELF_GAME_KEY',
  'YUMESHELF_HOST_PID',
  'YUMESHELF_ADDON_DATA_DIR',
  'YUMESHELF_EXTERNAL_EXE',
]);

export function isBlockedCredentialEnvVar(name: string): boolean {
  const normalized = name.trim().toUpperCase();
  if (normalized.length === 0) {
    return true;
  }
  if (normalized.startsWith('DYLD_') || normalized.startsWith('LD_')) {
    return true;
  }
  return BLOCKED_CREDENTIAL_ENV_EXACT.has(normalized);
}

export function resolveCredentialEnvVarName(
  field: Pick<AddonCredentialField, 'key' | 'envVar'>
): string {
  if (field.envVar !== undefined) {
    return field.envVar;
  }
  return `YUMESHELF_CREDENTIAL_${field.key.replace(/-/g, '_').toUpperCase()}`;
}

const VALID_STRATEGIES = new Set<AddonStrategy>(['launch-args', 'shim', 'companion', 'composite', 'task']);
const VALID_PROGRESS_FORMATS = new Set<AddonActionProgressFormat>(['json-stream', 'percent', 'regex']);
const VALID_CATEGORIES = new Set<AddonCategory>([
  'translation',
  'utility',
  'performance',
  'visual',
  'audio',
  'other',
]);
const VALID_OS = new Set<'win32' | 'linux' | 'darwin'>(['win32', 'linux', 'darwin']);
const VALID_ARCH = new Set<'x64' | 'arm64' | 'x86'>(['x64', 'arm64', 'x86']);
const VALID_ENGINE_TAGS = new Set<F95EngineTag>([
  'Unity',
  'RPGM',
  "Ren'Py",
  'Wolf RPG',
  'Unreal Engine',
  'Godot',
  'Flash',
  'HTML',
  'Java',
  'QSP',
  'RAGS',
  'ADRIFT',
  'Tads',
  'Others',
]);

export interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly (number | string)[];
  readonly build: readonly string[];
}

export function parseSemver(input: string): ParsedSemver | null {
  if (typeof input !== 'string' || input.length === 0 || input.length > SEMVER_MAX_LENGTH) {
    return null;
  }

  let rest = input;
  let build: string[] = [];
  const plusIdx = rest.indexOf('+');
  if (plusIdx !== -1) {
    const buildStr = rest.slice(plusIdx + 1);
    rest = rest.slice(0, plusIdx);
    if (buildStr.length === 0) return null;
    build = buildStr.split('.');
    for (const part of build) {
      if (part.length === 0 || !SEMVER_BUILD_ID.test(part)) return null;
    }
  }

  let prerelease: (number | string)[] = [];
  const dashIdx = rest.indexOf('-');
  if (dashIdx !== -1) {
    const preStr = rest.slice(dashIdx + 1);
    rest = rest.slice(0, dashIdx);
    if (preStr.length === 0) return null;
    const preParts = preStr.split('.');
    for (const part of preParts) {
      if (part.length === 0 || !SEMVER_PRERELEASE_ID.test(part)) return null;
      if (/^[0-9]+$/.test(part)) {
        if (!SEMVER_NUMERIC_ID.test(part)) return null;
        const num = Number(part);
        if (!Number.isSafeInteger(num)) return null;
        prerelease.push(num);
      } else {
        prerelease.push(part);
      }
    }
  }

  const coreParts = rest.split('.');
  if (coreParts.length !== 3) return null;
  const nums: number[] = [];
  for (const part of coreParts) {
    if (!SEMVER_NUMERIC_ID.test(part)) return null;
    const num = Number(part);
    if (!Number.isSafeInteger(num)) return null;
    nums.push(num);
  }

  return {
    major: nums[0],
    minor: nums[1],
    patch: nums[2],
    prerelease,
    build,
  };
}

export function isValidSemver(input: string): boolean {
  return parseSemver(input) !== null;
}

export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    throw new AddonError('MANIFEST_INVALID', `Invalid SemVer string in comparison: "${!pa ? a : b}"`);
  }

  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  const aHasPre = pa.prerelease.length > 0;
  const bHasPre = pb.prerelease.length > 0;
  if (!aHasPre && !bHasPre) return 0;
  if (aHasPre && !bHasPre) return -1;
  if (!aHasPre && bHasPre) return 1;

  const len = Math.min(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const ai = pa.prerelease[i];
    const bi = pb.prerelease[i];
    if (ai === bi) continue;
    const aIsNum = typeof ai === 'number';
    const bIsNum = typeof bi === 'number';
    if (aIsNum && bIsNum) return ai < bi ? -1 : 1;
    if (aIsNum && !bIsNum) return -1;
    if (!aIsNum && bIsNum) return 1;
    return String(ai) < String(bi) ? -1 : 1;
  }

  if (pa.prerelease.length !== pb.prerelease.length) {
    return pa.prerelease.length < pb.prerelease.length ? -1 : 1;
  }
  return 0;
}

function assertNoPrototypePollution(value: unknown, seen = new Set<object>()): void {
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);

  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new AddonError('MANIFEST_INVALID', 'Symbol keys are forbidden in manifest');
  }

  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new AddonError('MANIFEST_INVALID', `Forbidden prototype-pollution key "${key}" in manifest`);
    }
    if (Array.isArray(value) && key === 'length') {
      continue;
    }
    assertNoPrototypePollution((value as Record<string, unknown>)[key], seen);
  }
}

function assertPlainObject(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must be a plain object`);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must be a plain object`);
  }
  return value as Record<string, unknown>;
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must be a non-empty string`);
  }
  return value;
}

function assertHttpsUrl(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must be a valid https URL`);
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" is not a valid URL`);
  }
  if (parsed.protocol !== 'https:') {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "${field}" must use https: protocol (got ${parsed.protocol})`
    );
  }
  return value;
}

function assertSafeRelativePath(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must be a non-empty relative path`);
  }
  if (value.includes('\0')) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" contains a null byte`);
  }
  if (value.startsWith('/') || value.startsWith('\\') || /^[a-zA-Z]:/.test(value)) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must be a relative path without drive or UNC prefix`);
  }
  const segments = value.split(/[\\/]/);
  for (const seg of segments) {
    if (seg === '..') {
      throw new AddonError('MANIFEST_INVALID', `Field "${field}" must not contain ".." traversal segments`);
    }
  }
  return value;
}

function parseStringArray(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value)) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must be an array of strings`);
  }
  return value.map((item, idx) => {
    if (typeof item !== 'string') {
      throw new AddonError('MANIFEST_INVALID', `Field "${field}[${idx}]" must be a string`);
    }
    return item;
  });
}

function parseSafeRelativePathArray(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value)) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must be an array of relative paths`);
  }
  return value.map((item, idx) => assertSafeRelativePath(item, `${field}[${idx}]`));
}

function assertSafeShimRoot(value: unknown, field: string): string {
  const safe = assertSafeRelativePath(value, field);
  if (safe.includes('\\')) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must be a relative POSIX path without backslashes`);
  }
  if (safe.includes(':')) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must not contain ":"`);
  }
  return safe;
}

function normalizeRelativeTarget(target: string): string {
  return path.posix.normalize(target.replace(/\\/g, '/'));
}

function parseShimTemplates(
  value: unknown,
  field: string,
  shimFiles?: readonly string[]
): readonly ShimTemplateSpec[] {
  if (!Array.isArray(value)) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must be an array`);
  }
  const seenTargets = new Set<string>();
  if (shimFiles) {
    for (const file of shimFiles) {
      seenTargets.add(normalizeRelativeTarget(file));
    }
  }
  return value.map((item, idx) => {
    const itemField = `${field}[${idx}]`;
    const obj = assertPlainObject(item, itemField);
    const source = assertSafeRelativePath(obj.source, `${itemField}.source`);
    const target = assertSafeRelativePath(obj.target, `${itemField}.target`);
    const normalizedTarget = normalizeRelativeTarget(target);
    if (seenTargets.has(normalizedTarget)) {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Duplicate or overlapping shim target "${target}" at ${itemField}.target`
      );
    }
    seenTargets.add(normalizedTarget);
    return { source, target };
  });
}

function parseEngineCompatibility(value: unknown): EngineCompatibilityRules {
  if (value === '*') return '*';
  if (!Array.isArray(value) || value.length === 0) {
    throw new AddonError('MANIFEST_INVALID', 'Field "engineCompatibility" must be "*" or a non-empty array');
  }

  const rules: (F95EngineTag | EngineCompatibilityRule)[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (typeof item === 'string') {
      if (!VALID_ENGINE_TAGS.has(item as F95EngineTag)) {
        throw new AddonError('MANIFEST_INVALID', `Unknown engine tag "${item}" at engineCompatibility[${i}]`);
      }
      rules.push(item as F95EngineTag);
      continue;
    }
    const obj = assertPlainObject(item, `engineCompatibility[${i}]`);
    if (typeof obj.tag !== 'string' || !VALID_ENGINE_TAGS.has(obj.tag as F95EngineTag)) {
      throw new AddonError('MANIFEST_INVALID', `Invalid engine tag at engineCompatibility[${i}].tag`);
    }
    const rule: {
      tag: F95EngineTag;
      variants?: readonly string[];
      arch?: readonly ('x64' | 'arm64' | 'x86' | 'fat')[];
    } = { tag: obj.tag as F95EngineTag };

    if (obj.variants !== undefined) {
      const variants = parseStringArray(obj.variants, `engineCompatibility[${i}].variants`);
      if (variants.length === 0) {
        throw new AddonError('MANIFEST_INVALID', `engineCompatibility[${i}].variants must not be empty`);
      }
      rule.variants = variants;
    }
    if (obj.arch !== undefined) {
      const archArr = parseStringArray(obj.arch, `engineCompatibility[${i}].arch`);
      if (archArr.length === 0) {
        throw new AddonError('MANIFEST_INVALID', `engineCompatibility[${i}].arch must not be empty`);
      }
      for (const a of archArr) {
        if (a !== 'x64' && a !== 'arm64' && a !== 'x86' && a !== 'fat') {
          throw new AddonError('MANIFEST_INVALID', `Invalid arch "${a}" in engineCompatibility[${i}].arch`);
        }
      }
      rule.arch = archArr as readonly ('x64' | 'arm64' | 'x86' | 'fat')[];
    }
    rules.push(rule);
  }
  return rules;
}

export interface ParseAddonManifestOptions {
  readonly source?: 'registry' | 'local';
}

type ParsedVariantAsset = AddonVariantAsset & {
  readonly runtime?: AddonTaskRuntime;
};

function parseVariantAsset(raw: unknown, field: string, isLocal: boolean): ParsedVariantAsset {
  const obj = assertPlainObject(raw, field);
  const downloadUrl =
    isLocal && obj.downloadUrl === undefined
      ? ''
      : assertHttpsUrl(obj.downloadUrl, `${field}.downloadUrl`);
  let sha256: string;
  if (isLocal && obj.sha256 === undefined) {
    sha256 = '';
  } else {
    if (typeof obj.sha256 !== 'string' || !SHA256_PATTERN.test(obj.sha256)) {
      throw new AddonError('MANIFEST_INVALID', `Field "${field}.sha256" must be a 64-character hex SHA-256 digest`);
    }
    sha256 = obj.sha256.toLowerCase();
  }

  const asset: {
    id?: string;
    os?: readonly ('win32' | 'linux' | 'darwin')[];
    arch?: readonly ('x64' | 'arm64' | 'x86')[];
    engineVariant?: string;
    downloadUrl: string;
    sha256: string;
    shimRoot?: string;
    shimFiles?: readonly string[];
    shimTemplates?: readonly ShimTemplateSpec[];
    entryPoint?: string;
    companionArgs?: readonly string[];
    runtime?: AddonTaskRuntime;
  } = {
    downloadUrl,
    sha256,
  };

  if (obj.id !== undefined) {
    asset.id = assertNonEmptyString(obj.id, `${field}.id`);
  }
  if (obj.os !== undefined) {
    const osList = parseStringArray(obj.os, `${field}.os`);
    for (const o of osList) {
      if (!VALID_OS.has(o as 'win32' | 'linux' | 'darwin')) {
        throw new AddonError('MANIFEST_INVALID', `Invalid os "${o}" in ${field}.os`);
      }
    }
    asset.os = osList as readonly ('win32' | 'linux' | 'darwin')[];
  }
  if (obj.arch !== undefined) {
    const archList = parseStringArray(obj.arch, `${field}.arch`);
    for (const a of archList) {
      if (!VALID_ARCH.has(a as 'x64' | 'arm64' | 'x86')) {
        throw new AddonError('MANIFEST_INVALID', `Invalid arch "${a}" in ${field}.arch`);
      }
    }
    asset.arch = archList as readonly ('x64' | 'arm64' | 'x86')[];
  }
  if (obj.engineVariant !== undefined) {
    asset.engineVariant = assertNonEmptyString(obj.engineVariant, `${field}.engineVariant`);
  }
  if (obj.shimRoot !== undefined) {
    asset.shimRoot = assertSafeShimRoot(obj.shimRoot, `${field}.shimRoot`);
  }
  if (obj.shimFiles !== undefined) {
    asset.shimFiles = parseSafeRelativePathArray(obj.shimFiles, `${field}.shimFiles`);
  }
  if (obj.shimTemplates !== undefined) {
    asset.shimTemplates = parseShimTemplates(obj.shimTemplates, `${field}.shimTemplates`, asset.shimFiles);
  }
  if (obj.entryPoint !== undefined) {
    asset.entryPoint = assertSafeRelativePath(obj.entryPoint, `${field}.entryPoint`);
  }
  if (obj.companionArgs !== undefined) {
    asset.companionArgs = parseStringArray(obj.companionArgs, `${field}.companionArgs`);
  }
  if (obj.runtime !== undefined) {
    if (obj.runtime !== 'native' && obj.runtime !== 'node') {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Invalid runtime "${String(obj.runtime)}" at ${field}.runtime (expected "native" or "node")`
      );
    }
    asset.runtime = obj.runtime;
  }

  return asset;
}

function parseLaunchEnv(value: unknown): Readonly<Record<string, string>> {
  const obj = assertPlainObject(value, 'launchEnv');
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v !== 'string') {
      throw new AddonError('MANIFEST_INVALID', `Field "launchEnv.${k}" must be a string`);
    }
    out[k] = v;
  }
  return out;
}

function assertValidPrimitive(
  value: unknown,
  field: string
): string | number | boolean {
  const isValid =
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value));
  if (!isValid) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "${field}" must be a string, finite number, or boolean`
    );
  }
  if (typeof value === 'string' && value.includes('\0')) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "${field}" must not contain null bytes`
    );
  }
  return value;
}

function parseVisibleWhen(
  value: unknown,
  itemField: string,
  ownerKey: string
): AddonFieldVisibilityRule {
  const ruleField = `${itemField}.visibleWhen`;
  const ruleObj = assertPlainObject(value, ruleField);
  const targetField = assertNonEmptyString(ruleObj.field, `${ruleField}.field`);
  if (targetField.includes('\0')) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "${ruleField}.field" must not contain null bytes`
    );
  }
  if (FORBIDDEN_KEYS.has(targetField)) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Forbidden key "${targetField}" at ${ruleField}.field`
    );
  }
  if (targetField === ownerKey) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "${ruleField}.field" cannot reference itself ("${ownerKey}")`
    );
  }

  const hasEquals = Object.hasOwn(ruleObj, 'equals') && ruleObj.equals !== undefined;
  const hasOneOf = Object.hasOwn(ruleObj, 'oneOf') && ruleObj.oneOf !== undefined;
  if (hasEquals === hasOneOf) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "${ruleField}" must specify exactly one of "equals" or "oneOf"`
    );
  }

  if (hasEquals) {
    return {
      field: targetField,
      equals: assertValidPrimitive(ruleObj.equals, `${ruleField}.equals`),
    };
  }

  if (!Array.isArray(ruleObj.oneOf) || ruleObj.oneOf.length === 0) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "${ruleField}.oneOf" must be a non-empty array of primitives`
    );
  }
  const oneOf = ruleObj.oneOf.map((entry, idx) =>
    assertValidPrimitive(entry, `${ruleField}.oneOf[${idx}]`)
  );
  return {
    field: targetField,
    oneOf,
  };
}

function parseOptionLabels(
  value: unknown,
  itemField: string,
  parsedOptions: readonly string[] | undefined
): Readonly<Record<string, string>> {
  const labelsField = `${itemField}.optionLabels`;
  const labelsObj = assertPlainObject(value, labelsField);
  const out: Record<string, string> = {};
  for (const [optKey, optLabel] of Object.entries(labelsObj)) {
    if (FORBIDDEN_KEYS.has(optKey)) {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Forbidden key "${optKey}" at ${labelsField}`
      );
    }
    const labelStr = assertNonEmptyString(optLabel, `${labelsField}.${optKey}`);
    if (labelStr.includes('\0')) {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Field "${labelsField}.${optKey}" must not contain null bytes`
      );
    }
    if (parsedOptions !== undefined && !parsedOptions.includes(optKey)) {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Field "${labelsField}.${optKey}" does not match any declared option`
      );
    }
    out[optKey] = labelStr;
  }
  return out;
}

function validateVisibilityGraph(
  fields: readonly { readonly key: string; readonly visibleWhen?: AddonFieldVisibilityRule }[],
  schemaField: string
): void {
  const byKey = new Map<string, { readonly key: string; readonly visibleWhen?: AddonFieldVisibilityRule }>();
  for (const f of fields) {
    byKey.set(f.key, f);
  }

  for (const f of fields) {
    if (f.visibleWhen && !byKey.has(f.visibleWhen.field)) {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Field "${schemaField}[${f.key}].visibleWhen.field" references unknown key "${f.visibleWhen.field}"`
      );
    }
  }

  const visited = new Set<string>();
  const visiting = new Set<string>();

  const visit = (key: string): void => {
    if (visited.has(key)) {
      return;
    }
    if (visiting.has(key)) {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Cyclic visibleWhen dependency involving field "${key}" in ${schemaField}`
      );
    }
    const field = byKey.get(key);
    if (!field?.visibleWhen) {
      visited.add(key);
      return;
    }
    visiting.add(key);
    visit(field.visibleWhen.field);
    visiting.delete(key);
    visited.add(key);
  };

  for (const f of fields) {
    visit(f.key);
  }
}

interface ParseFieldSchemaBaseOptions {
  readonly duplicateKind: 'config' | 'input';
  readonly selectMissingOptionsSuffix: string;
  readonly allowDynamicSelect: boolean;
}

function parseFieldSchemaBase(
  item: unknown,
  itemField: string,
  seenKeys: Set<string>,
  options: ParseFieldSchemaBaseOptions
): {
  key: string;
  type: 'string' | 'number' | 'boolean' | 'select';
  label: string;
  description?: string;
  default?: string | number | boolean;
  required?: boolean;
  options?: readonly string[];
  visibleWhen?: AddonFieldVisibilityRule;
  optionLabels?: Readonly<Record<string, string>>;
} {
  const obj = assertPlainObject(item, itemField);
  const key = assertNonEmptyString(obj.key, `${itemField}.key`);
  if (FORBIDDEN_KEYS.has(key)) {
    throw new AddonError('MANIFEST_INVALID', `Forbidden key "${key}" at ${itemField}.key`);
  }
  if (seenKeys.has(key)) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Duplicate ${options.duplicateKind} key "${key}" at ${itemField}.key`
    );
  }
  seenKeys.add(key);

  const label = assertNonEmptyString(obj.label, `${itemField}.label`);
  if (
    obj.type !== 'string' &&
    obj.type !== 'number' &&
    obj.type !== 'boolean' &&
    obj.type !== 'select'
  ) {
    throw new AddonError('MANIFEST_INVALID', `Invalid type at ${itemField}.type`);
  }

  let parsedOptions: readonly string[] | undefined;
  if (obj.options !== undefined) {
    parsedOptions = parseStringArray(obj.options, `${itemField}.options`);
  }
  if (
    obj.type === 'select' &&
    !options.allowDynamicSelect &&
    (!parsedOptions || parsedOptions.length === 0)
  ) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "${itemField}.options" must be a non-empty array for select ${options.selectMissingOptionsSuffix}`
    );
  }

  if (obj.default !== undefined) {
    assertValidPrimitive(obj.default, `${itemField}.default`);
  }

  if (obj.required !== undefined && typeof obj.required !== 'boolean') {
    throw new AddonError('MANIFEST_INVALID', `Field "${itemField}.required" must be a boolean`);
  }

  const visibleWhen =
    obj.visibleWhen !== undefined
      ? parseVisibleWhen(obj.visibleWhen, itemField, key)
      : undefined;

  const optionLabels =
    obj.optionLabels !== undefined
      ? parseOptionLabels(obj.optionLabels, itemField, parsedOptions)
      : undefined;

  return {
    key,
    type: obj.type,
    label,
    ...(obj.description !== undefined
      ? { description: assertNonEmptyString(obj.description, `${itemField}.description`) }
      : {}),
    ...(obj.default !== undefined ? { default: obj.default as string | number | boolean } : {}),
    ...(obj.required !== undefined ? { required: obj.required } : {}),
    ...(parsedOptions !== undefined ? { options: parsedOptions } : {}),
    ...(visibleWhen !== undefined ? { visibleWhen } : {}),
    ...(optionLabels !== undefined ? { optionLabels } : {}),
  };
}

function parseConfigSchema(
  value: unknown,
  selectableAsKeys?: ReadonlySet<string>
): readonly AddonConfigField[] {
  if (!Array.isArray(value)) {
    throw new AddonError('MANIFEST_INVALID', 'Field "configSchema" must be an array');
  }
  const seenKeys = new Set<string>();
  const fields = value.map((item, idx) => {
    const itemField = `configSchema[${idx}]`;
    const keyCandidate =
      typeof item === 'object' && item !== null && !Array.isArray(item)
        ? (item as Record<string, unknown>).key
        : undefined;
    const isDynamicallyBound =
      typeof keyCandidate === 'string' && selectableAsKeys?.has(keyCandidate) === true;
    return parseFieldSchemaBase(item, itemField, seenKeys, {
      duplicateKind: 'config',
      selectMissingOptionsSuffix: 'config fields',
      allowDynamicSelect: isDynamicallyBound,
    });
  });
  validateVisibilityGraph(fields, 'configSchema');
  return fields;
}

function parseActionInputSchema(value: unknown, field: string): readonly AddonActionInputField[] {
  if (!Array.isArray(value)) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must be an array`);
  }
  const seenKeys = new Set<string>();
  const fields = value.map((item, idx) =>
    parseFieldSchemaBase(item, `${field}[${idx}]`, seenKeys, {
      duplicateKind: 'input',
      selectMissingOptionsSuffix: 'inputs',
      allowDynamicSelect: false,
    })
  );
  validateVisibilityGraph(fields, field);
  return fields;
}

function readRepeatingQuantifierLength(pattern: string, start: number): number {
  const ch = pattern[start];
  if (ch === '+' || ch === '*') {
    return pattern[start + 1] === '?' ? 2 : 1;
  }
  if (ch === '{') {
    const close = pattern.indexOf('}', start + 1);
    if (close === -1) return 0;
    const body = pattern.slice(start + 1, close);
    const m = /^(\d+)(?:,(\d*))?$/.exec(body);
    if (!m) return 0;
    const min = Number(m[1]);
    const hasComma = body.includes(',');
    const max = hasComma ? (m[2] === '' ? Infinity : Number(m[2])) : min;
    if (max > 1) {
      const len = close - start + 1;
      return pattern[close + 1] === '?' ? len + 1 : len;
    }
  }
  return 0;
}

function hasUnsafeBacktracking(pattern: string): boolean {
  interface GroupFrame {
    hasRepeatingQuantifier: boolean;
    hasAlternation: boolean;
  }
  const stack: GroupFrame[] = [];
  let inCharClass = false;
  let i = 0;

  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === '\\') {
      const next = pattern[i + 1];
      if (!inCharClass && next !== undefined && next >= '1' && next <= '9') {
        // Backreferences can trigger exponential backtracking
        return true;
      }
      i += 2;
      continue;
    }

    if (inCharClass) {
      if (ch === ']') {
        inCharClass = false;
      }
      i += 1;
      continue;
    }

    if (ch === '[') {
      inCharClass = true;
      i += 1;
      continue;
    }

    if (ch === '(') {
      stack.push({ hasRepeatingQuantifier: false, hasAlternation: false });
      i += 1;
      continue;
    }

    if (ch === '|') {
      if (stack.length > 0) {
        stack[stack.length - 1].hasAlternation = true;
      }
      i += 1;
      continue;
    }

    if (ch === ')') {
      const closed = stack.pop();
      i += 1;
      const quantLen = readRepeatingQuantifierLength(pattern, i);
      if (quantLen > 0) {
        if (closed && (closed.hasRepeatingQuantifier || closed.hasAlternation)) {
          return true;
        }
        if (stack.length > 0) {
          stack[stack.length - 1].hasRepeatingQuantifier = true;
        }
        i += quantLen;
      } else if (closed && closed.hasRepeatingQuantifier && stack.length > 0) {
        stack[stack.length - 1].hasRepeatingQuantifier = true;
      }
      continue;
    }

    const quantLen = readRepeatingQuantifierLength(pattern, i);
    if (quantLen > 0) {
      if (stack.length > 0) {
        stack[stack.length - 1].hasRepeatingQuantifier = true;
      }
      i += quantLen;
      continue;
    }

    i += 1;
  }

  return false;
}

function validateProgressRegex(value: unknown, field: string): string {
  const pattern = assertNonEmptyString(value, field);
  if (pattern.length > MAX_PROGRESS_REGEX_CHARS) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "${field}" exceeds maximum length of ${MAX_PROGRESS_REGEX_CHARS} characters`
    );
  }
  if (hasUnsafeBacktracking(pattern)) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "${field}" contains nested quantifiers or unsafe backtracking pattern`
    );
  }
  try {
    // eslint-disable-next-line no-new
    new RegExp(pattern);
  } catch (err) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "${field}" is not a valid regular expression`,
      undefined,
      { cause: err }
    );
  }
  return pattern;
}

function parseTaskActions(value: unknown): readonly AddonActionSpec[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new AddonError('MANIFEST_INVALID', 'Strategy "task" requires a non-empty "actions" array');
  }
  const seenIds = new Set<string>();
  return value.map((item, idx) => {
    const field = `actions[${idx}]`;
    const obj = assertPlainObject(item, field);

    const id = assertNonEmptyString(obj.id, `${field}.id`);
    if (id === RESERVED_ACTIONS_TAB_TOKEN) {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Action id "${RESERVED_ACTIONS_TAB_TOKEN}" is reserved at ${field}.id`
      );
    }
    if (!ACTION_ID_PATTERN.test(id)) {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Invalid action id "${id}" at ${field}.id (must match /^[a-z0-9][a-z0-9-]{0,63}$/)`
      );
    }
    if (seenIds.has(id)) {
      throw new AddonError('MANIFEST_INVALID', `Duplicate action id "${id}" at ${field}.id`);
    }
    seenIds.add(id);

    const label = assertNonEmptyString(obj.label, `${field}.label`);
    const description =
      obj.description !== undefined ? assertNonEmptyString(obj.description, `${field}.description`) : undefined;

    const argsTemplate = parseStringArray(obj.argsTemplate, `${field}.argsTemplate`);
    if (argsTemplate.length > MAX_ARGS_TEMPLATE_LENGTH) {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Field "${field}.argsTemplate" exceeds maximum length of ${MAX_ARGS_TEMPLATE_LENGTH} entries`
      );
    }
    for (let j = 0; j < argsTemplate.length; j++) {
      if (argsTemplate[j].length > MAX_ARG_TEMPLATE_ITEM_CHARS) {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Field "${field}.argsTemplate[${j}]" exceeds maximum length of ${MAX_ARG_TEMPLATE_ITEM_CHARS} characters`
        );
      }
    }

    const inputSchema =
      obj.inputSchema !== undefined ? parseActionInputSchema(obj.inputSchema, `${field}.inputSchema`) : undefined;

    let progressFormat: AddonActionProgressFormat | undefined;
    if (obj.progressFormat !== undefined) {
      if (
        typeof obj.progressFormat !== 'string' ||
        !VALID_PROGRESS_FORMATS.has(obj.progressFormat as AddonActionProgressFormat)
      ) {
        throw new AddonError('MANIFEST_INVALID', `Invalid progressFormat "${String(obj.progressFormat)}" at ${field}.progressFormat`);
      }
      progressFormat = obj.progressFormat as AddonActionProgressFormat;
    }

    let progressRegex: string | undefined;
    if (progressFormat === 'regex') {
      progressRegex = validateProgressRegex(obj.progressRegex, `${field}.progressRegex`);
    } else if (obj.progressRegex !== undefined) {
      progressRegex = validateProgressRegex(obj.progressRegex, `${field}.progressRegex`);
    }

    if (obj.mutatesGameFiles !== undefined && typeof obj.mutatesGameFiles !== 'boolean') {
      throw new AddonError('MANIFEST_INVALID', `Field "${field}.mutatesGameFiles" must be a boolean`);
    }
    if (obj.cancellable !== undefined && typeof obj.cancellable !== 'boolean') {
      throw new AddonError('MANIFEST_INVALID', `Field "${field}.cancellable" must be a boolean`);
    }

    return {
      id,
      label,
      ...(description !== undefined ? { description } : {}),
      argsTemplate,
      ...(inputSchema !== undefined ? { inputSchema } : {}),
      ...(progressFormat !== undefined ? { progressFormat } : {}),
      ...(progressRegex !== undefined ? { progressRegex } : {}),
      ...(obj.mutatesGameFiles !== undefined ? { mutatesGameFiles: obj.mutatesGameFiles } : {}),
      ...(obj.cancellable !== undefined ? { cancellable: obj.cancellable } : {}),
    };
  });
}

function parseCredentialsSchema(value: unknown): readonly AddonCredentialField[] {
  if (!Array.isArray(value)) {
    throw new AddonError('MANIFEST_INVALID', 'Field "credentialsSchema" must be an array');
  }
  if (value.length > MAX_CREDENTIAL_FIELDS) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "credentialsSchema" exceeds maximum of ${MAX_CREDENTIAL_FIELDS} fields`
    );
  }

  const seenKeys = new Set<string>();
  const seenEnvVars = new Set<string>();

  return value.map((item, idx) => {
    const field = `credentialsSchema[${idx}]`;
    const obj = assertPlainObject(item, field);

    const key = assertNonEmptyString(obj.key, `${field}.key`);
    if (FORBIDDEN_KEYS.has(key) || !CREDENTIAL_KEY_PATTERN.test(key)) {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Invalid credential key "${key}" at ${field}.key (must match /^[a-zA-Z0-9_-]{1,64}$/)`
      );
    }
    if (seenKeys.has(key)) {
      throw new AddonError('MANIFEST_INVALID', `Duplicate credential key "${key}" at ${field}.key`);
    }
    seenKeys.add(key);

    const label = assertNonEmptyString(obj.label, `${field}.label`);
    const description =
      obj.description !== undefined
        ? assertNonEmptyString(obj.description, `${field}.description`)
        : undefined;

    let envVar: string | undefined;
    if (obj.envVar !== undefined) {
      envVar = assertNonEmptyString(obj.envVar, `${field}.envVar`);
      if (!CREDENTIAL_ENV_VAR_PATTERN.test(envVar)) {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Invalid credential envVar "${envVar}" at ${field}.envVar (must match /^[A-Z][A-Z0-9_]{1,63}$/)`
        );
      }
      if (isBlockedCredentialEnvVar(envVar)) {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Blocked credential envVar "${envVar}" at ${field}.envVar`
        );
      }
    }

    const effectiveEnvVar = resolveCredentialEnvVarName({ key, envVar }).toUpperCase();
    if (isBlockedCredentialEnvVar(effectiveEnvVar)) {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Blocked effective credential envVar "${effectiveEnvVar}" at ${field}`
      );
    }
    if (seenEnvVars.has(effectiveEnvVar)) {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Duplicate effective credential envVar "${effectiveEnvVar}" at ${field}`
      );
    }
    seenEnvVars.add(effectiveEnvVar);

    if (obj.required !== undefined && typeof obj.required !== 'boolean') {
      throw new AddonError('MANIFEST_INVALID', `Field "${field}.required" must be a boolean`);
    }

    return {
      key,
      label,
      ...(description !== undefined ? { description } : {}),
      ...(envVar !== undefined ? { envVar } : {}),
      ...(obj.required !== undefined ? { required: obj.required } : {}),
    };
  });
}

function parseExternalExecutable(value: unknown): ExternalExecutableSpec {
  const obj = assertPlainObject(value, 'externalExecutable');
  const label = assertNonEmptyString(obj.label, 'externalExecutable.label');
  const description =
    obj.description !== undefined
      ? assertNonEmptyString(obj.description, 'externalExecutable.description')
      : undefined;

  let allowedFileNames: readonly string[] | undefined;
  if (obj.allowedFileNames !== undefined) {
    const names = parseStringArray(obj.allowedFileNames, 'externalExecutable.allowedFileNames');
    if (names.length === 0) {
      throw new AddonError(
        'MANIFEST_INVALID',
        'Field "externalExecutable.allowedFileNames" must be a non-empty array'
      );
    }
    for (let i = 0; i < names.length; i++) {
      const name = assertNonEmptyString(names[i], `externalExecutable.allowedFileNames[${i}]`);
      if (
        name.includes('\0') ||
        name.includes('/') ||
        name.includes('\\') ||
        name.includes(':') ||
        name === '.' ||
        name === '..' ||
        name.includes('..')
      ) {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Field "externalExecutable.allowedFileNames[${i}]" must be a plain filename without separators or traversal`
        );
      }
      if (BLOCKED_TASK_SCRIPT_EXT.test(name)) {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Field "externalExecutable.allowedFileNames[${i}]" forbids .bat/.cmd scripts`
        );
      }
    }
    allowedFileNames = names;
  }

  if (obj.required !== undefined && typeof obj.required !== 'boolean') {
    throw new AddonError('MANIFEST_INVALID', 'Field "externalExecutable.required" must be a boolean');
  }

  return {
    label,
    ...(description !== undefined ? { description } : {}),
    ...(allowedFileNames !== undefined ? { allowedFileNames } : {}),
    ...(obj.required !== undefined ? { required: obj.required } : {}),
  };
}

export function parseAddonManifest(
  raw: unknown,
  options?: ParseAddonManifestOptions
): AddonManifest {
  const isLocal = options?.source === 'local';
  const obj = assertPlainObject(raw, 'manifest');
  assertNoPrototypePollution(obj);

  if (obj.manifestVersion !== 1) {
    throw new AddonError(
      'MANIFEST_VERSION_UNSUPPORTED',
      `Unsupported manifestVersion: ${String(obj.manifestVersion)} (expected 1)`,
      { manifestVersion: obj.manifestVersion }
    );
  }

  const id = assertNonEmptyString(obj.id, 'id');
  if (!ADDON_ID_PATTERN.test(id)) {
    throw new AddonError('MANIFEST_INVALID', `Invalid add-on id "${id}" (must match /^[a-z0-9][a-z0-9-]{1,63}$/)`);
  }

  const name = assertNonEmptyString(obj.name, 'name');
  const author = assertNonEmptyString(obj.author, 'author');
  const description = assertNonEmptyString(obj.description, 'description');

  const version = assertNonEmptyString(obj.version, 'version');
  if (!isValidSemver(version)) {
    throw new AddonError('MANIFEST_INVALID', `Invalid SemVer version "${version}"`);
  }

  let minAppVersion: string | undefined;
  if (obj.minAppVersion !== undefined) {
    minAppVersion = assertNonEmptyString(obj.minAppVersion, 'minAppVersion');
    if (!isValidSemver(minAppVersion)) {
      throw new AddonError('MANIFEST_INVALID', `Invalid SemVer minAppVersion "${minAppVersion}"`);
    }
  }

  const authorUrl = obj.authorUrl !== undefined ? assertHttpsUrl(obj.authorUrl, 'authorUrl') : undefined;
  const repositoryUrl =
    obj.repositoryUrl !== undefined ? assertHttpsUrl(obj.repositoryUrl, 'repositoryUrl') : undefined;
  const readmeUrl = obj.readmeUrl !== undefined ? assertHttpsUrl(obj.readmeUrl, 'readmeUrl') : undefined;
  const changelogUrl = obj.changelogUrl !== undefined ? assertHttpsUrl(obj.changelogUrl, 'changelogUrl') : undefined;
  const licenseUrl = obj.licenseUrl !== undefined ? assertHttpsUrl(obj.licenseUrl, 'licenseUrl') : undefined;
  const engineCompatibility = parseEngineCompatibility(obj.engineCompatibility);

  if (typeof obj.category !== 'string' || !VALID_CATEGORIES.has(obj.category as AddonCategory)) {
    throw new AddonError('MANIFEST_INVALID', `Invalid category "${String(obj.category)}"`);
  }
  const category = obj.category as AddonCategory;

  let strategy: AddonStrategy | undefined;
  if (obj.strategy !== undefined) {
    if (typeof obj.strategy !== 'string' || !VALID_STRATEGIES.has(obj.strategy as AddonStrategy)) {
      throw new AddonError('MANIFEST_INVALID', `Invalid strategy "${String(obj.strategy)}"`);
    }
    strategy = obj.strategy as AddonStrategy;
  }

  const cleanOnExitDefault =
    obj.cleanOnExitDefault !== undefined
      ? parseCleanOnExitDefault(obj.cleanOnExitDefault)
      : undefined;

  // Step 1: guard directorySwap is undefined or plain object and pre-extract backupSuffix.
  const parsedBackupSuffix = preExtractSwapBackupSuffix(obj.directorySwap);

  // Step 2: parse itemsSchema and collect selectableAs keys.
  const parsedItems =
    obj.itemsSchema !== undefined
      ? parseItemsSchema(obj.itemsSchema, { backupSuffix: parsedBackupSuffix })
      : undefined;
  const itemsSchema = parsedItems?.itemsSchema;
  const selectableAsKeys = parsedItems?.selectableAsKeys;

  // Step 3: parse configSchema allowing selectableAs-bound select fields to omit static options.
  const configSchema =
    obj.configSchema !== undefined
      ? parseConfigSchema(obj.configSchema, selectableAsKeys)
      : undefined;

  // Unconditionally assert every selectableAs key exists in configSchema with type === 'select'.
  if (selectableAsKeys && selectableAsKeys.size > 0) {
    for (const key of selectableAsKeys) {
      const targetField = configSchema?.find((f) => f.key === key);
      if (!targetField || targetField.type !== 'select') {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Item category selectableAs key "${key}" must reference a "select" field in configSchema`
        );
      }
    }
  }

  const credentialsSchema =
    obj.credentialsSchema !== undefined ? parseCredentialsSchema(obj.credentialsSchema) : undefined;
  const externalExecutable =
    obj.externalExecutable !== undefined ? parseExternalExecutable(obj.externalExecutable) : undefined;

  const base: AddonManifestBase = {
    manifestVersion: 1,
    id,
    name,
    version,
    author,
    ...(authorUrl !== undefined ? { authorUrl } : {}),
    ...(repositoryUrl !== undefined ? { repositoryUrl } : {}),
    description,
    engineCompatibility,
    category,
    ...(minAppVersion !== undefined ? { minAppVersion } : {}),
    ...(readmeUrl !== undefined ? { readmeUrl } : {}),
    ...(changelogUrl !== undefined ? { changelogUrl } : {}),
    ...(licenseUrl !== undefined ? { licenseUrl } : {}),
    ...(configSchema !== undefined ? { configSchema } : {}),
    ...(credentialsSchema !== undefined ? { credentialsSchema } : {}),
    ...(externalExecutable !== undefined ? { externalExecutable } : {}),
    ...(cleanOnExitDefault !== undefined ? { cleanOnExitDefault } : {}),
  };

  const actions =
    strategy === 'task' || obj.actions !== undefined
      ? parseTaskActions(obj.actions)
      : undefined;
  const hasActions = actions !== undefined && actions.length > 0;

  const hasVariants = obj.variants !== undefined;
  const hasExplicitTopLevelAsset = obj.downloadUrl !== undefined || obj.sha256 !== undefined;
  const hasTopLevelAsset =
    hasExplicitTopLevelAsset ||
    (isLocal &&
      !hasVariants &&
      (obj.shimFiles !== undefined || obj.shimTemplates !== undefined || obj.entryPoint !== undefined));

  if (hasExplicitTopLevelAsset && hasVariants) {
    throw new AddonError(
      'MANIFEST_INVALID',
      'Manifest cannot specify both top-level downloadUrl/sha256 and variants[] simultaneously'
    );
  }
  if (obj.runtime !== undefined && hasVariants) {
    throw new AddonError(
      'MANIFEST_INVALID',
      'Manifest cannot specify top-level "runtime" alongside "variants[]"; declare "runtime" on individual variants'
    );
  }
  if (obj.runtime !== undefined && !hasTopLevelAsset) {
    if (!hasActions) {
      throw new AddonError(
        'MANIFEST_INVALID',
        'Field "runtime" is only supported when "actions" are declared'
      );
    }
    if (obj.runtime !== 'native' && obj.runtime !== 'node') {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Invalid runtime "${String(obj.runtime)}" at manifest.runtime (expected "native" or "node")`
      );
    }
    throw new AddonError(
      'MANIFEST_INVALID',
      'Field "runtime" requires a variant asset or entryPoint'
    );
  }

  let normalizedVariants: ParsedVariantAsset[] | undefined;
  if (hasTopLevelAsset) {
    normalizedVariants = [
      parseVariantAsset(
        {
          downloadUrl: obj.downloadUrl,
          sha256: obj.sha256,
          shimRoot: obj.shimRoot,
          shimFiles: obj.shimFiles,
          shimTemplates: obj.shimTemplates,
          entryPoint: obj.entryPoint,
          companionArgs: obj.companionArgs,
          runtime: obj.runtime,
        },
        'manifest',
        isLocal
      ),
    ];
  } else if (hasVariants) {
    if (!Array.isArray(obj.variants) || obj.variants.length === 0) {
      throw new AddonError('MANIFEST_INVALID', 'Field "variants" must be a non-empty array');
    }
    normalizedVariants = obj.variants.map((v, i) => parseVariantAsset(v, `variants[${i}]`, isLocal));
  }

  if (normalizedVariants !== undefined) {
    for (let i = 0; i < normalizedVariants.length; i++) {
      const v = normalizedVariants[i];
      if (!hasActions && v.runtime !== undefined) {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Field "runtime" is only supported when "actions" are declared (variants[${i}])`
        );
      }
      if (hasActions) {
        if (v.runtime === 'node') {
          if (!v.entryPoint) {
            throw new AddonError(
              'MANIFEST_INVALID',
              `Actions with runtime "node" require non-empty entryPoint on variants[${i}]`
            );
          }
          if (!ALLOWED_NODE_TASK_SCRIPT_EXT.test(v.entryPoint)) {
            throw new AddonError(
              'MANIFEST_INVALID',
              `Actions with runtime "node" require a .mjs, .cjs, or .js entryPoint (got "${v.entryPoint}") on variants[${i}]`
            );
          }
        } else if (v.entryPoint && BLOCKED_TASK_SCRIPT_EXT.test(v.entryPoint)) {
          throw new AddonError(
            'MANIFEST_INVALID',
            `Actions forbid .bat/.cmd script entryPoint "${v.entryPoint}" on variants[${i}]`
          );
        }
      }
    }
  }

  const launchArgs = obj.launchArgs !== undefined ? parseStringArray(obj.launchArgs, 'launchArgs') : undefined;
  const launchEnv = obj.launchEnv !== undefined ? parseLaunchEnv(obj.launchEnv) : undefined;

  // Step 4: validate directorySwap cross-field rules against itemsSchema, configSchema, and variants.
  const directorySwap =
    obj.directorySwap !== undefined
      ? parseDirectorySwap(
          obj.directorySwap,
          itemsSchema,
          configSchema,
          normalizedVariants,
          parsedBackupSuffix
        )
      : undefined;

  // Step 5: cross-field directory-pattern & path overlap pass.
  assertNoItemPathOverlaps(itemsSchema, normalizedVariants, directorySwap, parsedBackupSuffix);

  const pinnedActions =
    obj.pinnedActions !== undefined
      ? parsePinnedActions(obj.pinnedActions, actions)
      : undefined;

  // Preserve legacy strategy-specific structural requirements when strategy is explicitly provided.
  if (strategy === 'shim') {
    if (!normalizedVariants || normalizedVariants.length === 0) {
      throw new AddonError('MANIFEST_INVALID', 'Strategy "shim" requires at least one variant asset');
    }
    for (let i = 0; i < normalizedVariants.length; i++) {
      const v = normalizedVariants[i];
      if (!v.shimFiles || v.shimFiles.length === 0) {
        throw new AddonError('MANIFEST_INVALID', `Strategy "shim" requires non-empty shimFiles on variants[${i}]`);
      }
    }
  } else if (strategy === 'companion') {
    if (!normalizedVariants || normalizedVariants.length === 0) {
      if (externalExecutable === undefined) {
        throw new AddonError('MANIFEST_INVALID', 'Strategy "companion" requires at least one variant asset');
      }
    } else {
      for (let i = 0; i < normalizedVariants.length; i++) {
        const v = normalizedVariants[i];
        if (!v.entryPoint && externalExecutable === undefined) {
          throw new AddonError('MANIFEST_INVALID', `Strategy "companion" requires non-empty entryPoint on variants[${i}]`);
        }
      }
    }
  } else if (strategy === 'task') {
    if (!normalizedVariants || normalizedVariants.length === 0) {
      if (externalExecutable === undefined) {
        throw new AddonError('MANIFEST_INVALID', 'Strategy "task" requires at least one variant asset');
      }
    } else {
      for (let i = 0; i < normalizedVariants.length; i++) {
        const v = normalizedVariants[i];
        if (!v.entryPoint && externalExecutable === undefined) {
          throw new AddonError('MANIFEST_INVALID', `Strategy "task" requires non-empty entryPoint on variants[${i}]`);
        }
      }
    }
  } else if (strategy === 'composite') {
    if (!normalizedVariants || normalizedVariants.length === 0) {
      throw new AddonError('MANIFEST_INVALID', 'Strategy "composite" requires at least one variant asset');
    }
  }

  // Require at least one execution capability across manifest/variants.
  const hasLaunchPayload =
    (launchArgs !== undefined && launchArgs.length > 0) ||
    (launchEnv !== undefined && Object.keys(launchEnv).length > 0);
  const hasVariantCapability =
    normalizedVariants?.some(
      (v) =>
        (v.shimFiles !== undefined && v.shimFiles.length > 0) ||
        (v.shimTemplates !== undefined && v.shimTemplates.length > 0) ||
        Boolean(v.entryPoint)
    ) ?? false;
  const hasExecutionCapability =
    hasLaunchPayload ||
    hasVariantCapability ||
    externalExecutable !== undefined ||
    hasActions ||
    directorySwap !== undefined;

  if (!hasExecutionCapability) {
    throw new AddonError(
      'MANIFEST_INVALID',
      'Manifest must declare at least one execution capability (launchArgs, launchEnv, shimFiles, shimTemplates, entryPoint, externalExecutable, actions, or directorySwap)'
    );
  }

  // Single capability-preserving return builder.
  return {
    ...base,
    ...(strategy !== undefined ? { strategy } : {}),
    ...(itemsSchema !== undefined ? { itemsSchema } : {}),
    ...(directorySwap !== undefined ? { directorySwap } : {}),
    ...(pinnedActions !== undefined ? { pinnedActions } : {}),
    ...(launchArgs !== undefined ? { launchArgs } : {}),
    ...(launchEnv !== undefined ? { launchEnv } : {}),
    ...(actions !== undefined ? { actions } : {}),
    ...(normalizedVariants !== undefined ? { variants: normalizedVariants } : {}),
  } as AddonManifest;
}
