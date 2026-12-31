import {
  inferScalarTargetType,
  isDangerousKey,
  isPlainObject,
  normalizeScalarValue,
} from '../sanitize.js';
import { formatSaveVisitLimitError, SaveCodecError } from '../errors.js';
import { readJsonIntegritySealMeta } from '../json-integrity-seal.js';
import { safeLog } from '../safe-log.js';
import type {
  AddSaveFieldFn,
  EngineLogger,
  GenericJsonDeltaOptions,
  GenericJsonExtractOptions,
  SaveTabDto,
  SlotDescriptor,
} from '../../types.js';

export const GENERIC_JSON_RESERVED_ROOT_KEYS = new Set([
  '$type',
  '_userMappings',
  'int_map',
  'float_map',
  'string_map',
  'bool_map',
  'flag_map',
  'variables',
  'switches',
]);

export const MAX_GENERIC_JSON_DEPTH = 64;
export const MAX_GENERIC_JSON_VISITS = 100_000;
export const LARGE_SAVE_MAX_GENERIC_JSON_VISITS = 1_000_000;

const OPAQUE_BLOB_MIN_LENGTH = 4_096;
const DATA_URI_IMAGE_BASE64_REGEX = /^data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=_-]+$/;
const BASE64_LIKE_PAYLOAD_REGEX = /^[A-Za-z0-9+/=_-]+$/;

const VALID_TAB_ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const CANONICAL_ARRAY_INDEX_REGEX = /^(0|[1-9]\d*)$/;
const SLOT_TAB_PREFIX = 'slot_';
const LAZY_TAB_ESTIMATED_NODE_THRESHOLD = 10_000;

const BUILTIN_GENERIC_TAB_LABELS: Readonly<Record<string, string>> = Object.freeze({
  variables: 'Variables',
  switches: 'Switches',
  party: 'Party',
  'save-info': 'Save Info',
  system: 'System',
  items: 'Items',
  weapons: 'Weapons',
  armors: 'Armors',
});

function isVerbatimSlotRootChar(codeUnit: number): boolean {
  return (
    (codeUnit >= 0x30 && codeUnit <= 0x39) || // 0-9
    (codeUnit >= 0x41 && codeUnit <= 0x5a) || // A-Z
    (codeUnit >= 0x61 && codeUnit <= 0x7a) || // a-z
    codeUnit === 0x2d // -
  );
}

function isLowerHexChar(codeUnit: number): boolean {
  return (
    (codeUnit >= 0x30 && codeUnit <= 0x39) ||
    (codeUnit >= 0x61 && codeUnit <= 0x66)
  );
}

/**
 * Encodes a root property name into a canonical token matching `[a-zA-Z0-9_-]*`:
 * - `_` -> `__`
 * - `[a-zA-Z0-9-]` -> verbatim
 * - codeUnit <= 0xFF -> `_XX` (canonical lowercase hex)
 * - codeUnit > 0xFF -> `_uXXXX` (canonical lowercase hex)
 */
export function encodeSlotRootKey(rootKey: string): string {
  let encoded = '';
  for (let i = 0; i < rootKey.length; i += 1) {
    const code = rootKey.charCodeAt(i);
    if (code === 0x5f) {
      encoded += '__';
    } else if (isVerbatimSlotRootChar(code)) {
      encoded += rootKey[i];
    } else if (code <= 0xff) {
      encoded += `_${code.toString(16).padStart(2, '0')}`;
    } else {
      encoded += `_u${code.toString(16).padStart(4, '0')}`;
    }
  }
  return encoded;
}

/**
 * Decodes a synthetic slot tab ID (`slot_<encodedRootKey>_<index>`) right-anchored
 * via `lastIndexOf('_')`, enforcing canonical lowercase hex escapes and non-negative
 * canonical array index syntax.
 */
export function decodeSlotTabId(tabId: string): SlotDescriptor | null {
  if (typeof tabId !== 'string' || !tabId.startsWith(SLOT_TAB_PREFIX) || !VALID_TAB_ID_REGEX.test(tabId)) {
    return null;
  }
  const lastUnderscore = tabId.lastIndexOf('_');
  if (lastUnderscore <= SLOT_TAB_PREFIX.length) {
    return null;
  }
  const rawIndex = tabId.slice(lastUnderscore + 1);
  if (!CANONICAL_ARRAY_INDEX_REGEX.test(rawIndex)) {
    return null;
  }
  const index = Number.parseInt(rawIndex, 10);
  if (!Number.isSafeInteger(index) || index < 0) {
    return null;
  }

  const encodedRoot = tabId.slice(SLOT_TAB_PREFIX.length, lastUnderscore);
  let rootKey = '';
  let i = 0;
  while (i < encodedRoot.length) {
    const ch = encodedRoot[i];
    const code = encodedRoot.charCodeAt(i);
    if (ch === '_') {
      if (i + 1 >= encodedRoot.length) {
        return null;
      }
      const next = encodedRoot[i + 1];
      if (next === '_') {
        rootKey += '_';
        i += 2;
        continue;
      }
      if (next === 'u') {
        if (i + 6 > encodedRoot.length) {
          return null;
        }
        const hex = encodedRoot.slice(i + 2, i + 6);
        for (let h = 0; h < 4; h += 1) {
          if (!isLowerHexChar(hex.charCodeAt(h))) {
            return null;
          }
        }
        const decodedCode = Number.parseInt(hex, 16);
        if (decodedCode <= 0xff) {
          return null;
        }
        rootKey += String.fromCharCode(decodedCode);
        i += 6;
        continue;
      }
      if (i + 3 > encodedRoot.length) {
        return null;
      }
      const hex = encodedRoot.slice(i + 1, i + 3);
      if (!isLowerHexChar(hex.charCodeAt(0)) || !isLowerHexChar(hex.charCodeAt(1))) {
        return null;
      }
      const decodedCode = Number.parseInt(hex, 16);
      if (decodedCode === 0x5f || isVerbatimSlotRootChar(decodedCode)) {
        return null;
      }
      rootKey += String.fromCharCode(decodedCode);
      i += 3;
      continue;
    }
    if (isVerbatimSlotRootChar(code)) {
      rootKey += ch;
      i += 1;
      continue;
    }
    return null;
  }

  if (!rootKey || isDangerousKey(rootKey)) {
    return null;
  }
  return { rootKey, index };
}

function getSplittableContainerIndices(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length < 2) {
    return null;
  }
  const indices: number[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const elem = value[i];
    if (isContainer(elem)) {
      indices.push(i);
    } else if (elem !== null && elem !== undefined) {
      // Keep mixed primitive+container arrays intact inside a single tab.
      return null;
    }
  }
  return indices.length >= 2 ? indices : null;
}

function estimateBoundedNodeCount(
  root: Record<string, unknown>,
  excludedRootKeys: ReadonlySet<string> | undefined,
  limit: number
): number {
  let count = 0;
  const active = new WeakSet<object>();
  const stack: Array<{ node: Record<string, unknown> | unknown[]; depth: number }> = [
    { node: root, depth: 0 },
  ];
  active.add(root);

  while (stack.length > 0 && count < limit) {
    const frame = stack.pop()!;
    const { node, depth } = frame;
    if (depth > MAX_GENERIC_JSON_DEPTH) {
      continue;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        count += 1;
        if (count >= limit) return count;
        const child = node[i];
        if (isContainer(child) && !active.has(child)) {
          active.add(child);
          stack.push({ node: child, depth: depth + 1 });
        }
      }
      continue;
    }
    const keys = Object.keys(node);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (isDangerousKey(k)) continue;
      if (depth === 0 && (k === '$type' || k === '_userMappings' || excludedRootKeys?.has(k))) {
        continue;
      }
      count += 1;
      if (count >= limit) return count;
      const child = node[k];
      if (isContainer(child) && !active.has(child)) {
        active.add(child);
        stack.push({ node: child, depth: depth + 1 });
      }
    }
  }
  return count;
}

export interface DiscoverGenericJsonTabsOptions {
  readonly reservedTabIds?: ReadonlySet<string>;
  readonly excludedRootKeys?: ReadonlySet<string>;
  /** Minimum bounded node estimate required to split a top-level array into per-slot tabs (defaults to 10_000). */
  readonly minArrayNodeCount?: number;
}

export interface DiscoverGenericJsonTabsResult {
  readonly tabs: SaveTabDto[];
  readonly slotDescriptors: Map<string, SlotDescriptor>;
  readonly shouldUseLazyTabs: boolean;
}

export function discoverGenericJsonTabs(
  rawData: Record<string, unknown>,
  options?: DiscoverGenericJsonTabsOptions
): DiscoverGenericJsonTabsResult {
  const slotDescriptors = new Map<string, SlotDescriptor>();
  if (!isPlainObject(rawData)) {
    return { tabs: [], slotDescriptors, shouldUseLazyTabs: false };
  }

  const excludedRootKeys = options?.excludedRootKeys;
  const callerReserved = options?.reservedTabIds;
  const minArrayNodeCount =
    typeof options?.minArrayNodeCount === 'number' &&
    Number.isFinite(options.minArrayNodeCount) &&
    options.minArrayNodeCount >= 0
      ? Math.trunc(options.minArrayNodeCount)
      : LAZY_TAB_ESTIMATED_NODE_THRESHOLD;
  const rootKeys = Object.keys(rawData);
  const splitMap = new Map<string, number[]>();
  const syntheticSlotIds = new Set<string>();

  for (const propKey of rootKeys) {
    if (
      GENERIC_JSON_RESERVED_ROOT_KEYS.has(propKey) ||
      isDangerousKey(propKey) ||
      excludedRootKeys?.has(propKey)
    ) {
      continue;
    }
    const indices = getSplittableContainerIndices(rawData[propKey]);
    if (!indices) continue;
    if (
      minArrayNodeCount > 0 &&
      estimateBoundedNodeCount({ [propKey]: rawData[propKey] }, undefined, minArrayNodeCount) <
        minArrayNodeCount
    ) {
      continue;
    }
    const encoded = encodeSlotRootKey(propKey);
    splitMap.set(propKey, indices);
    for (const idx of indices) {
      const tabId = `${SLOT_TAB_PREFIX}${encoded}_${idx}`;
      syntheticSlotIds.add(tabId);
      slotDescriptors.set(tabId, { rootKey: propKey, index: idx });
    }
  }

  const effectiveReservedTabIds =
    syntheticSlotIds.size > 0
      ? new Set<string>([...(callerReserved ?? []), ...syntheticSlotIds])
      : callerReserved;

  let hasVariablesTab =
    (!excludedRootKeys?.has('int_map') && isPlainObject(rawData.int_map)) ||
    (!excludedRootKeys?.has('float_map') && isPlainObject(rawData.float_map)) ||
    (!excludedRootKeys?.has('string_map') && isPlainObject(rawData.string_map)) ||
    (!excludedRootKeys?.has('variables') && isContainer(rawData.variables));

  const hasSwitchesTab =
    (!excludedRootKeys?.has('bool_map') && isPlainObject(rawData.bool_map)) ||
    (!excludedRootKeys?.has('switches') && isContainer(rawData.switches));

  const bodyTabs: SaveTabDto[] = [];
  for (const propKey of rootKeys) {
    if (
      GENERIC_JSON_RESERVED_ROOT_KEYS.has(propKey) ||
      isDangerousKey(propKey) ||
      excludedRootKeys?.has(propKey)
    ) {
      continue;
    }
    const val = rawData[propKey];
    const indices = splitMap.get(propKey);
    if (indices) {
      const encoded = encodeSlotRootKey(propKey);
      for (const idx of indices) {
        const tabId = `${SLOT_TAB_PREFIX}${encoded}_${idx}`;
        bodyTabs.push({
          id: tabId,
          label: `${propKey} [${idx}]`,
          count: undefined,
          loaded: false,
          kind: 'array-slot',
          slotRoot: propKey,
          slotIndex: idx,
        });
      }
      continue;
    }
    if (isContainer(val)) {
      if (VALID_TAB_ID_REGEX.test(propKey) && !effectiveReservedTabIds?.has(propKey)) {
        bodyTabs.push({
          id: propKey,
          label: Object.hasOwn(BUILTIN_GENERIC_TAB_LABELS, propKey)
            ? BUILTIN_GENERIC_TAB_LABELS[propKey]
            : propKey,
          count: undefined,
          loaded: false,
          kind: 'root',
        });
      } else {
        hasVariablesTab = true;
      }
    } else {
      hasVariablesTab = true;
    }
  }

  const tabs: SaveTabDto[] = [];
  if (hasVariablesTab) {
    tabs.push({
      id: 'variables',
      label: BUILTIN_GENERIC_TAB_LABELS.variables,
      count: undefined,
      loaded: false,
      kind: 'root',
    });
  }
  if (hasSwitchesTab) {
    tabs.push({
      id: 'switches',
      label: BUILTIN_GENERIC_TAB_LABELS.switches,
      count: undefined,
      loaded: false,
      kind: 'root',
    });
  }
  tabs.push(...bodyTabs);

  const shouldUseLazyTabs =
    slotDescriptors.size > 0 &&
    estimateBoundedNodeCount(rawData, excludedRootKeys, LAZY_TAB_ESTIMATED_NODE_THRESHOLD) >=
      LAZY_TAB_ESTIMATED_NODE_THRESHOLD;

  return { tabs, slotDescriptors, shouldUseLazyTabs };
}

export function extractGenericJsonTab(
  rawData: Record<string, unknown>,
  tabId: string,
  descriptor: SlotDescriptor | undefined,
  addField: AddSaveFieldFn,
  shouldCancel?: () => boolean,
  options?: GenericJsonExtractOptions
): void {
  if (!isPlainObject(rawData) || typeof tabId !== 'string' || !tabId || isDangerousKey(tabId)) {
    return;
  }

  const maxVisits = resolveMaxGenericJsonVisits(options);
  if (typeof options?.initialVisits === 'number' && options.initialVisits > maxVisits) {
    const safeActual = Number.isFinite(options.initialVisits)
      ? Math.trunc(options.initialVisits)
      : null;
    throw new SaveCodecError(
      formatSaveVisitLimitError(safeActual, maxVisits, 'Generic JSON schema traversal'),
      'SAVE_VISIT_LIMIT_EXCEEDED',
      { meta: { actualVisits: safeActual, limitVisits: maxVisits } }
    );
  }
  const initialVisits =
    typeof options?.initialVisits === 'number' &&
    Number.isFinite(options.initialVisits) &&
    options.initialVisits > 0
      ? Math.trunc(options.initialVisits)
      : 0;
  const excludedRootKeys = options?.excludedRootKeys;
  const reservedTabIds = options?.reservedTabIds;
  const slotDescriptors = options?.slotDescriptors;

  const activeStack = new WeakSet<object>();
  activeStack.add(rawData);
  const state: TraversalState = { visits: initialVisits, maxVisits };

  if (descriptor !== undefined) {
    const { rootKey, index } = descriptor;
    if (
      typeof rootKey !== 'string' ||
      !rootKey ||
      isDangerousKey(rootKey) ||
      rootKey === '$type' ||
      rootKey === '_userMappings' ||
      excludedRootKeys?.has(rootKey) ||
      !Object.hasOwn(rawData, rootKey)
    ) {
      return;
    }
    const arr = rawData[rootKey];
    if (!Array.isArray(arr) || !Number.isSafeInteger(index) || index < 0 || index >= arr.length) {
      return;
    }
    const slotNode = arr[index];
    if (!isContainer(slotNode)) {
      return;
    }
    visitGenericJsonNode(slotNode, tabId, '', 1, state, activeStack, addField, shouldCancel);
    return;
  }

  if (tabId === 'switches') {
    if (!excludedRootKeys?.has('bool_map') && isPlainObject(rawData.bool_map)) {
      extractFlatMap('switches', rawData.bool_map, false, 'boolean', state, addField, shouldCancel);
    }
    if (!excludedRootKeys?.has('switches') && isContainer(rawData.switches)) {
      extractScopedContainer(
        'switches',
        rawData.switches,
        false,
        'boolean',
        state,
        activeStack,
        addField,
        shouldCancel
      );
    }
    return;
  }

  if (tabId === 'variables') {
    const splitRootKeys = new Set<string>();
    if (slotDescriptors) {
      for (const desc of slotDescriptors.values()) {
        splitRootKeys.add(desc.rootKey);
      }
    }
    if (!excludedRootKeys?.has('int_map') && isPlainObject(rawData.int_map)) {
      extractFlatMap('variables', rawData.int_map, 0, 'number', state, addField, shouldCancel);
    }
    if (!excludedRootKeys?.has('float_map') && isPlainObject(rawData.float_map)) {
      extractFlatMap('variables', rawData.float_map, 0, 'number', state, addField, shouldCancel);
    }
    if (!excludedRootKeys?.has('string_map') && isPlainObject(rawData.string_map)) {
      extractFlatMap('variables', rawData.string_map, '', 'string', state, addField, shouldCancel);
    }
    if (!excludedRootKeys?.has('variables') && isContainer(rawData.variables)) {
      extractScopedContainer(
        'variables',
        rawData.variables,
        0,
        'number',
        state,
        activeStack,
        addField,
        shouldCancel
      );
    }
    const sealMeta = readJsonIntegritySealMeta(rawData);
    for (const propKey of Object.keys(rawData)) {
      if (shouldCancel?.()) {
        throw new SaveCodecError('Save schema extraction cancelled by user', 'PARSE_FAILED');
      }
      if (
        GENERIC_JSON_RESERVED_ROOT_KEYS.has(propKey) ||
        isDangerousKey(propKey) ||
        excludedRootKeys?.has(propKey) ||
        splitRootKeys.has(propKey)
      ) {
        continue;
      }
      const val = rawData[propKey];
      if (isContainer(val)) {
        const isFallback = !VALID_TAB_ID_REGEX.test(propKey) || Boolean(reservedTabIds?.has(propKey));
        if (!isFallback) continue;
        visitGenericJsonNode(
          val,
          'variables',
          escapeGenericJsonSegment(propKey),
          1,
          state,
          activeStack,
          addField,
          shouldCancel
        );
      } else {
        incrementVisits(state);
        if (typeof val === 'string' && isOversizedOpaqueBlob(val)) continue;
        const isSealedHash = propKey === sealMeta?.hashKey;
        addField('variables', propKey, val, 0, 'number', undefined, isSealedHash ? true : undefined);
      }
    }
    return;
  }

  if (
    GENERIC_JSON_RESERVED_ROOT_KEYS.has(tabId) ||
    excludedRootKeys?.has(tabId) ||
    reservedTabIds?.has(tabId) ||
    !Object.hasOwn(rawData, tabId) ||
    !isContainer(rawData[tabId])
  ) {
    return;
  }

  visitGenericJsonNode(rawData[tabId], tabId, '', 1, state, activeStack, addField, shouldCancel);
}

interface TraversalState {
  visits: number;
  maxVisits: number;
}

export function resolveMaxGenericJsonVisits(options?: {
  maxNodeVisits?: number;
  allowLargeSaves?: boolean;
}): number {
  const raw = options?.maxNodeVisits;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const truncated = Math.trunc(raw);
    if (truncated > 0) {
      return truncated;
    }
  }
  return options?.allowLargeSaves === true
    ? LARGE_SAVE_MAX_GENERIC_JSON_VISITS
    : MAX_GENERIC_JSON_VISITS;
}

export function isOversizedOpaqueBlob(val: string): boolean {
  if (val.length < OPAQUE_BLOB_MIN_LENGTH) {
    return false;
  }
  let start = 0;
  let end = val.length;
  while (start < end && /\s/.test(val[start])) {
    start += 1;
  }
  while (end > start && /\s/.test(val[end - 1])) {
    end -= 1;
  }
  if (end - start < OPAQUE_BLOB_MIN_LENGTH) {
    return false;
  }
  const trimmed = start === 0 && end === val.length ? val : val.slice(start, end);
  return (
    DATA_URI_IMAGE_BASE64_REGEX.test(trimmed) ||
    BASE64_LIKE_PAYLOAD_REGEX.test(trimmed)
  );
}

export type GenericJsonPathSegment =
  | { kind: 'prop'; key: string }
  | { kind: 'index'; index: number };

function defaultScalarForType(t: 'number' | 'string' | 'boolean'): number | string | boolean {
  if (t === 'boolean') return false;
  if (t === 'string') return '';
  return 0;
}

function isContainer(val: unknown): val is Record<string, unknown> | unknown[] {
  return Array.isArray(val) || isPlainObject(val);
}

function isScalar(val: unknown): val is number | string | boolean {
  return typeof val === 'number' || typeof val === 'string' || typeof val === 'boolean';
}

export function escapeGenericJsonSegment(segment: string): string {
  return segment.replace(/[\\.\[\]]/g, '\\$&');
}

/**
 * Parses a delimiter-escaped path such as `AccountData.NowMoney`,
 * `SkillTreeList[0].Level`, `[0].BuffId`, or `a\.b.slot\[0\]` into structured segments.
 * Returns null if syntax is malformed or any segment is a dangerous prototype key.
 */
export function parseGenericJsonPath(pathStr: string): GenericJsonPathSegment[] | null {
  if (!pathStr) return null;

  const segments: GenericJsonPathSegment[] = [];
  let i = 0;

  while (i < pathStr.length) {
    const ch = pathStr[i];

    if (ch === '[') {
      const closeIdx = pathStr.indexOf(']', i + 1);
      if (closeIdx === -1) return null;
      const rawIndex = pathStr.slice(i + 1, closeIdx);
      if (!CANONICAL_ARRAY_INDEX_REGEX.test(rawIndex)) return null;
      const index = Number.parseInt(rawIndex, 10);
      if (!Number.isSafeInteger(index)) return null;
      segments.push({ kind: 'index', index });
      i = closeIdx + 1;
      if (i < pathStr.length) {
        if (pathStr[i] === '.') {
          i += 1;
          if (i >= pathStr.length) return null;
        } else if (pathStr[i] !== '[') {
          return null;
        }
      }
      continue;
    }

    if (ch === '.' || ch === ']') {
      return null;
    }

    let prop = '';
    while (i < pathStr.length) {
      const c = pathStr[i];
      if (c === '\\') {
        if (i + 1 >= pathStr.length) return null;
        prop += pathStr[i + 1];
        i += 2;
        continue;
      }
      if (c === '.' || c === '[') {
        break;
      }
      if (c === ']') {
        return null;
      }
      prop += c;
      i += 1;
    }

    if (!prop || isDangerousKey(prop)) return null;
    segments.push({ kind: 'prop', key: prop });

    if (i < pathStr.length && pathStr[i] === '.') {
      i += 1;
      if (i >= pathStr.length) return null;
    }
  }

  return segments.length > 0 ? segments : null;
}

function incrementVisits(state: TraversalState): void {
  state.visits += 1;
  if (state.visits > state.maxVisits) {
    throw new SaveCodecError(
      formatSaveVisitLimitError(
        state.visits,
        state.maxVisits,
        'Generic JSON schema traversal'
      ),
      'SAVE_VISIT_LIMIT_EXCEEDED',
      { meta: { actualVisits: state.visits, limitVisits: state.maxVisits } }
    );
  }
}

const MAX_CONTEXT_LABEL_LENGTH = 80;

function readSiblingContextLabel(
  node: Record<string, unknown> | unknown[]
): string | null | undefined {
  if (!isPlainObject(node)) {
    return undefined;
  }
  if (
    Object.hasOwn(node, 'lang') &&
    Object.hasOwn(node, 'key') &&
    Object.hasOwn(node, 'value')
  ) {
    return null;
  }
  if (!Object.hasOwn(node, 'name') || typeof node.name !== 'string') {
    return undefined;
  }
  if (isOversizedOpaqueBlob(node.name)) {
    return undefined;
  }
  const normalized = node.name.replace(/[\r\n]+/g, ' ').trim().normalize('NFC');
  if (normalized.length === 0 || normalized.length > MAX_CONTEXT_LABEL_LENGTH) {
    return undefined;
  }
  return normalized;
}

function visitGenericJsonNode(
  node: Record<string, unknown> | unknown[],
  tabId: string,
  keyPrefix: string,
  depth: number,
  state: TraversalState,
  activeStack: WeakSet<object>,
  addField: AddSaveFieldFn,
  shouldCancel?: () => boolean,
  inheritedContextLabel?: string
): void {
  if (shouldCancel?.()) {
    throw new SaveCodecError('Save schema extraction cancelled by user', 'PARSE_FAILED');
  }
  if (depth > MAX_GENERIC_JSON_DEPTH) {
    throw new SaveCodecError(
      'Generic JSON schema traversal exceeded maximum depth limit',
      'PARSE_FAILED'
    );
  }
  if (activeStack.has(node)) {
    throw new SaveCodecError('Circular reference detected in generic JSON save schema', 'PARSE_FAILED');
  }

  incrementVisits(state);
  const ownContext = readSiblingContextLabel(node);
  const contextLabel = ownContext === null ? undefined : (ownContext ?? inheritedContextLabel);
  activeStack.add(node);
  try {
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        if (shouldCancel?.()) {
          throw new SaveCodecError('Save schema extraction cancelled by user', 'PARSE_FAILED');
        }
        const childKey = keyPrefix ? `${keyPrefix}[${i}]` : `[${i}]`;
        const childVal = node[i];
        if (isScalar(childVal)) {
          incrementVisits(state);
          if (typeof childVal === 'string' && isOversizedOpaqueBlob(childVal)) continue;
          const defaultType = inferScalarTargetType(childVal);
          const fallbackLabel = contextLabel ? `${contextLabel} · [${i}]` : undefined;
          addField(
            tabId,
            childKey,
            childVal,
            defaultScalarForType(defaultType),
            defaultType,
            undefined,
            undefined,
            fallbackLabel,
            contextLabel
          );
        } else if (isContainer(childVal)) {
          visitGenericJsonNode(
            childVal,
            tabId,
            childKey,
            depth + 1,
            state,
            activeStack,
            addField,
            shouldCancel,
            contextLabel
          );
        }
      }
      return;
    }

    for (const k of Object.keys(node)) {
      if (shouldCancel?.()) {
        throw new SaveCodecError('Save schema extraction cancelled by user', 'PARSE_FAILED');
      }
      if (isDangerousKey(k)) continue;

      const escapedKey = escapeGenericJsonSegment(k);
      const childKey = keyPrefix ? `${keyPrefix}.${escapedKey}` : escapedKey;
      const childVal = node[k];

      if (isScalar(childVal)) {
        incrementVisits(state);
        if (typeof childVal === 'string' && isOversizedOpaqueBlob(childVal)) continue;
        const defaultType = inferScalarTargetType(childVal);
        const fallbackLabel = contextLabel && k !== 'name' ? `${contextLabel} · ${k}` : undefined;
        addField(
          tabId,
          childKey,
          childVal,
          defaultScalarForType(defaultType),
          defaultType,
          undefined,
          undefined,
          fallbackLabel,
          fallbackLabel ? contextLabel : undefined
        );
      } else if (isContainer(childVal)) {
        visitGenericJsonNode(
          childVal,
          tabId,
          childKey,
          depth + 1,
          state,
          activeStack,
          addField,
          shouldCancel,
          contextLabel
        );
      }
    }
  } finally {
    activeStack.delete(node);
  }
}

function extractFlatMap(
  tabId: string,
  collection: Record<string, unknown>,
  defaultScalar: number | string | boolean,
  defaultType: 'number' | 'string' | 'boolean',
  state: TraversalState,
  addField: AddSaveFieldFn,
  shouldCancel?: () => boolean
): void {
  for (const key of Object.keys(collection)) {
    if (shouldCancel?.()) {
      throw new SaveCodecError('Save schema extraction cancelled by user', 'PARSE_FAILED');
    }
    if (key === '@c' || key.startsWith('@') || isDangerousKey(key)) continue;
    incrementVisits(state);
    const rawVal = collection[key];
    if (typeof rawVal === 'string' && isOversizedOpaqueBlob(rawVal)) continue;
    addField(tabId, key, rawVal, defaultScalar, defaultType);
  }
}

function extractScopedContainer(
  tabId: string,
  container: Record<string, unknown> | unknown[],
  defaultScalar: number | string | boolean,
  defaultType: 'number' | 'string' | 'boolean',
  state: TraversalState,
  activeStack: WeakSet<object>,
  addField: AddSaveFieldFn,
  shouldCancel?: () => boolean
): void {
  if (activeStack.has(container)) {
    throw new SaveCodecError('Circular reference detected in generic JSON save schema', 'PARSE_FAILED');
  }
  activeStack.add(container);
  try {
    if (Array.isArray(container)) {
      for (let i = 0; i < container.length; i += 1) {
        if (shouldCancel?.()) {
          throw new SaveCodecError('Save schema extraction cancelled by user', 'PARSE_FAILED');
        }
        const childVal = container[i];
        if (isContainer(childVal)) {
          visitGenericJsonNode(
            childVal,
            tabId,
            `[${i}]`,
            1,
            state,
            activeStack,
            addField,
            shouldCancel
          );
        } else {
          incrementVisits(state);
          if (typeof childVal === 'string' && isOversizedOpaqueBlob(childVal)) continue;
          addField(tabId, String(i), childVal, defaultScalar, defaultType);
        }
      }
      return;
    }

    for (const key of Object.keys(container)) {
      if (shouldCancel?.()) {
        throw new SaveCodecError('Save schema extraction cancelled by user', 'PARSE_FAILED');
      }
      if (key === '@c' || key.startsWith('@') || isDangerousKey(key)) continue;
      const childVal = container[key];
      if (isContainer(childVal)) {
        visitGenericJsonNode(
          childVal,
          tabId,
          escapeGenericJsonSegment(key),
          1,
          state,
          activeStack,
          addField,
          shouldCancel
        );
      } else {
        incrementVisits(state);
        if (typeof childVal === 'string' && isOversizedOpaqueBlob(childVal)) continue;
        addField(tabId, key, childVal, defaultScalar, defaultType);
      }
    }
  } finally {
    activeStack.delete(container);
  }
}

export function extractGenericJsonSchema(
  rawData: Record<string, unknown>,
  addField: AddSaveFieldFn,
  shouldCancel?: () => boolean,
  options?: GenericJsonExtractOptions
): void {
  if (!isPlainObject(rawData)) {
    return;
  }
  const maxVisits = resolveMaxGenericJsonVisits(options);
  if (typeof options?.initialVisits === 'number' && options.initialVisits > maxVisits) {
    const safeActual = Number.isFinite(options.initialVisits)
      ? Math.trunc(options.initialVisits)
      : null;
    throw new SaveCodecError(
      formatSaveVisitLimitError(safeActual, maxVisits, 'Generic JSON schema traversal'),
      'SAVE_VISIT_LIMIT_EXCEEDED',
      { meta: { actualVisits: safeActual, limitVisits: maxVisits } }
    );
  }
  const initialVisits =
    typeof options?.initialVisits === 'number' &&
    Number.isFinite(options.initialVisits) &&
    options.initialVisits > 0
      ? Math.trunc(options.initialVisits)
      : 0;
  const excludedRootKeys = options?.excludedRootKeys;
  const reservedTabIds = options?.reservedTabIds;

  const activeStack = new WeakSet<object>();
  activeStack.add(rawData);
  const state: TraversalState = { visits: initialVisits, maxVisits };

  if (!excludedRootKeys?.has('int_map') && isPlainObject(rawData.int_map)) {
    extractFlatMap('variables', rawData.int_map, 0, 'number', state, addField, shouldCancel);
  }
  if (!excludedRootKeys?.has('float_map') && isPlainObject(rawData.float_map)) {
    extractFlatMap('variables', rawData.float_map, 0, 'number', state, addField, shouldCancel);
  }
  if (!excludedRootKeys?.has('string_map') && isPlainObject(rawData.string_map)) {
    extractFlatMap('variables', rawData.string_map, '', 'string', state, addField, shouldCancel);
  }
  if (!excludedRootKeys?.has('bool_map') && isPlainObject(rawData.bool_map)) {
    extractFlatMap('switches', rawData.bool_map, false, 'boolean', state, addField, shouldCancel);
  }
  if (!excludedRootKeys?.has('variables') && isContainer(rawData.variables)) {
    extractScopedContainer(
      'variables',
      rawData.variables,
      0,
      'number',
      state,
      activeStack,
      addField,
      shouldCancel
    );
  }
  if (!excludedRootKeys?.has('switches') && isContainer(rawData.switches)) {
    extractScopedContainer(
      'switches',
      rawData.switches,
      false,
      'boolean',
      state,
      activeStack,
      addField,
      shouldCancel
    );
  }

  const sealMeta = readJsonIntegritySealMeta(rawData);
  for (const propKey of Object.keys(rawData)) {
    if (shouldCancel?.()) {
      throw new SaveCodecError('Save schema extraction cancelled by user', 'PARSE_FAILED');
    }
    if (
      GENERIC_JSON_RESERVED_ROOT_KEYS.has(propKey) ||
      isDangerousKey(propKey) ||
      excludedRootKeys?.has(propKey)
    ) {
      continue;
    }

    const val = rawData[propKey];
    if (isContainer(val)) {
      const targetTab =
        VALID_TAB_ID_REGEX.test(propKey) && !reservedTabIds?.has(propKey) ? propKey : 'variables';
      const keyPrefix = targetTab === propKey ? '' : escapeGenericJsonSegment(propKey);
      visitGenericJsonNode(
        val,
        targetTab,
        keyPrefix,
        1,
        state,
        activeStack,
        addField,
        shouldCancel
      );
    } else {
      incrementVisits(state);
      if (typeof val === 'string' && isOversizedOpaqueBlob(val)) continue;
      const isSealedHash = propKey === sealMeta?.hashKey;
      addField('variables', propKey, val, 0, 'number', undefined, isSealedHash ? true : undefined);
    }
  }
}

type LeafWriteStatus = 'written' | 'blocked-nonfinite' | 'not-found';

function writeLeafScalar(
  container: Record<string, unknown> | unknown[],
  slot: string | number,
  rawVal: unknown,
  fallbackType: 'number' | 'string' | 'boolean',
  tabId: string,
  fullKey: string,
  logger?: EngineLogger
): LeafWriteStatus {
  const existing = (container as Record<string | number, unknown>)[slot];
  if (typeof existing === 'number' && !Number.isFinite(existing)) {
    if (logger) {
      safeLog(logger, 'warn', '[applyGenericJsonDelta] Refusing to overwrite non-finite numeric value', {
        tabId,
        key: fullKey,
      });
    }
    return 'blocked-nonfinite';
  }
  if (isContainer(existing)) {
    return 'not-found';
  }
  const targetType = inferScalarTargetType(existing, fallbackType);
  (container as Record<string | number, unknown>)[slot] = normalizeScalarValue(rawVal, targetType);
  return 'written';
}

function traverseAndMutateGenericJson(
  decodedRoot: Record<string, unknown>,
  startNode: unknown,
  pathStr: string,
  rawVal: unknown,
  tabId: string,
  fullKey: string,
  fallbackType: 'number' | 'string' | 'boolean',
  logger?: EngineLogger,
  excludedRootKeys?: ReadonlySet<string>
): LeafWriteStatus {
  const segments = parseGenericJsonPath(pathStr);
  if (!segments) {
    safeLog(logger, 'warn', '[applyGenericJsonDelta] Invalid or dangerous nested path', {
      tabId,
      key: fullKey,
    });
    return 'not-found';
  }

  let current: unknown = startNode;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    if (seg.kind === 'index') {
      if (!Array.isArray(current) || seg.index < 0 || seg.index >= current.length) {
        safeLog(logger, 'warn', '[applyGenericJsonDelta] Out-of-bounds array index in path', {
          tabId,
          key: fullKey,
          index: seg.index,
        });
        return 'not-found';
      }
      current = current[seg.index];
    } else {
      if (
        !isPlainObject(current) ||
        isDangerousKey(seg.key) ||
        (current === decodedRoot &&
          (seg.key === '$type' || seg.key === '_userMappings' || excludedRootKeys?.has(seg.key))) ||
        !Object.hasOwn(current, seg.key)
      ) {
        safeLog(logger, 'warn', '[applyGenericJsonDelta] Missing or blocked intermediate property', {
          tabId,
          key: fullKey,
          segment: seg.key,
        });
        return 'not-found';
      }
      current = current[seg.key];
    }
  }

  const leaf = segments[segments.length - 1];
  if (leaf.kind === 'index') {
    if (!Array.isArray(current) || leaf.index < 0 || leaf.index >= current.length) {
      safeLog(logger, 'warn', '[applyGenericJsonDelta] Out-of-bounds leaf array index', {
        tabId,
        key: fullKey,
        index: leaf.index,
      });
      return 'not-found';
    }
    return writeLeafScalar(current, leaf.index, rawVal, fallbackType, tabId, fullKey, logger);
  }

  if (
    !isPlainObject(current) ||
    isDangerousKey(leaf.key) ||
    (current === decodedRoot &&
      (leaf.key === '$type' || leaf.key === '_userMappings' || excludedRootKeys?.has(leaf.key))) ||
    !Object.hasOwn(current, leaf.key)
  ) {
    safeLog(logger, 'warn', '[applyGenericJsonDelta] Missing or blocked leaf property', {
      tabId,
      key: fullKey,
      segment: leaf.key,
    });
    return 'not-found';
  }

  return writeLeafScalar(current, leaf.key, rawVal, fallbackType, tabId, fullKey, logger);
}

function tryMutateDirectScopedContainer(
  container: unknown,
  key: string,
  rawVal: unknown,
  fallbackType: 'number' | 'string' | 'boolean',
  tabId: string,
  logger?: EngineLogger
): LeafWriteStatus {
  if (Array.isArray(container) && CANONICAL_ARRAY_INDEX_REGEX.test(key)) {
    const idx = Number.parseInt(key, 10);
    if (idx >= 0 && idx < container.length) {
      return writeLeafScalar(container, idx, rawVal, fallbackType, tabId, key, logger);
    }
  }
  if (isPlainObject(container) && !isDangerousKey(key) && Object.hasOwn(container, key)) {
    return writeLeafScalar(container, key, rawVal, fallbackType, tabId, key, logger);
  }
  return 'not-found';
}

export function applyGenericJsonDelta(
  decoded: Record<string, unknown>,
  tabId: string,
  key: string,
  rawVal: unknown,
  logger?: EngineLogger,
  options?: GenericJsonDeltaOptions
): void {
  if (!isPlainObject(decoded)) {
    if (logger) {
      safeLog(logger, 'warn', '[applyGenericJsonDelta] Non-plain-object decoded payload passed to applyGenericJsonDelta', {
        rawType: decoded === null ? 'null' : Array.isArray(decoded) ? 'array' : typeof decoded,
        ...(typeof tabId === 'string'
          ? { tabId }
          : { tabIdType: tabId === null ? 'null' : typeof tabId }),
        ...(typeof key === 'string'
          ? { key }
          : { keyType: key === null ? 'null' : typeof key }),
      });
    }
    return;
  }

  const excludedRootKeys = options?.excludedRootKeys;
  const reservedTabIds = options?.reservedTabIds;

  if (
    typeof tabId !== 'string' ||
    typeof key !== 'string' ||
    !tabId ||
    !key ||
    tabId === '$type' ||
    tabId === '_userMappings' ||
    isDangerousKey(tabId)
  ) {
    if (logger) {
      safeLog(logger, 'warn', '[applyGenericJsonDelta] Rejected dangerous or reserved tab', {
        ...(typeof tabId === 'string'
          ? { tabId }
          : { tabIdType: tabId === null ? 'null' : typeof tabId }),
        ...(typeof key === 'string'
          ? { key }
          : { keyType: key === null ? 'null' : typeof key }),
      });
    }
    return;
  }

  const slotDescriptor = options?.slotDescriptors?.get(tabId);
  if (slotDescriptor !== undefined) {
    const { rootKey, index } = slotDescriptor;
    let failureReason: string | null = null;
    let startNode: unknown = undefined;
    if (typeof rootKey !== 'string' || !rootKey) {
      failureReason = 'invalid-root-key';
    } else if (isDangerousKey(rootKey) || rootKey === '$type' || rootKey === '_userMappings') {
      failureReason = 'dangerous-root-key';
    } else if (excludedRootKeys?.has(rootKey)) {
      failureReason = 'excluded-root-key';
    } else if (!Object.hasOwn(decoded, rootKey)) {
      failureReason = 'missing-root-key';
    } else {
      const arr = decoded[rootKey];
      if (!Array.isArray(arr)) {
        failureReason = 'root-not-array';
      } else if (!Number.isSafeInteger(index) || index < 0 || index >= arr.length) {
        failureReason = 'index-out-of-bounds';
      } else if (!isContainer(arr[index])) {
        failureReason = 'slot-not-container';
      } else {
        startNode = arr[index];
      }
    }

    if (failureReason !== null) {
      safeLog(logger, 'warn', '[applyGenericJsonDelta] Rejected invalid array-slot descriptor', {
        tabId,
        key,
        rootKey,
        index,
        reason: failureReason,
      });
      return;
    }

    if (
      traverseAndMutateGenericJson(
        decoded,
        startNode,
        key,
        rawVal,
        tabId,
        key,
        'number',
        logger,
        excludedRootKeys
      ) === 'not-found'
    ) {
      safeLog(logger, 'warn', '[applyGenericJsonDelta] Failed to resolve nested target key in slot', {
        tabId,
        key,
        rootKey,
        index,
      });
    }
    return;
  }

  if (reservedTabIds?.has(tabId)) {
    if (logger) {
      safeLog(logger, 'warn', '[applyGenericJsonDelta] Rejected dangerous or reserved tab', {
        tabId,
        key,
      });
    }
    return;
  }

  if (tabId === 'switches') {
    const val = normalizeScalarValue(rawVal, 'boolean');
    if (
      !excludedRootKeys?.has('bool_map') &&
      isPlainObject(decoded.bool_map) &&
      !isDangerousKey(key) &&
      (Object.hasOwn(decoded.bool_map, key) ||
        excludedRootKeys?.has('switches') ||
        !isContainer(decoded.switches))
    ) {
      if (writeLeafScalar(decoded.bool_map, key, val, 'boolean', tabId, key, logger) !== 'not-found') {
        return;
      }
    }
    if (!excludedRootKeys?.has('switches') && isContainer(decoded.switches)) {
      if (tryMutateDirectScopedContainer(decoded.switches, key, val, 'boolean', tabId, logger) !== 'not-found') {
        return;
      }
      if (
        traverseAndMutateGenericJson(
          decoded,
          decoded.switches,
          key,
          val,
          tabId,
          key,
          'boolean',
          logger,
          excludedRootKeys
        ) !== 'not-found'
      ) {
        return;
      }
      return;
    }
    if (
      !isDangerousKey(key) &&
      !excludedRootKeys?.has(key) &&
      key !== '$type' &&
      key !== '_userMappings' &&
      Object.hasOwn(decoded, key) &&
      !isContainer(decoded[key])
    ) {
      writeLeafScalar(decoded, key, val, 'boolean', tabId, key, logger);
      return;
    }
    safeLog(logger, 'warn', '[applyGenericJsonDelta] Failed to resolve switch target key', {
      tabId,
      key,
    });
    return;
  }

  if (tabId === 'variables') {
    if (!isDangerousKey(key)) {
      if (
        !excludedRootKeys?.has('int_map') &&
        isPlainObject(decoded.int_map) &&
        Object.hasOwn(decoded.int_map, key)
      ) {
        if (writeLeafScalar(decoded.int_map, key, rawVal, 'number', tabId, key, logger) !== 'not-found') {
          return;
        }
      }
      if (
        !excludedRootKeys?.has('float_map') &&
        isPlainObject(decoded.float_map) &&
        Object.hasOwn(decoded.float_map, key)
      ) {
        if (writeLeafScalar(decoded.float_map, key, rawVal, 'number', tabId, key, logger) !== 'not-found') {
          return;
        }
      }
      if (
        !excludedRootKeys?.has('string_map') &&
        isPlainObject(decoded.string_map) &&
        Object.hasOwn(decoded.string_map, key)
      ) {
        if (writeLeafScalar(decoded.string_map, key, rawVal, 'string', tabId, key, logger) !== 'not-found') {
          return;
        }
      }
    }

    if (!excludedRootKeys?.has('variables') && isContainer(decoded.variables)) {
      if (tryMutateDirectScopedContainer(decoded.variables, key, rawVal, 'number', tabId, logger) !== 'not-found') {
        return;
      }
      if (
        traverseAndMutateGenericJson(
          decoded,
          decoded.variables,
          key,
          rawVal,
          tabId,
          key,
          'number',
          logger,
          excludedRootKeys
        ) !== 'not-found'
      ) {
        return;
      }
    }

    if (
      !isDangerousKey(key) &&
      !GENERIC_JSON_RESERVED_ROOT_KEYS.has(key) &&
      !excludedRootKeys?.has(key) &&
      Object.hasOwn(decoded, key) &&
      !isContainer(decoded[key])
    ) {
      writeLeafScalar(decoded, key, rawVal, 'number', tabId, key, logger);
      return;
    }

    if (
      traverseAndMutateGenericJson(
        decoded,
        decoded,
        key,
        rawVal,
        tabId,
        key,
        'number',
        logger,
        excludedRootKeys
      ) !== 'not-found'
    ) {
      return;
    }

    safeLog(logger, 'warn', '[applyGenericJsonDelta] Failed to resolve variable target key', {
      tabId,
      key,
    });
    return;
  }

  if (excludedRootKeys?.has(tabId)) {
    if (logger) {
      safeLog(logger, 'warn', '[applyGenericJsonDelta] Rejected excluded root tab container', {
        tabId,
        key,
      });
    }
    return;
  }

  if (!Object.hasOwn(decoded, tabId) || !isContainer(decoded[tabId])) {
    safeLog(logger, 'warn', '[applyGenericJsonDelta] Missing generic JSON root tab container', {
      tabId,
      key,
    });
    return;
  }

  if (
    traverseAndMutateGenericJson(
      decoded,
      decoded[tabId],
      key,
      rawVal,
      tabId,
      key,
      'number',
      logger,
      excludedRootKeys
    ) === 'not-found'
  ) {
    safeLog(logger, 'warn', '[applyGenericJsonDelta] Failed to resolve nested target key', {
      tabId,
      key,
    });
  }
}
