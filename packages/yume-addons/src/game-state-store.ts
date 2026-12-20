import * as path from 'node:path';
import { AddonError, isAddonError } from './errors.js';
import type { IAddonFileSystem } from './fs-adapter.js';
import {
  dirnameCrossPlatform,
  isStrictlyContained,
  isWindowsStylePath,
  resolveCrossPlatformPath,
  toPosixPath,
} from './path-utils.js';
import { NOOP_LOGGER, safeLog, type AddonLogger } from './types.js';

export const SESSION_FILE_NAME = '.yumeshelf-session.json';
export const BACKUP_FILE_SUFFIX = '.yumeshelf-bak';
export const DEFAULT_SWAP_ORIG_SUFFIX = '.yumeshelf-orig';
export const MAX_SESSION_JOURNAL_BYTES = 1_048_576;
export const DEFAULT_MAX_SCAN_DEPTH = 16;
export const DEFAULT_MAX_SCAN_ENTRIES = 50_000;
const MAX_FALLBACK_SCAN_CONCURRENCY = 16;
const MAX_QUARANTINE_ATTEMPTS = 100;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface ActiveDirectorySwapRecord {
  readonly targetRelPath: string;
  readonly origBackupRelPath: string;
  readonly activeItemRelPath: string;
  readonly activeItemId: string;
  readonly itemCategoryId: string;
}

export interface PersistedAddonDeployment {
  readonly addonId: string;
  readonly stateHash: string;
  readonly status: 'applying' | 'applied' | 'reverting';
  readonly cleanOnExit: boolean;
  readonly deployedFiles: readonly string[];
  readonly backedUpFiles: readonly string[];
  readonly createdDirs: readonly string[];
  readonly activeSwap?: ActiveDirectorySwapRecord;
}

export interface PersistentGameAddonStateV2 {
  readonly schemaVersion: 2;
  readonly sessionActive: boolean;
  readonly addons: Readonly<Record<string, PersistedAddonDeployment>>;
}

export interface LegacySessionJournalV1 {
  readonly schemaVersion: 1;
  readonly status: 'deploying' | 'active';
  readonly deployedFiles: readonly string[];
  readonly backedUpFiles: readonly string[];
  readonly createdDirs: readonly string[];
}

export type ParsedGameStateResult =
  | { readonly kind: 'none' }
  | { readonly kind: 'v1'; readonly journal: LegacySessionJournalV1 }
  | { readonly kind: 'v2'; readonly state: PersistentGameAddonStateV2 }
  | { readonly kind: 'corrupt'; readonly reason: string };

export interface ReadGameStateOptions {
  readonly targetPlatform?: NodeJS.Platform;
}

export interface QuarantineJournalOptions {
  readonly nowFn?: () => number;
  readonly logger?: AddonLogger;
}

export interface FallbackScanOptions {
  readonly logger?: AddonLogger;
  readonly maxScanDepth?: number;
  readonly maxScanEntries?: number;
}

function getErrCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err
    ? String((err as { code?: unknown }).code)
    : undefined;
}

function isStrictPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasForbiddenKeysOrSymbols(obj: Record<string, unknown>): string | null {
  if (Object.getOwnPropertySymbols(obj).length > 0) {
    return 'Symbol keys are forbidden';
  }
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(key)) {
      return `Forbidden key "${key}"`;
    }
  }
  return null;
}

function isStringArray(value: unknown): value is readonly string[] {
  if (!Array.isArray(value)) {
    return false;
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    return false;
  }
  return value.every((item) => typeof item === 'string');
}

export function normalizeCollisionKey(
  relPath: string,
  targetPlatform: NodeJS.Platform = process.platform
): { readonly nfc: string; readonly key: string } {
  const nfc = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').normalize('NFC');
  const key = targetPlatform === 'win32' || targetPlatform === 'darwin' ? nfc.toLowerCase() : nfc;
  return { nfc, key };
}

export function hasNormalizedPathOverlap(keyA: string, keyB: string): boolean {
  if (keyA.length === 0 || keyB.length === 0) {
    return false;
  }
  return keyA === keyB || keyA.startsWith(`${keyB}/`) || keyB.startsWith(`${keyA}/`);
}

/**
 * Full top-down ancestor-segment `fs.lstat` walk helper parameterized by `rootReal`.
 * Rejects any symlink/junction (including in-root ancestor symlinks and dangling symlinks)
 * and asserts `isStrictlyContained(rootReal, currReal)` on every existing segment.
 */
export interface TargetContainmentOptions {
  /**
   * Optional legacy cache directories (e.g. `<userData>/translators`). When a symlink or
   * NTFS junction at or above `targetPath` resolves strictly inside one of these prefixes,
   * only the link itself is removed (never recursing into the target) before retrying deploy.
   * Any link pointing elsewhere still fails closed with `PATH_CONTAINMENT_VIOLATION`.
   */
  readonly legacySymlinkTargetPrefixes?: readonly string[];
  readonly logger?: AddonLogger;
}

function normalizeLinkComparisonPath(rawPath: string): string {
  let normalized = toPosixPath(rawPath).replace(/^\/\/\?\//, '');
  // On Windows paths, normalize drive prefix and compare case-insensitively.
  if (isWindowsStylePath(normalized)) {
    normalized = normalized.toLowerCase();
  }
  if (normalized.length > 1 && normalized.endsWith('/') && !/^[a-zA-Z]:\/$/.test(normalized)) {
    normalized = normalized.replace(/\/+$/, '');
  }
  return normalized.normalize('NFC');
}

function isLegacyTranslatorLinkTarget(
  linkParentDir: string,
  rawLinkTarget: string,
  prefixes: readonly string[]
): boolean {
  if (!rawLinkTarget || rawLinkTarget.trim().length === 0) {
    return false;
  }
  const strippedTarget = rawLinkTarget.replace(/^\\\\\?\\/, '').replace(/^\/\/\?\//, '');
  const resolvedTarget = resolveCrossPlatformPath(linkParentDir, strippedTarget);
  const normTarget = normalizeLinkComparisonPath(resolvedTarget);
  for (const prefix of prefixes) {
    if (typeof prefix !== 'string' || prefix.trim().length === 0) {
      continue;
    }
    const normPrefix = normalizeLinkComparisonPath(prefix);
    if (normTarget === normPrefix || isStrictlyContained(normPrefix, normTarget)) {
      return true;
    }
  }
  return false;
}

async function unlinkSymlinkOrJunction(fs: IAddonFileSystem, linkPath: string): Promise<void> {
  try {
    await fs.unlink(linkPath);
  } catch (err) {
    const code = getErrCode(err);
    if (code === 'EISDIR' || code === 'EPERM' || code === 'EACCES' || code === 'EINVAL') {
      await fs.rmdir(linkPath);
      return;
    }
    throw err;
  }
}

export async function assertTargetContainment(
  fs: IAddonFileSystem,
  rootReal: string,
  targetPath: string,
  operation: string,
  options?: TargetContainmentOptions
): Promise<void> {
  const normRoot = toPosixPath(rootReal);
  const normTarget = resolveCrossPlatformPath(normRoot, targetPath);
  const gameDirBasename = path.posix.basename(normRoot);

  if (!isStrictlyContained(normRoot, normTarget)) {
    throw new AddonError('PATH_CONTAINMENT_VIOLATION', `Target "${targetPath}" escapes root directory`, {
      operation,
      gameDirBasename,
    });
  }

  const rel = isWindowsStylePath(normRoot)
    ? path.win32.relative(normRoot, normTarget)
    : path.posix.relative(normRoot, normTarget);
  const parts = rel.split(/[\\/]/).filter((seg) => seg.length > 0 && seg !== '.');

  let curr = normRoot;
  for (const part of parts) {
    curr = curr.endsWith('/') ? `${curr}${part}` : `${curr}/${part}`;
    try {
      const stat = await fs.lstat(curr);
      if (stat.isSymbolicLink()) {
        const legacyPrefixes = options?.legacySymlinkTargetPrefixes;
        if (legacyPrefixes && legacyPrefixes.length > 0 && typeof fs.readlink === 'function') {
          let rawLinkTarget: string | undefined;
          try {
            rawLinkTarget = await fs.readlink(curr);
          } catch {
            rawLinkTarget = undefined;
          }
          if (
            rawLinkTarget !== undefined &&
            isLegacyTranslatorLinkTarget(dirnameCrossPlatform(curr), rawLinkTarget, legacyPrefixes)
          ) {
            await unlinkSymlinkOrJunction(fs, curr);
            safeLog(options?.logger ?? NOOP_LOGGER, 'info', 'Removed legacy translator symlink/junction', () => ({
              operation,
              gameDirBasename,
              segment: part,
            }));
            break;
          }
        }
        throw new AddonError('PATH_CONTAINMENT_VIOLATION', `Symlink target/ancestor forbidden: "${part}"`, {
          operation,
          gameDirBasename,
        });
      }
      const currReal = toPosixPath(await fs.realpath(curr));
      if (currReal !== normRoot && !isStrictlyContained(normRoot, currReal)) {
        throw new AddonError('PATH_CONTAINMENT_VIOLATION', `Resolved ancestor escapes root directory: "${part}"`, {
          operation,
          gameDirBasename,
        });
      }
    } catch (err) {
      if (isAddonError(err)) throw err;
      if (getErrCode(err) === 'ENOENT') {
        break;
      }
      throw new AddonError(
        'PATH_CONTAINMENT_VIOLATION',
        `Containment check failed for "${part}"`,
        { operation, gameDirBasename },
        { cause: err }
      );
    }
  }
}

function isSafeSwapRelPath(relPath: unknown, gameDirReal: string): relPath is string {
  if (typeof relPath !== 'string' || relPath.length === 0) {
    return false;
  }
  if (relPath.includes('\0') || relPath.includes('\\') || relPath.includes(':')) {
    return false;
  }
  if (relPath.startsWith('/')) {
    return false;
  }
  const segments = relPath.split('/');
  if (segments.some((s) => s.length === 0 || s === '.' || s === '..')) {
    return false;
  }
  const abs = resolveCrossPlatformPath(gameDirReal, relPath);
  return isStrictlyContained(gameDirReal, abs);
}

export async function readGameAddonState(
  fs: IAddonFileSystem,
  gameDirReal: string,
  options?: ReadGameStateOptions
): Promise<ParsedGameStateResult> {
  const targetPlatform = options?.targetPlatform ?? process.platform;
  const normGameDir = toPosixPath(gameDirReal);
  const sessionPath = resolveCrossPlatformPath(normGameDir, SESSION_FILE_NAME);
  const gameDirBasename = path.posix.basename(normGameDir);

  let stat;
  try {
    stat = await fs.lstat(sessionPath);
  } catch (err) {
    if (getErrCode(err) === 'ENOENT') {
      return { kind: 'none' };
    }
    throw err;
  }

  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new AddonError(
      'PATH_CONTAINMENT_VIOLATION',
      `${SESSION_FILE_NAME} must be a regular non-symlink file`,
      { operation: 'lifecycle.readGameState', gameDirBasename }
    );
  }

  if (stat.size > MAX_SESSION_JOURNAL_BYTES) {
    return {
      kind: 'corrupt',
      reason: `Journal exceeds maximum size of ${MAX_SESSION_JOURNAL_BYTES} bytes`,
    };
  }

  let rawText: string;
  try {
    const content = await fs.readFile(sessionPath, 'utf8');
    rawText = typeof content === 'string' ? content : content.toString('utf8');
  } catch (err) {
    if (getErrCode(err) === 'ENOENT') {
      return { kind: 'none' };
    }
    throw err;
  }

  // Strip optional leading UTF-8 BOM before JSON.parse.
  const stripped = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped);
  } catch {
    return { kind: 'corrupt', reason: 'Malformed JSON' };
  }

  if (!isStrictPlainObject(parsed)) {
    return { kind: 'corrupt', reason: 'Root journal value must be a plain object' };
  }
  const rootSafetyErr = hasForbiddenKeysOrSymbols(parsed);
  if (rootSafetyErr) {
    return { kind: 'corrupt', reason: rootSafetyErr };
  }

  if (typeof parsed.schemaVersion !== 'number' || !Number.isInteger(parsed.schemaVersion)) {
    return { kind: 'corrupt', reason: 'Missing or non-integer schemaVersion' };
  }

  if (parsed.schemaVersion > 2) {
    throw new AddonError(
      'MANIFEST_VERSION_UNSUPPORTED',
      `Unsupported session journal schemaVersion: ${parsed.schemaVersion} (expected 1 or 2)`,
      { operation: 'lifecycle.readGameState', schemaVersion: parsed.schemaVersion }
    );
  }

  if (parsed.schemaVersion === 1) {
    if (
      (parsed.status !== 'deploying' && parsed.status !== 'active') ||
      !isStringArray(parsed.deployedFiles) ||
      !isStringArray(parsed.backedUpFiles) ||
      !isStringArray(parsed.createdDirs)
    ) {
      return { kind: 'corrupt', reason: 'Invalid v1 session journal envelope' };
    }
    return {
      kind: 'v1',
      journal: {
        schemaVersion: 1,
        status: parsed.status,
        deployedFiles: [...parsed.deployedFiles],
        backedUpFiles: [...parsed.backedUpFiles],
        createdDirs: [...parsed.createdDirs],
      },
    };
  }

  if (parsed.schemaVersion !== 2) {
    return { kind: 'corrupt', reason: `Unsupported schemaVersion: ${parsed.schemaVersion}` };
  }

  if (typeof parsed.sessionActive !== 'boolean') {
    return { kind: 'corrupt', reason: 'Field sessionActive must be a boolean' };
  }

  if (!isStrictPlainObject(parsed.addons)) {
    return { kind: 'corrupt', reason: 'Field addons must be a plain object' };
  }
  const addonsSafetyErr = hasForbiddenKeysOrSymbols(parsed.addons);
  if (addonsSafetyErr) {
    return { kind: 'corrupt', reason: `addons: ${addonsSafetyErr}` };
  }

  const addons: Record<string, PersistedAddonDeployment> = {};
  for (const addonKey of Object.getOwnPropertyNames(parsed.addons)) {
    const rawEntry = parsed.addons[addonKey];
    if (!isStrictPlainObject(rawEntry)) {
      return { kind: 'corrupt', reason: `addons.${addonKey} must be a plain object` };
    }
    const entrySafetyErr = hasForbiddenKeysOrSymbols(rawEntry);
    if (entrySafetyErr) {
      return { kind: 'corrupt', reason: `addons.${addonKey}: ${entrySafetyErr}` };
    }
    if (rawEntry.addonId !== addonKey || addonKey.trim().length === 0) {
      return { kind: 'corrupt', reason: `addons.${addonKey}.addonId must match key` };
    }
    if (typeof rawEntry.stateHash !== 'string' || rawEntry.stateHash.trim().length === 0) {
      return { kind: 'corrupt', reason: `addons.${addonKey}.stateHash must be a non-empty string` };
    }
    if (
      rawEntry.status !== 'applying' &&
      rawEntry.status !== 'applied' &&
      rawEntry.status !== 'reverting'
    ) {
      return { kind: 'corrupt', reason: `addons.${addonKey}.status is invalid` };
    }
    if (typeof rawEntry.cleanOnExit !== 'boolean') {
      return { kind: 'corrupt', reason: `addons.${addonKey}.cleanOnExit must be a boolean` };
    }
    if (
      !isStringArray(rawEntry.deployedFiles) ||
      !isStringArray(rawEntry.backedUpFiles) ||
      !isStringArray(rawEntry.createdDirs)
    ) {
      return { kind: 'corrupt', reason: `addons.${addonKey} file arrays must contain only strings` };
    }

    let activeSwap: ActiveDirectorySwapRecord | undefined;
    if (rawEntry.activeSwap !== undefined) {
      if (!isStrictPlainObject(rawEntry.activeSwap)) {
        return { kind: 'corrupt', reason: `addons.${addonKey}.activeSwap must be a plain object` };
      }
      const swapSafetyErr = hasForbiddenKeysOrSymbols(rawEntry.activeSwap);
      if (swapSafetyErr) {
        return { kind: 'corrupt', reason: `addons.${addonKey}.activeSwap: ${swapSafetyErr}` };
      }
      const s = rawEntry.activeSwap;
      if (
        !isSafeSwapRelPath(s.targetRelPath, normGameDir) ||
        !isSafeSwapRelPath(s.origBackupRelPath, normGameDir) ||
        !isSafeSwapRelPath(s.activeItemRelPath, normGameDir) ||
        typeof s.activeItemId !== 'string' ||
        s.activeItemId.trim().length === 0 ||
        typeof s.itemCategoryId !== 'string' ||
        s.itemCategoryId.trim().length === 0
      ) {
        return { kind: 'corrupt', reason: `addons.${addonKey}.activeSwap has invalid fields or paths` };
      }
      const kTarget = normalizeCollisionKey(s.targetRelPath, targetPlatform).key;
      const kOrig = normalizeCollisionKey(s.origBackupRelPath, targetPlatform).key;
      const kItem = normalizeCollisionKey(s.activeItemRelPath, targetPlatform).key;
      if (
        hasNormalizedPathOverlap(kTarget, kOrig) ||
        hasNormalizedPathOverlap(kTarget, kItem) ||
        hasNormalizedPathOverlap(kOrig, kItem)
      ) {
        return {
          kind: 'corrupt',
          reason: `addons.${addonKey}.activeSwap paths must be pairwise distinct and non-ancestors`,
        };
      }
      activeSwap = {
        targetRelPath: s.targetRelPath,
        origBackupRelPath: s.origBackupRelPath,
        activeItemRelPath: s.activeItemRelPath,
        activeItemId: s.activeItemId,
        itemCategoryId: s.itemCategoryId,
      };
    }

    addons[addonKey] = {
      addonId: addonKey,
      stateHash: rawEntry.stateHash,
      status: rawEntry.status,
      cleanOnExit: rawEntry.cleanOnExit,
      deployedFiles: [...rawEntry.deployedFiles],
      backedUpFiles: [...rawEntry.backedUpFiles],
      createdDirs: [...rawEntry.createdDirs],
      ...(activeSwap !== undefined ? { activeSwap } : {}),
    };
  }

  return {
    kind: 'v2',
    state: {
      schemaVersion: 2,
      sessionActive: parsed.sessionActive,
      addons,
    },
  };
}

export async function safeUnlinkSessionFile(
  fs: IAddonFileSystem,
  gameDirReal: string,
  sessionPath: string
): Promise<void> {
  await assertTargetContainment(fs, gameDirReal, sessionPath, 'lifecycle.unlinkSession');
  try {
    await fs.unlink(sessionPath);
  } catch (err) {
    if (getErrCode(err) !== 'ENOENT') {
      throw err;
    }
  }
}

export async function writeGameAddonStateV2(
  fs: IAddonFileSystem,
  gameDirReal: string,
  state: PersistentGameAddonStateV2
): Promise<void> {
  const normGameDir = toPosixPath(gameDirReal);
  const sessionPath = resolveCrossPlatformPath(normGameDir, SESSION_FILE_NAME);
  if (Object.keys(state.addons).length === 0) {
    await safeUnlinkSessionFile(fs, normGameDir, sessionPath);
    return;
  }
  await assertTargetContainment(fs, normGameDir, sessionPath, 'lifecycle.writeGameState');
  await fs.writeFileAtomic(sessionPath, JSON.stringify(state, null, 2));
}

export async function quarantineCorruptSessionJournal(
  fs: IAddonFileSystem,
  gameDirReal: string,
  reason: string,
  options?: QuarantineJournalOptions
): Promise<string | null> {
  const logger = options?.logger ?? NOOP_LOGGER;
  const nowFn = options?.nowFn ?? Date.now;
  const normGameDir = toPosixPath(gameDirReal);
  const gameDirBasename = path.posix.basename(normGameDir);
  const sessionPath = resolveCrossPlatformPath(normGameDir, SESSION_FILE_NAME);

  await assertTargetContainment(fs, normGameDir, sessionPath, 'lifecycle.quarantineJournal');

  const ts = nowFn();
  let chosenPath: string | null = null;
  let chosenName: string | null = null;

  for (let attempt = 0; attempt < MAX_QUARANTINE_ATTEMPTS; attempt++) {
    const suffix = attempt === 0 ? `${ts}` : `${ts}.${attempt}`;
    const candidateName = `${SESSION_FILE_NAME}.corrupt.${suffix}`;
    const candidatePath = resolveCrossPlatformPath(normGameDir, candidateName);
    try {
      await fs.lstat(candidatePath);
      // Occupied (including dangling symlink) — try next candidate.
    } catch (err) {
      if (getErrCode(err) === 'ENOENT') {
        chosenPath = candidatePath;
        chosenName = candidateName;
        break;
      }
      throw err;
    }
  }

  if (!chosenPath || !chosenName) {
    throw new AddonError(
      'MANIFEST_INVALID',
      `Failed to allocate quarantine filename after ${MAX_QUARANTINE_ATTEMPTS} attempts`,
      { operation: 'lifecycle.quarantineJournal', gameDirBasename }
    );
  }

  await assertTargetContainment(fs, normGameDir, chosenPath, 'lifecycle.quarantineJournal');

  try {
    await fs.rename(sessionPath, chosenPath);
  } catch (err) {
    if (getErrCode(err) === 'ENOENT') {
      return null;
    }
    safeLog(logger, 'warn', 'Failed quarantining corrupt session journal', () => ({
      operation: 'lifecycle.quarantineJournal',
      gameDirBasename,
      reason,
      quarantineFileName: chosenName,
      error: err instanceof Error ? err.message : String(err),
    }));
    throw new AddonError(
      'SWAP_STATE_CORRUPT',
      'Failed quarantining corrupt session journal',
      { operation: 'lifecycle.quarantineJournal', gameDirBasename, quarantineFileName: chosenName },
      { cause: err }
    );
  }

  safeLog(logger, 'warn', 'Quarantined corrupt session journal', () => ({
    operation: 'lifecycle.quarantineJournal',
    gameDirBasename,
    reason,
    quarantineFileName: chosenName,
  }));

  return chosenName;
}

export async function runFallbackBackupScan(
  fs: IAddonFileSystem,
  gameDirReal: string,
  options?: FallbackScanOptions
): Promise<void> {
  const logger = options?.logger ?? NOOP_LOGGER;
  const maxScanDepth = options?.maxScanDepth ?? DEFAULT_MAX_SCAN_DEPTH;
  const maxScanEntries = options?.maxScanEntries ?? DEFAULT_MAX_SCAN_ENTRIES;
  const normGameDir = toPosixPath(gameDirReal);
  const gameDirBasename = path.posix.basename(normGameDir);

  const queue: Array<{ readonly dir: string; readonly depth: number }> = [
    { dir: normGameDir, depth: 0 },
  ];
  const visited = new Set<string>([normGameDir]);
  let entriesScanned = 0;
  let truncated = false;

  while (queue.length > 0 && !truncated) {
    const batch = queue.splice(0, MAX_FALLBACK_SCAN_CONCURRENCY);
    const results = await Promise.all(
      batch.map(async ({ dir, depth }) => {
        if (depth >= maxScanDepth) {
          truncated = true;
          return { subdirs: [] as Array<{ dir: string; depth: number }>, backups: [] as string[] };
        }
        let names: string[];
        try {
          names = await fs.readdir(dir);
        } catch {
          return { subdirs: [] as Array<{ dir: string; depth: number }>, backups: [] as string[] };
        }
        const subdirs: Array<{ dir: string; depth: number }> = [];
        const backups: string[] = [];

        for (const name of names) {
          if (entriesScanned >= maxScanEntries) {
            truncated = true;
            break;
          }
          entriesScanned++;
          const full = `${dir}/${name}`;
          try {
            const st = await fs.lstat(full);
            if (st.isSymbolicLink()) {
              continue;
            }
            if (st.isDirectory()) {
              if (name.endsWith(DEFAULT_SWAP_ORIG_SUFFIX)) {
                safeLog(logger, 'warn', 'Detected orphaned directory backup during fallback scan', () => ({
                  operation: 'lifecycle.fallbackOrigDirDetected',
                  gameDirBasename,
                  dirBasename: name,
                }));
              }
              if (depth + 1 >= maxScanDepth) {
                truncated = true;
                continue;
              }
              if (!visited.has(full) && isStrictlyContained(normGameDir, full)) {
                visited.add(full);
                subdirs.push({ dir: full, depth: depth + 1 });
              }
            } else if (st.isFile() && name.endsWith(BACKUP_FILE_SUFFIX)) {
              backups.push(full);
            }
          } catch {
            // Ignore disappearing entries during scan
          }
        }
        return { subdirs, backups };
      })
    );

    for (const r of results) {
      if (!truncated) {
        queue.push(...r.subdirs);
      }
      for (const bakPath of r.backups) {
        const origPath = bakPath.slice(0, -BACKUP_FILE_SUFFIX.length);
        if (!isStrictlyContained(normGameDir, origPath)) continue;
        try {
          await fs.rename(bakPath, origPath);
        } catch (err) {
          if (getErrCode(err) !== 'ENOENT') {
            safeLog(logger, 'warn', 'Failed restoring backup during fallback scan', () => ({
              operation: 'lifecycle.fallbackRestore',
              gameDirBasename,
              error: err instanceof Error ? err.message : String(err),
            }));
          }
        }
      }
    }
  }

  if (truncated) {
    safeLog(logger, 'warn', 'Fallback backup scan hit configured bounds and was truncated', () => ({
      operation: 'lifecycle.fallbackScanTruncated',
      gameDirBasename,
      maxScanDepth,
      maxScanEntries,
      entriesScanned,
    }));
  }
}
