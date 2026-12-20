import { createHash } from 'node:crypto';
import * as path from 'node:path';

const WINDOWS_DRIVE_RE = /^([a-zA-Z]):(\/.*)?$/;
const UNC_PREFIX_RE = /^\/\/[^/]+\/[^/]+(\/.*)?$/;

export function isWindowsStylePath(p: string): boolean {
  return WINDOWS_DRIVE_RE.test(p) || UNC_PREFIX_RE.test(p);
}

/**
 * Normalize path separators to POSIX forward slashes while preserving
 * Windows drive roots (`C:/`) and normalizing drive-letter casing (`c:/` -> `C:/`).
 */
export function toPosixPath(p: string): string {
  let normalized = p.replace(/\\/g, '/');
  const driveMatch = WINDOWS_DRIVE_RE.exec(normalized);
  if (driveMatch) {
    const drive = driveMatch[1].toUpperCase();
    const rest = driveMatch[2] ?? '/';
    normalized = `${drive}:${rest}`;
    return normalized.length > 3 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
  }
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
}

/**
 * Resolve `target` against `baseDir` without corrupting Windows drive-letter
 * or UNC paths via `path.posix.resolve` (which treats `C:/...` as relative to cwd).
 */
export function resolveCrossPlatformPath(baseDir: string, target: string): string {
  const basePosix = toPosixPath(baseDir);
  const targetPosix = target.replace(/\\/g, '/');
  if (isWindowsStylePath(basePosix)) {
    return toPosixPath(path.win32.resolve(basePosix, targetPosix));
  }
  return toPosixPath(path.posix.resolve(basePosix, targetPosix));
}

/**
 * Cross-platform dirname that terminates at `C:/` for Windows drive roots
 * and `/` for POSIX roots instead of degrading `C:/foo` -> `C:` -> `.`.
 */
export function dirnameCrossPlatform(p: string): string {
  const norm = toPosixPath(p);
  if (isWindowsStylePath(norm)) {
    return toPosixPath(path.win32.dirname(norm));
  }
  return toPosixPath(path.posix.dirname(norm));
}

/**
 * Return true iff `targetReal` is strictly inside `rootReal` (not equal, not escaping
 * via `..`, not on another Windows drive or UNC share, and not mixing path styles).
 */
export function isStrictlyContained(rootReal: string, targetReal: string): boolean {
  const normRoot = toPosixPath(rootReal);
  const normTarget = toPosixPath(targetReal);
  if (isWindowsStylePath(normRoot) || isWindowsStylePath(normTarget)) {
    if (!isWindowsStylePath(normRoot) || !isWindowsStylePath(normTarget)) {
      return false;
    }
    const rel = path.win32.relative(normRoot, normTarget);
    return (
      rel !== '' &&
      rel !== '..' &&
      !rel.startsWith('..\\') &&
      !rel.startsWith('../') &&
      !path.win32.isAbsolute(rel)
    );
  }
  const rel = path.posix.relative(normRoot, normTarget);
  return rel !== '' && rel !== '..' && !rel.startsWith('../') && !path.posix.isAbsolute(rel);
}

/**
 * Normalize a game directory path for session tracking and comparison:
 * Windows drive paths, `\\` UNC paths, and POSIX-normalized UNC paths (`//server/share/...`)
 * route through `path.win32.resolve`; other leading `/` paths route through `path.posix.resolve`;
 * relative paths fall back to `path.resolve`.
 */
export function normalizeGameDirPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (
    /^[a-zA-Z]:[\\/]/.test(trimmed) ||
    trimmed.startsWith('\\\\') ||
    UNC_PREFIX_RE.test(trimmed)
  ) {
    return path.win32.resolve(trimmed);
  }
  if (trimmed.startsWith('/')) {
    return path.posix.resolve(trimmed);
  }
  return path.resolve(trimmed);
}

/**
 * Resolve the sibling `addon-data` directory next to `addonsDir` across POSIX and Windows paths.
 */
export function resolveDefaultAddonDataDir(addonsDir: string): string {
  const parent = dirnameCrossPlatform(addonsDir);
  return parent.endsWith('/') ? `${parent}addon-data` : `${parent}/addon-data`;
}

/**
 * Compute a deterministic lowercase SHA-256 hex hash of a game directory path.
 * Normalizes separators, resolves via platform path implementation, strips trailing separators
 * above root, applies NFC normalization, and lowercases on case-insensitive platforms (`win32`/`darwin`).
 */
export function computeGameDirHash(
  gameDir: string,
  targetPlatform: NodeJS.Platform = process.platform
): string {
  const pathImpl = targetPlatform === 'win32' ? path.win32 : path.posix;
  const normalizedSep =
    targetPlatform === 'win32' ? gameDir.replace(/\//g, '\\') : gameDir.replace(/\\/g, '/');
  let resolved = pathImpl.resolve(normalizedSep);
  const { root } = pathImpl.parse(resolved);
  while (
    resolved.length > root.length &&
    (resolved.endsWith('/') || resolved.endsWith('\\'))
  ) {
    resolved = resolved.slice(0, -1);
  }
  resolved = resolved.normalize('NFC');
  if (targetPlatform === 'win32' || targetPlatform === 'darwin') {
    resolved = resolved.toLowerCase();
  }
  return createHash('sha256').update(resolved, 'utf8').digest('hex');
}

export interface ReservedHostArtifactOptions {
  readonly backupSuffix?: string;
  readonly descriptorFile?: string;
  readonly allowDefaultDescriptorFile?: boolean;
}

const SESSION_FILE_BASENAME = '.yumeshelf-session.json';
const SESSION_CORRUPT_PREFIX = '.yumeshelf-session.json.corrupt.';
const DEFAULT_ITEM_DESCRIPTOR_BASENAME = '.yumeshelf-item.json';
const DEFAULT_SHIM_BAK_SUFFIX = '.yumeshelf-bak';
const DEFAULT_SWAP_ORIG_SUFFIX = '.yumeshelf-orig';

/**
 * Return true if a relative path collides with a host-reserved artifact filename or backup suffix.
 * Uses NFC case-folded POSIX matching with zero external dependencies.
 */
export function isReservedHostArtifact(
  relPath: string,
  options?: ReservedHostArtifactOptions
): boolean {
  const normalized = relPath
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .normalize('NFC')
    .toLowerCase();
  if (normalized.length === 0) {
    return false;
  }

  if (
    normalized === SESSION_FILE_BASENAME ||
    normalized.startsWith(SESSION_CORRUPT_PREFIX)
  ) {
    return true;
  }

  if (
    !options?.allowDefaultDescriptorFile &&
    normalized === DEFAULT_ITEM_DESCRIPTOR_BASENAME
  ) {
    return true;
  }

  const segments = normalized.split('/');
  const baseName = segments[segments.length - 1];
  const normDescriptor = options?.descriptorFile?.normalize('NFC').toLowerCase();
  if (normDescriptor !== undefined && baseName === normDescriptor) {
    return true;
  }

  const normBackupSuffix = (options?.backupSuffix ?? DEFAULT_SWAP_ORIG_SUFFIX)
    .normalize('NFC')
    .toLowerCase();

  for (const seg of segments) {
    if (
      seg.endsWith(DEFAULT_SHIM_BAK_SUFFIX) ||
      (normBackupSuffix.length > 0 && seg.endsWith(normBackupSuffix))
    ) {
      return true;
    }
  }

  return false;
}

export interface GameFolderEntry {
  readonly gameKey: string;
  readonly folderPath: string;
  readonly logicalGameId?: string;
}

export interface AliasedGameKeysResult {
  readonly aliasKeys: readonly string[];
  readonly activeCheckKeys: readonly string[];
}

/**
 * Compute a canonical folder key strictly for alias/collision grouping across game entries.
 * Do NOT substitute this inside `computeGameDirHash`, which must preserve `win32` backslash
 * hashing parity with `addon-rpgm-pretranslator`.
 */
export function buildCanonicalFolderKey(
  folderPath: string,
  targetPlatform: NodeJS.Platform = process.platform
): string {
  const trimmed = folderPath.trim();
  const slashProbe = trimmed.replace(/\\/g, '/');
  const pathImpl =
    isWindowsStylePath(slashProbe) || (targetPlatform === 'win32' && !slashProbe.startsWith('/'))
      ? path.win32
      : path.posix;
  const normalizedSep =
    pathImpl === path.win32 ? trimmed.replace(/\//g, '\\') : trimmed.replace(/\\/g, '/');
  let stripped = pathImpl.resolve(normalizedSep);
  const { root } = pathImpl.parse(stripped);
  while (
    stripped.length > root.length &&
    (stripped.endsWith('/') || stripped.endsWith('\\'))
  ) {
    stripped = stripped.slice(0, -1);
  }
  let key = toPosixPath(stripped).normalize('NFC');
  if (targetPlatform === 'win32' || targetPlatform === 'darwin' || pathImpl === path.win32) {
    key = key.toLowerCase();
  }
  return key;
}

/**
 * Resolve all aliased `gameKey`s and associated `logicalGameId`s sharing the same canonical folder.
 * Always unions the caller's own `gameKey` into both deduplicated, lexicographically sorted arrays.
 */
export function resolveAliasedGameKeysForFolder(
  entries: readonly GameFolderEntry[],
  folderPath: string,
  gameKey: string,
  targetPlatform: NodeJS.Platform = process.platform
): AliasedGameKeysResult {
  const targetKey = buildCanonicalFolderKey(folderPath, targetPlatform);
  const aliasSet = new Set<string>([gameKey]);
  const activeSet = new Set<string>([gameKey]);

  for (const entry of entries) {
    if (typeof entry?.folderPath !== 'string' || entry.folderPath.trim().length === 0) {
      continue;
    }
    if (buildCanonicalFolderKey(entry.folderPath, targetPlatform) === targetKey) {
      if (typeof entry.gameKey === 'string' && entry.gameKey.length > 0) {
        aliasSet.add(entry.gameKey);
        activeSet.add(entry.gameKey);
      }
      if (typeof entry.logicalGameId === 'string' && entry.logicalGameId.length > 0) {
        activeSet.add(entry.logicalGameId);
      }
    }
  }

  return {
    aliasKeys: [...aliasSet].sort(),
    activeCheckKeys: [...activeSet].sort(),
  };
}
