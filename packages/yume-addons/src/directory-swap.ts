import * as path from 'node:path';
import { AddonError, isAddonError } from './errors.js';
import type { IAddonFileSystem } from './fs-adapter.js';
import {
  assertTargetContainment,
  hasNormalizedPathOverlap,
  normalizeCollisionKey,
  type ActiveDirectorySwapRecord,
} from './game-state-store.js';
import { resolveCrossPlatformPath, toPosixPath } from './path-utils.js';
import { NOOP_LOGGER, safeLog, type AddonLogger } from './types.js';

export interface DirectorySwapSelection {
  readonly itemId: string;
  readonly itemCategoryId: string;
  readonly itemRelPath: string;
  readonly targetRelPath: string;
  readonly backupSuffix: string;
}

export type SwapPathProbeState = 'missing' | 'dir' | 'file' | 'symlink';

function getErrCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err
    ? String((err as { code?: unknown }).code)
    : undefined;
}

function sanitizeErrorMessage(err: unknown, rootReal: string): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.split(rootReal).join('<gameDir>').split(rootReal.replace(/\//g, '\\')).join('<gameDir>');
}

async function probeDirectoryPath(
  fs: IAddonFileSystem,
  targetPath: string,
  operation: string,
  gameDirBasename: string
): Promise<SwapPathProbeState> {
  let stat;
  try {
    stat = await fs.lstat(targetPath);
  } catch (err) {
    if (getErrCode(err) === 'ENOENT') {
      return 'missing';
    }
    throw err;
  }

  if (stat.isSymbolicLink()) {
    throw new AddonError(
      'PATH_CONTAINMENT_VIOLATION',
      `Symlink forbidden during directory swap`,
      { operation, gameDirBasename }
    );
  }
  if (stat.isDirectory()) {
    return 'dir';
  }
  return 'file';
}

function assertPairwiseDisjoint(
  a: string,
  b: string,
  c: string,
  targetPlatform: NodeJS.Platform,
  gameDirBasename: string,
  operation: string
): void {
  const ka = normalizeCollisionKey(a, targetPlatform).key;
  const kb = normalizeCollisionKey(b, targetPlatform).key;
  const kc = normalizeCollisionKey(c, targetPlatform).key;
  if (
    hasNormalizedPathOverlap(ka, kb) ||
    hasNormalizedPathOverlap(ka, kc) ||
    hasNormalizedPathOverlap(kb, kc)
  ) {
    throw new AddonError(
      'SWAP_STATE_CORRUPT',
      'Directory swap paths overlap or contain one another',
      { operation, gameDirBasename }
    );
  }
}

export async function applyDirectorySwap(
  fs: IAddonFileSystem,
  gameDirReal: string,
  spec: DirectorySwapSelection,
  onBeforeRename: (record: ActiveDirectorySwapRecord) => Promise<void>,
  logger?: AddonLogger,
  targetPlatform: NodeJS.Platform = process.platform
): Promise<ActiveDirectorySwapRecord> {
  const activeLogger = logger ?? NOOP_LOGGER;
  const normGameDir = toPosixPath(gameDirReal);
  const gameDirBasename = path.posix.basename(normGameDir);
  const origBackupRelPath = `${spec.targetRelPath}${spec.backupSuffix}`;

  const targetPath = resolveCrossPlatformPath(normGameDir, spec.targetRelPath);
  const itemPath = resolveCrossPlatformPath(normGameDir, spec.itemRelPath);
  const origBackupPath = resolveCrossPlatformPath(normGameDir, origBackupRelPath);

  assertPairwiseDisjoint(
    spec.targetRelPath,
    spec.itemRelPath,
    origBackupRelPath,
    targetPlatform,
    gameDirBasename,
    'directorySwap.apply'
  );

  await assertTargetContainment(fs, normGameDir, targetPath, 'directorySwap.apply.target');
  await assertTargetContainment(fs, normGameDir, itemPath, 'directorySwap.apply.item');
  await assertTargetContainment(fs, normGameDir, origBackupPath, 'directorySwap.apply.origBackup');

  const targetState = await probeDirectoryPath(fs, targetPath, 'directorySwap.apply', gameDirBasename);
  if (targetState !== 'dir') {
    throw new AddonError(
      'SWAP_STATE_CORRUPT',
      `Swap target directory is not an existing directory (state: ${targetState})`,
      { operation: 'directorySwap.apply', gameDirBasename, target: targetState }
    );
  }

  const itemState = await probeDirectoryPath(fs, itemPath, 'directorySwap.apply', gameDirBasename);
  if (itemState !== 'dir') {
    throw new AddonError(
      'SWAP_STATE_CORRUPT',
      `Swap item directory is not an existing directory (state: ${itemState})`,
      { operation: 'directorySwap.apply', gameDirBasename, activeItem: itemState }
    );
  }

  const origBackupState = await probeDirectoryPath(fs, origBackupPath, 'directorySwap.apply', gameDirBasename);
  if (origBackupState !== 'missing') {
    throw new AddonError(
      'SWAP_STATE_CORRUPT',
      `Swap backup path already exists (state: ${origBackupState})`,
      { operation: 'directorySwap.apply', gameDirBasename, origBackup: origBackupState }
    );
  }

  const record: ActiveDirectorySwapRecord = {
    targetRelPath: spec.targetRelPath,
    origBackupRelPath,
    activeItemRelPath: spec.itemRelPath,
    activeItemId: spec.itemId,
    itemCategoryId: spec.itemCategoryId,
  };

  await onBeforeRename(record);

  await fs.rename(targetPath, origBackupPath);
  try {
    await fs.rename(itemPath, targetPath);
  } catch (originalErr) {
    try {
      await fs.rename(origBackupPath, targetPath);
    } catch (rollbackErr) {
      const sanitizedRollbackErr = sanitizeErrorMessage(rollbackErr, normGameDir);
      const errorCode = getErrCode(rollbackErr);
      safeLog(activeLogger, 'error', 'Compensating rollback failed after directory swap error', () => ({
        operation: 'directorySwap.applyRollbackFailed',
        gameDirBasename,
        ...(errorCode ? { errorCode } : {}),
        rollbackError: sanitizedRollbackErr,
      }));
      throw new AddonError(
        'SWAP_STATE_CORRUPT',
        'Directory swap failed and compensating rollback also failed',
        {
          operation: 'directorySwap.applyRollbackFailed',
          gameDirBasename,
          rollbackError: sanitizedRollbackErr,
        },
        { cause: originalErr }
      );
    }
    throw originalErr;
  }

  return record;
}

export async function revertOrRecoverDirectorySwap(
  fs: IAddonFileSystem,
  gameDirReal: string,
  swap: ActiveDirectorySwapRecord,
  targetPlatform: NodeJS.Platform = process.platform
): Promise<void> {
  const normGameDir = toPosixPath(gameDirReal);
  const gameDirBasename = path.posix.basename(normGameDir);

  const origBackupPath = resolveCrossPlatformPath(normGameDir, swap.origBackupRelPath);
  const targetPath = resolveCrossPlatformPath(normGameDir, swap.targetRelPath);
  const activeItemPath = resolveCrossPlatformPath(normGameDir, swap.activeItemRelPath);

  assertPairwiseDisjoint(
    swap.origBackupRelPath,
    swap.targetRelPath,
    swap.activeItemRelPath,
    targetPlatform,
    gameDirBasename,
    'directorySwap.revertOrRecover'
  );

  await assertTargetContainment(fs, normGameDir, origBackupPath, 'directorySwap.revertOrRecover.origBackup');
  await assertTargetContainment(fs, normGameDir, targetPath, 'directorySwap.revertOrRecover.target');
  await assertTargetContainment(fs, normGameDir, activeItemPath, 'directorySwap.revertOrRecover.activeItem');

  const origBackup = await probeDirectoryPath(fs, origBackupPath, 'directorySwap.revertOrRecover', gameDirBasename);
  const target = await probeDirectoryPath(fs, targetPath, 'directorySwap.revertOrRecover', gameDirBasename);
  const activeItem = await probeDirectoryPath(fs, activeItemPath, 'directorySwap.revertOrRecover', gameDirBasename);

  if (origBackup === 'file' || target === 'file' || activeItem === 'file') {
    throw new AddonError(
      'SWAP_STATE_CORRUPT',
      'Unexpected non-directory entry detected during directory swap recovery',
      {
        operation: 'directorySwap.revertOrRecover',
        gameDirBasename,
        origBackup,
        target,
        activeItem,
      }
    );
  }

  // Case 1: Completed swap -> move target back to activeItem, then restore origBackup to target.
  if (origBackup === 'dir' && target === 'dir' && activeItem === 'missing') {
    await fs.rename(targetPath, activeItemPath);
    await fs.rename(origBackupPath, targetPath);
    return;
  }

  // Case 2: Crash right between the two renames -> restore origBackup to target only.
  if (origBackup === 'dir' && activeItem === 'dir' && target === 'missing') {
    await fs.rename(origBackupPath, targetPath);
    return;
  }

  // Case 3: Crash before first rename -> no-op (caller clears journal entry).
  if (origBackup === 'missing' && target === 'dir') {
    return;
  }

  // Case 4: Ambiguous or externally tampered state -> fail fast without overwriting/deleting.
  throw new AddonError(
    'SWAP_STATE_CORRUPT',
    'Directory swap is in an unexpected or externally modified state',
    {
      operation: 'directorySwap.revertOrRecover',
      gameDirBasename,
      origBackup,
      target,
      activeItem,
    }
  );
}

export async function isCompletedDirectorySwapIntact(
  fs: IAddonFileSystem,
  gameDirReal: string,
  swap: ActiveDirectorySwapRecord,
  targetPlatform: NodeJS.Platform = process.platform
): Promise<boolean> {
  const normGameDir = toPosixPath(gameDirReal);
  const gameDirBasename = path.posix.basename(normGameDir);

  const origBackupPath = resolveCrossPlatformPath(normGameDir, swap.origBackupRelPath);
  const targetPath = resolveCrossPlatformPath(normGameDir, swap.targetRelPath);
  const activeItemPath = resolveCrossPlatformPath(normGameDir, swap.activeItemRelPath);

  assertPairwiseDisjoint(
    swap.origBackupRelPath,
    swap.targetRelPath,
    swap.activeItemRelPath,
    targetPlatform,
    gameDirBasename,
    'directorySwap.verify'
  );

  await assertTargetContainment(fs, normGameDir, origBackupPath, 'directorySwap.verify.origBackup');
  await assertTargetContainment(fs, normGameDir, targetPath, 'directorySwap.verify.target');
  await assertTargetContainment(fs, normGameDir, activeItemPath, 'directorySwap.verify.activeItem');

  try {
    const origBackup = await probeDirectoryPath(fs, origBackupPath, 'directorySwap.verify', gameDirBasename);
    const target = await probeDirectoryPath(fs, targetPath, 'directorySwap.verify', gameDirBasename);
    const activeItem = await probeDirectoryPath(fs, activeItemPath, 'directorySwap.verify', gameDirBasename);
    return origBackup === 'dir' && target === 'dir' && activeItem === 'missing';
  } catch (err) {
    if (isAddonError(err) && err.code === 'PATH_CONTAINMENT_VIOLATION') {
      throw err;
    }
    throw err;
  }
}
