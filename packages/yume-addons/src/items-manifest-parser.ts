import { AddonError } from './errors.js';
import { isReservedHostArtifact } from './path-utils.js';
import type {
  AddonActionSpec,
  AddonConfigField,
  AddonItemCategorySpec,
  AddonItemRoot,
  AddonVariantAsset,
  DirectoryPatternItemCategorySpec,
  DirectorySwapSpec,
  PinnedActionToken,
} from './types.js';

export {
  isCompanionVariantEligible,
  resolveAddonCapabilities,
  resolveEffectiveCleanOnExit,
  resolvePinnedMenuEntries,
} from './capabilities.js';

export const DEFAULT_SWAP_BACKUP_SUFFIX = '.yumeshelf-orig';
export const MAX_ITEM_CATEGORIES = 16;
export const MAX_ITEM_PATTERNS = 16;
export const MAX_ITEM_PATHS = 16;
export const RESERVED_ACTIONS_TAB_TOKEN = 'actions_tab';

const ITEM_CATEGORY_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const BACKUP_SUFFIX_PATTERN = /^\.[A-Za-z0-9][A-Za-z0-9._-]{1,31}$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const WINDOWS_RESERVED_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SESSION_CORRUPT_PREFIX = '.yumeshelf-session.json.corrupt.';

function assertStrictPlainObj(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must be a plain object`);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must be a plain object`);
  }
  return value as Record<string, unknown>;
}

function assertNonEmptyTrimmedString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must be a non-empty string`);
  }
  return value;
}

function assertSafeSegment(segment: string, field: string): void {
  if (segment.length === 0) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must not contain empty path segments`);
  }
  if (segment === '.' || segment === '..') {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must not contain "." or ".." segments`);
  }
  if (CONTROL_CHAR_PATTERN.test(segment)) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must not contain control characters`);
  }
  if (segment.endsWith('.') || segment.endsWith(' ')) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "${field}" segment "${segment}" must not end with a dot or space`
    );
  }
  if (WINDOWS_RESERVED_DEVICE_RE.test(segment)) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "${field}" segment "${segment}" uses a reserved Windows device name`
    );
  }
}

function assertSafeRelativePosixPath(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must be a non-empty relative POSIX path`);
  }
  if (CONTROL_CHAR_PATTERN.test(value)) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must not contain control characters`);
  }
  if (value.includes('\\') || value.includes(':')) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "${field}" must be a relative POSIX path without backslashes or colons`
    );
  }
  if (value.startsWith('/') || value.endsWith('/')) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "${field}" must not have a leading or trailing "/"`
    );
  }
  const segments = value.split('/');
  for (const seg of segments) {
    assertSafeSegment(seg, field);
  }
  return value;
}

function assertSafeDescriptorFile(
  value: unknown,
  field: string,
  backupSuffix: string
): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must be a non-empty filename`);
  }
  if (value.includes('/') || value.includes('\\') || value.includes(':')) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "${field}" must be a single safe filename without path separators or colons`
    );
  }
  assertSafeSegment(value, field);
  if (
    isReservedHostArtifact(value, {
      backupSuffix,
      allowDefaultDescriptorFile: true,
    })
  ) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "${field}" conflicts with a reserved host artifact filename ("${value}")`
    );
  }
  return value;
}

function foldPosixKey(rawPath: string): string {
  const parts = rawPath.replace(/\\/g, '/').split('/');
  const normalized: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') {
      continue;
    }
    normalized.push(part);
  }
  return normalized.join('/').normalize('NFC').toLowerCase();
}

function hasPathOverlap(a: string, b: string): boolean {
  const ka = foldPosixKey(a);
  const kb = foldPosixKey(b);
  if (ka.length === 0 || kb.length === 0) {
    return false;
  }
  return ka === kb || ka.startsWith(`${kb}/`) || kb.startsWith(`${ka}/`);
}

function splitPatternParts(pattern: string): {
  readonly parentDir: string;
  readonly prefix: string;
  readonly hasWildcard: boolean;
} {
  const slashIdx = pattern.lastIndexOf('/');
  const parentDir = slashIdx === -1 ? '' : pattern.slice(0, slashIdx);
  const lastSeg = slashIdx === -1 ? pattern : pattern.slice(slashIdx + 1);
  if (lastSeg.endsWith('*')) {
    return {
      parentDir,
      prefix: lastSeg.slice(0, -1),
      hasWildcard: true,
    };
  }
  return {
    parentDir,
    prefix: lastSeg,
    hasWildcard: false,
  };
}

function assertSafeDirectoryPattern(
  value: unknown,
  field: string,
  root: AddonItemRoot,
  backupSuffix: string,
  descriptorFile: string | undefined
): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must be a non-empty pattern`);
  }
  if (CONTROL_CHAR_PATTERN.test(value)) {
    throw new AddonError('MANIFEST_INVALID', `Field "${field}" must not contain control characters`);
  }
  if (value.includes('\\') || value.includes(':')) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "${field}" must be a relative POSIX pattern without backslashes or colons`
    );
  }
  if (value.startsWith('/') || value.endsWith('/')) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "${field}" must not have a leading or trailing "/"`
    );
  }

  const starCount = (value.match(/\*/g) ?? []).length;
  if (starCount > 1) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "${field}" may contain at most one trailing "*" wildcard`
    );
  }

  const segments = value.split('/');
  for (let i = 0; i < segments.length - 1; i++) {
    if (segments[i].includes('*')) {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Field "${field}" wildcard "*" is only permitted in the final path segment`
      );
    }
    assertSafeSegment(segments[i], field);
  }

  const lastSeg = segments[segments.length - 1];
  if (starCount === 1) {
    if (!lastSeg.endsWith('*') || lastSeg === '*') {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Field "${field}" wildcard "*" must follow a non-empty prefix at the end of the final segment`
      );
    }
    const prefix = lastSeg.slice(0, -1);
    if (prefix === '.' || prefix === '..') {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Field "${field}" must not use "." or ".." as a wildcard prefix`
      );
    }
    if (prefix.endsWith(' ')) {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Field "${field}" wildcard prefix must not end with a space`
      );
    }
  } else {
    assertSafeSegment(lastSeg, field);
  }

  if (root === 'gameDir') {
    const { parentDir, prefix } = splitPatternParts(value);
    const prefixRelPath = parentDir === '' ? prefix : `${parentDir}/${prefix}`;
    if (
      isReservedHostArtifact(prefixRelPath, {
        backupSuffix,
        descriptorFile,
      })
    ) {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Field "${field}" overlaps a reserved host artifact ("${value}")`
      );
    }
    if (parentDir === '') {
      const normP = prefix.normalize('NFC').toLowerCase();
      if (
        normP.startsWith(SESSION_CORRUPT_PREFIX) ||
        SESSION_CORRUPT_PREFIX.startsWith(normP)
      ) {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Field "${field}" overlaps the session quarantine prefix ("${value}")`
        );
      }
    }
  }

  return value;
}

export function parseCleanOnExitDefault(value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw new AddonError('MANIFEST_INVALID', 'Field "cleanOnExitDefault" must be a boolean');
  }
  return value;
}

export function preExtractSwapBackupSuffix(rawDirectorySwap: unknown): string {
  if (rawDirectorySwap === undefined) {
    return DEFAULT_SWAP_BACKUP_SUFFIX;
  }
  const obj = assertStrictPlainObj(rawDirectorySwap, 'directorySwap');
  if (obj.backupSuffix === undefined) {
    return DEFAULT_SWAP_BACKUP_SUFFIX;
  }
  if (typeof obj.backupSuffix !== 'string' || !BACKUP_SUFFIX_PATTERN.test(obj.backupSuffix)) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "directorySwap.backupSuffix" must match ${BACKUP_SUFFIX_PATTERN.toString()}`
    );
  }
  return obj.backupSuffix;
}

export interface ParsedItemsSchemaResult {
  readonly itemsSchema: readonly AddonItemCategorySpec[];
  readonly selectableAsKeys: ReadonlySet<string>;
}

export function parseItemsSchema(
  value: unknown,
  options?: { readonly backupSuffix?: string }
): ParsedItemsSchemaResult {
  const backupSuffix = options?.backupSuffix ?? DEFAULT_SWAP_BACKUP_SUFFIX;
  if (!Array.isArray(value) || value.length === 0) {
    throw new AddonError('MANIFEST_INVALID', 'Field "itemsSchema" must be a non-empty array');
  }
  if (value.length > MAX_ITEM_CATEGORIES) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "itemsSchema" exceeds maximum of ${MAX_ITEM_CATEGORIES} categories`
    );
  }

  const seenIds = new Set<string>();
  const selectableAsKeys = new Set<string>();
  const categories: AddonItemCategorySpec[] = [];

  for (let i = 0; i < value.length; i++) {
    const field = `itemsSchema[${i}]`;
    const obj = assertStrictPlainObj(value[i], field);

    const id = assertNonEmptyTrimmedString(obj.id, `${field}.id`);
    if (!ITEM_CATEGORY_ID_PATTERN.test(id)) {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Invalid item category id "${id}" at ${field}.id (must match ${ITEM_CATEGORY_ID_PATTERN.toString()})`
      );
    }
    if (seenIds.has(id)) {
      throw new AddonError('MANIFEST_INVALID', `Duplicate item category id "${id}" at ${field}.id`);
    }
    seenIds.add(id);

    const label = assertNonEmptyTrimmedString(obj.label, `${field}.label`);
    const description =
      obj.description !== undefined
        ? assertNonEmptyTrimmedString(obj.description, `${field}.description`)
        : undefined;

    if (obj.root !== 'gameDir' && obj.root !== 'addonDataDir') {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Invalid root "${String(obj.root)}" at ${field}.root (expected "gameDir" or "addonDataDir")`
      );
    }
    const root: AddonItemRoot = obj.root;

    const base = {
      id,
      label,
      ...(description !== undefined ? { description } : {}),
    };

    if (obj.kind === 'directory-pattern') {
      if (obj.paths !== undefined) {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Field "${field}.paths" is forbidden for kind "directory-pattern"`
        );
      }

      const descriptorFile =
        obj.descriptorFile !== undefined
          ? assertSafeDescriptorFile(obj.descriptorFile, `${field}.descriptorFile`, backupSuffix)
          : undefined;

      if (!Array.isArray(obj.patterns) || obj.patterns.length === 0) {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Field "${field}.patterns" must be a non-empty array for kind "directory-pattern"`
        );
      }
      if (obj.patterns.length > MAX_ITEM_PATTERNS) {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Field "${field}.patterns" exceeds maximum of ${MAX_ITEM_PATTERNS} entries`
        );
      }
      const patterns = obj.patterns.map((p, j) =>
        assertSafeDirectoryPattern(p, `${field}.patterns[${j}]`, root, backupSuffix, descriptorFile)
      );

      let selectableAs: string | undefined;
      if (obj.selectableAs !== undefined) {
        selectableAs = assertNonEmptyTrimmedString(obj.selectableAs, `${field}.selectableAs`);
        if (FORBIDDEN_KEYS.has(selectableAs)) {
          throw new AddonError(
            'MANIFEST_INVALID',
            `Forbidden key "${selectableAs}" at ${field}.selectableAs`
          );
        }
        if (selectableAsKeys.has(selectableAs)) {
          throw new AddonError(
            'MANIFEST_INVALID',
            `Duplicate selectableAs binding "${selectableAs}" at ${field}.selectableAs`
          );
        }
        selectableAsKeys.add(selectableAs);
      }

      categories.push({
        ...base,
        kind: 'directory-pattern',
        root,
        patterns,
        ...(descriptorFile !== undefined ? { descriptorFile } : {}),
        ...(selectableAs !== undefined ? { selectableAs } : {}),
      });
      continue;
    }

    if (obj.kind === 'path') {
      if (obj.patterns !== undefined) {
        throw new AddonError('MANIFEST_INVALID', `Field "${field}.patterns" is forbidden for kind "path"`);
      }
      if (obj.descriptorFile !== undefined) {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Field "${field}.descriptorFile" is forbidden for kind "path"`
        );
      }
      if (obj.selectableAs !== undefined) {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Field "${field}.selectableAs" is forbidden for kind "path"`
        );
      }
      if (!Array.isArray(obj.paths) || obj.paths.length === 0) {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Field "${field}.paths" must be a non-empty array for kind "path"`
        );
      }
      if (obj.paths.length > MAX_ITEM_PATHS) {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Field "${field}.paths" exceeds maximum of ${MAX_ITEM_PATHS} entries`
        );
      }
      const paths = obj.paths.map((p, j) => {
        const safe = assertSafeRelativePosixPath(p, `${field}.paths[${j}]`);
        if (root === 'gameDir' && isReservedHostArtifact(safe, { backupSuffix })) {
          throw new AddonError(
            'MANIFEST_INVALID',
            `Field "${field}.paths[${j}]" overlaps a reserved host artifact ("${safe}")`
          );
        }
        return safe;
      });
      categories.push({
        ...base,
        kind: 'path',
        root,
        paths,
      });
      continue;
    }

    if (obj.kind === 'deployed-shims') {
      if (root !== 'gameDir') {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Field "${field}.root" must be "gameDir" for kind "deployed-shims"`
        );
      }
      if (obj.patterns !== undefined) {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Field "${field}.patterns" is forbidden for kind "deployed-shims"`
        );
      }
      if (obj.paths !== undefined) {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Field "${field}.paths" is forbidden for kind "deployed-shims"`
        );
      }
      if (obj.descriptorFile !== undefined) {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Field "${field}.descriptorFile" is forbidden for kind "deployed-shims"`
        );
      }
      if (obj.selectableAs !== undefined) {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Field "${field}.selectableAs" is forbidden for kind "deployed-shims"`
        );
      }
      categories.push({
        ...base,
        kind: 'deployed-shims',
        root: 'gameDir',
      });
      continue;
    }

    throw new AddonError(
      'MANIFEST_INVALID',
      `Invalid kind "${String(obj.kind)}" at ${field}.kind (expected "directory-pattern", "path", or "deployed-shims")`
    );
  }

  return {
    itemsSchema: categories,
    selectableAsKeys,
  };
}

function collectDeclaredShimPaths(variants: readonly AddonVariantAsset[] | undefined): string[] {
  const out: string[] = [];
  if (!variants) {
    return out;
  }
  for (const v of variants) {
    for (const file of v.shimFiles ?? []) {
      const folded = foldPosixKey(file);
      if (folded.length > 0) {
        out.push(folded);
        out.push(`${folded}.yumeshelf-bak`);
      }
    }
    for (const tpl of v.shimTemplates ?? []) {
      const folded = foldPosixKey(tpl.target);
      if (folded.length > 0) {
        out.push(folded);
        out.push(`${folded}.yumeshelf-bak`);
      }
    }
  }
  return out;
}

export function parseDirectorySwap(
  raw: unknown,
  itemsSchema: readonly AddonItemCategorySpec[] | undefined,
  configSchema: readonly AddonConfigField[] | undefined,
  variants: readonly AddonVariantAsset[] | undefined,
  backupSuffix: string
): DirectorySwapSpec {
  const obj = assertStrictPlainObj(raw, 'directorySwap');
  const itemCategoryId = assertNonEmptyTrimmedString(obj.itemCategoryId, 'directorySwap.itemCategoryId');
  const selectionSettingKey = assertNonEmptyTrimmedString(
    obj.selectionSettingKey,
    'directorySwap.selectionSettingKey'
  );

  const category = itemsSchema?.find((c) => c.id === itemCategoryId);
  if (!category || category.kind !== 'directory-pattern' || category.root !== 'gameDir') {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "directorySwap.itemCategoryId" ("${itemCategoryId}") must reference a "directory-pattern" category with root "gameDir" in itemsSchema`
    );
  }

  const dirCategory: DirectoryPatternItemCategorySpec = category;
  if (dirCategory.selectableAs !== selectionSettingKey) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "directorySwap.selectionSettingKey" ("${selectionSettingKey}") must match itemsSchema["${itemCategoryId}"].selectableAs`
    );
  }

  const configField = configSchema?.find((f) => f.key === selectionSettingKey);
  if (!configField || configField.type !== 'select') {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Field "directorySwap.selectionSettingKey" ("${selectionSettingKey}") must reference a "select" field in configSchema`
    );
  }

  if (!Array.isArray(obj.targetCandidates) || obj.targetCandidates.length === 0) {
    throw new AddonError(
      'MANIFEST_INVALID',
      'Field "directorySwap.targetCandidates" must be a non-empty array'
    );
  }

  const shimPaths = collectDeclaredShimPaths(variants);
  const targetCandidates: string[] = [];
  for (let i = 0; i < obj.targetCandidates.length; i++) {
    const field = `directorySwap.targetCandidates[${i}]`;
    const candidate = assertSafeRelativePosixPath(obj.targetCandidates[i], field);
    if (candidate.includes('*')) {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Field "${field}" must not contain wildcard characters`
      );
    }
    if (isReservedHostArtifact(candidate, { backupSuffix })) {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Field "${field}" overlaps a reserved host artifact ("${candidate}")`
      );
    }
    for (const prev of targetCandidates) {
      if (hasPathOverlap(candidate, prev)) {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Field "${field}" ("${candidate}") duplicates or overlaps target candidate "${prev}"`
        );
      }
    }
    for (const shimPath of shimPaths) {
      if (hasPathOverlap(candidate, shimPath)) {
        throw new AddonError(
          'MANIFEST_INVALID',
          `Field "${field}" ("${candidate}") overlaps declared shim target "${shimPath}"`
        );
      }
    }
    targetCandidates.push(candidate);
  }

  const hasExplicitBackupSuffix = obj.backupSuffix !== undefined;
  return {
    itemCategoryId,
    selectionSettingKey,
    targetCandidates,
    ...(hasExplicitBackupSuffix ? { backupSuffix } : {}),
  };
}

/**
 * Cross-field validation pass checking all `gameDir` `directory-pattern` and `path` categories
 * against reserved host filenames, declared shim targets/backups, and directorySwap candidates/backups.
 */
export function assertNoItemPathOverlaps(
  itemsSchema: readonly AddonItemCategorySpec[] | undefined,
  variants: readonly AddonVariantAsset[] | undefined,
  directorySwap: DirectorySwapSpec | undefined,
  backupSuffix: string
): void {
  if (!itemsSchema || itemsSchema.length === 0) {
    return;
  }

  const shimPaths = collectDeclaredShimPaths(variants);
  const swapPaths: string[] = [];
  if (directorySwap) {
    for (const candidate of directorySwap.targetCandidates) {
      const folded = foldPosixKey(candidate);
      if (folded.length > 0) {
        swapPaths.push(folded);
        swapPaths.push(`${folded}${backupSuffix.normalize('NFC').toLowerCase()}`);
      }
    }
  }

  const staticTargets = new Set<string>([
    '.yumeshelf-session.json',
    '.yumeshelf-item.json',
    ...shimPaths,
    ...swapPaths,
  ]);
  for (const cat of itemsSchema) {
    if (cat.kind === 'directory-pattern' && cat.descriptorFile) {
      staticTargets.add(cat.descriptorFile.normalize('NFC').toLowerCase());
    }
  }

  const protectedPathTargets = [...shimPaths, ...swapPaths];
  const allStaticTargets = [...staticTargets];

  for (const cat of itemsSchema) {
    if (cat.root !== 'gameDir') {
      continue;
    }

    if (cat.kind === 'directory-pattern') {
      for (let j = 0; j < cat.patterns.length; j++) {
        const pattern = cat.patterns[j];
        const { parentDir, prefix, hasWildcard } = splitPatternParts(pattern);
        const normParent = foldPosixKey(parentDir);
        const normPrefix = prefix.normalize('NFC').toLowerCase();
        const parentSegs = normParent === '' ? [] : normParent.split('/');

        for (const target of allStaticTargets) {
          const tSegs = target.split('/');
          if (tSegs.length <= parentSegs.length) {
            continue;
          }
          const sameParent = parentSegs.every((seg, idx) => tSegs[idx] === seg);
          if (!sameParent) {
            continue;
          }
          const childSeg = tSegs[parentSegs.length];
          const matches = hasWildcard ? childSeg.startsWith(normPrefix) : childSeg === normPrefix;
          if (matches) {
            throw new AddonError(
              'MANIFEST_INVALID',
              `Item pattern "${pattern}" in category "${cat.id}" overlaps protected path "${target}"`
            );
          }
        }
      }
      continue;
    }

    if (cat.kind === 'path') {
      for (const relPath of cat.paths) {
        for (const target of protectedPathTargets) {
          if (hasPathOverlap(relPath, target)) {
            throw new AddonError(
              'MANIFEST_INVALID',
              `Item path "${relPath}" in category "${cat.id}" overlaps protected path "${target}"`
            );
          }
        }
      }
    }
  }
}

export function parsePinnedActions(
  value: unknown,
  actions: readonly AddonActionSpec[] | undefined
): readonly PinnedActionToken[] {
  if (!actions || actions.length === 0) {
    throw new AddonError(
      'MANIFEST_INVALID',
      'Field "pinnedActions" requires a non-empty "actions" array'
    );
  }
  if (!Array.isArray(value)) {
    throw new AddonError('MANIFEST_INVALID', 'Field "pinnedActions" must be an array of strings');
  }

  const declaredIds = new Set(actions.map((a) => a.id));
  const seen = new Set<string>();
  const out: PinnedActionToken[] = [];

  for (let i = 0; i < value.length; i++) {
    const token = assertNonEmptyTrimmedString(value[i], `pinnedActions[${i}]`);
    if (seen.has(token)) {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Duplicate token "${token}" at pinnedActions[${i}]`
      );
    }
    if (token !== RESERVED_ACTIONS_TAB_TOKEN && !declaredIds.has(token)) {
      throw new AddonError(
        'MANIFEST_INVALID',
        `Unknown pinnedActions token "${token}" at pinnedActions[${i}] (expected "${RESERVED_ACTIONS_TAB_TOKEN}" or a declared action id)`
      );
    }
    seen.add(token);
    out.push(token);
  }

  return out;
}
