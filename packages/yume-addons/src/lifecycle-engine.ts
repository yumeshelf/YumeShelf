import { createHash } from 'node:crypto';
import * as path from 'node:path';
import { isCompanionVariantEligible } from './capabilities.js';
import {
  applyDirectorySwap,
  isCompletedDirectorySwapIntact,
  revertOrRecoverDirectorySwap,
  type DirectorySwapSelection,
} from './directory-swap.js';
import { AddonError, ShimFileCollisionError, isAddonError } from './errors.js';
import { NodeAddonFileSystem, type IAddonFileSystem } from './fs-adapter.js';
import {
  BACKUP_FILE_SUFFIX,
  DEFAULT_MAX_SCAN_DEPTH,
  DEFAULT_MAX_SCAN_ENTRIES,
  SESSION_FILE_NAME,
  assertTargetContainment,
  hasNormalizedPathOverlap,
  normalizeCollisionKey,
  quarantineCorruptSessionJournal,
  readGameAddonState,
  runFallbackBackupScan,
  safeUnlinkSessionFile,
  writeGameAddonStateV2,
  type ActiveDirectorySwapRecord,
  type LegacySessionJournalV1,
  type ParsedGameStateResult,
  type PersistedAddonDeployment,
  type PersistentGameAddonStateV2,
} from './game-state-store.js';
import {
  dirnameCrossPlatform,
  isStrictlyContained,
  resolveCrossPlatformPath,
  toPosixPath,
} from './path-utils.js';
import {
  NOOP_LOGGER,
  safeLog,
  type AddonLogger,
  type AddonManifest,
  type ExternalExecutableSpec,
} from './types.js';

export { BACKUP_FILE_SUFFIX, SESSION_FILE_NAME, isStrictlyContained };

export const MAX_SHIM_TEMPLATE_BYTES = 1_048_576;
const FORBIDDEN_TEMPLATE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface AddonLifecycleEngineOptions {
  readonly logger?: AddonLogger;
  readonly targetPlatform?: NodeJS.Platform;
  readonly nowFn?: () => number;
  readonly maxScanDepth?: number;
  readonly maxScanEntries?: number;
  readonly legacySymlinkTargetPrefixes?: readonly string[];
}

export interface AddonDesiredInput {
  readonly manifest: AddonManifest;
  readonly installDir: string;
  readonly variantIndex?: number;
  readonly settings?: Readonly<Record<string, string | number | boolean>>;
  readonly cleanOnExit?: boolean;
  readonly swapSelection?: DirectorySwapSelection;
}

/** @deprecated Use `AddonDesiredInput`. */
export type EnabledAddonInput = AddonDesiredInput;

export interface CompanionLaunchSpec {
  readonly addonId: string;
  readonly addonDir: string;
  readonly entryPoint?: string;
  readonly args: readonly string[];
  readonly externalExecutableSpec?: ExternalExecutableSpec;
}

export interface PreparedLaunchPlan {
  readonly launchArgs: readonly string[];
  readonly launchEnv: Readonly<Record<string, string>>;
  readonly deployedFiles: readonly string[];
  readonly backedUpFiles: readonly string[];
  readonly createdDirs: readonly string[];
  readonly companions: readonly CompanionLaunchSpec[];
  readonly modifiedAddonIds: readonly string[];
}

export interface ReconcileOnExitOptions {
  readonly shouldCleanAddon?: (addonId: string, entry: PersistedAddonDeployment) => boolean;
}

type PlannedDeployOp =
  | {
      readonly kind: 'copy';
      readonly addonId: string;
      readonly srcPath: string;
      readonly targetPath: string;
      readonly relPath: string;
      readonly sourceSize: number;
      readonly sourceMtimeMs?: number;
    }
  | {
      readonly kind: 'write';
      readonly addonId: string;
      readonly content: string;
      readonly targetPath: string;
      readonly relPath: string;
    };

interface PlannedAddonDeployment {
  readonly addonId: string;
  readonly cleanOnExit: boolean;
  readonly stateHash: string;
  readonly ops: readonly PlannedDeployOp[];
  readonly swapSelection?: DirectorySwapSelection;
}

function getErrCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err
    ? String((err as { code?: unknown }).code)
    : undefined;
}

function sanitizeRollbackError(err: unknown, gameDirReal: string): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .split(gameDirReal)
    .join('<gameDir>')
    .split(gameDirReal.replace(/\//g, '\\'))
    .join('<gameDir>');
}

function renderShimTemplate(
  templateText: string,
  entry: AddonDesiredInput
): string {
  const { manifest, settings } = entry;
  return templateText.replace(/\{\{settings\.([^}]+)\}\}/g, (_match, rawKey: string) => {
    if (
      FORBIDDEN_TEMPLATE_KEYS.has(rawKey) ||
      rawKey.startsWith('credential.') ||
      rawKey.startsWith('secret.') ||
      Object.prototype.hasOwnProperty.call(Object.prototype, rawKey)
    ) {
      throw new AddonError('ADDON_CONFIG_INVALID', `Forbidden template setting key "${rawKey}"`);
    }

    let resolved: unknown;
    if (settings !== undefined && Object.hasOwn(settings, rawKey) && settings[rawKey] !== undefined) {
      resolved = settings[rawKey];
    } else {
      const schemaField = manifest.configSchema?.find((f) => f.key === rawKey);
      if (schemaField && schemaField.default !== undefined) {
        resolved = schemaField.default;
      }
    }

    if (resolved === undefined) {
      throw new AddonError('ADDON_CONFIG_INVALID', `Missing or unresolved template setting "${rawKey}"`);
    }
    if (typeof resolved !== 'string' && typeof resolved !== 'number' && typeof resolved !== 'boolean') {
      throw new AddonError('ADDON_CONFIG_INVALID', `Invalid type for template setting "${rawKey}"`);
    }

    const strVal = String(resolved);
    if (strVal.includes('\r') || strVal.includes('\n') || strVal.includes('\0')) {
      throw new AddonError(
        'ADDON_CONFIG_INVALID',
        `Template setting "${rawKey}" contains forbidden control characters`
      );
    }
    return strVal;
  });
}

async function validateShimSourceFile(
  fs: IAddonFileSystem,
  addonDirReal: string,
  srcPath: string,
  relLabel: string,
  gameDirBasename: string
): Promise<{ readonly size: number; readonly isFile: boolean; readonly mtimeMs?: number }> {
  try {
    const srcLstat = await fs.lstat(srcPath);
    if (srcLstat.isSymbolicLink()) {
      throw new AddonError('PATH_CONTAINMENT_VIOLATION', `Shim source "${relLabel}" is a symlink`, {
        operation: 'lifecycle.validateSource',
        gameDirBasename,
      });
    }
    const srcReal = toPosixPath(await fs.realpath(srcPath));
    if (!isStrictlyContained(addonDirReal, srcReal)) {
      throw new AddonError('PATH_CONTAINMENT_VIOLATION', `Shim source "${relLabel}" escapes addonDir`, {
        operation: 'lifecycle.validateSource',
        gameDirBasename,
      });
    }
    return { size: srcLstat.size, isFile: srcLstat.isFile(), mtimeMs: srcLstat.mtimeMs };
  } catch (err) {
    if (isAddonError(err)) throw err;
    throw new AddonError(
      'PATH_CONTAINMENT_VIOLATION',
      `Failed validating shim source "${relLabel}"`,
      { operation: 'lifecycle.validateSource', gameDirBasename },
      { cause: err }
    );
  }
}

function computeAddonStateHash(
  entry: AddonDesiredInput,
  ops: readonly PlannedDeployOp[]
): string {
  const hash = createHash('sha256');
  const copies = ops
    .filter((o): o is Extract<PlannedDeployOp, { kind: 'copy' }> => o.kind === 'copy')
    .map((o) => ({
      relPath: o.relPath,
      size: o.sourceSize,
      mtimeMs: o.sourceMtimeMs ?? null,
    }))
    .sort((a, b) => a.relPath.localeCompare(b.relPath));

  const writes = ops
    .filter((o): o is Extract<PlannedDeployOp, { kind: 'write' }> => o.kind === 'write')
    .map((o) => ({
      relPath: o.relPath,
      digest: createHash('sha256').update(o.content, 'utf8').digest('hex'),
    }))
    .sort((a, b) => a.relPath.localeCompare(b.relPath));

  const payload = {
    addonId: entry.manifest.id,
    version: entry.manifest.version,
    variantIndex: entry.variantIndex ?? 0,
    copies,
    writes,
    swapSelection: entry.swapSelection
      ? {
          itemId: entry.swapSelection.itemId,
          itemCategoryId: entry.swapSelection.itemCategoryId,
          itemRelPath: entry.swapSelection.itemRelPath,
          targetRelPath: entry.swapSelection.targetRelPath,
          backupSuffix: entry.swapSelection.backupSuffix,
        }
      : null,
  };
  hash.update(JSON.stringify(payload), 'utf8');
  return hash.digest('hex');
}

function toRelPath(gameDirReal: string, absOrRel: string): string {
  const normRoot = toPosixPath(gameDirReal);
  const normTarget = resolveCrossPlatformPath(normRoot, absOrRel);
  const prefix = normRoot.endsWith('/') ? normRoot : `${normRoot}/`;
  return normTarget.startsWith(prefix) ? normTarget.slice(prefix.length) : normTarget;
}

export class AddonLifecycleEngine {
  private readonly fs: IAddonFileSystem;
  private readonly logger: AddonLogger;
  private readonly targetPlatform: NodeJS.Platform;
  private readonly nowFn: () => number;
  private readonly maxScanDepth: number;
  private readonly maxScanEntries: number;
  private readonly legacySymlinkTargetPrefixes: readonly string[];

  constructor(fs?: IAddonFileSystem, options?: AddonLifecycleEngineOptions) {
    this.fs = fs ?? new NodeAddonFileSystem();
    this.logger = options?.logger ?? NOOP_LOGGER;
    this.targetPlatform = options?.targetPlatform ?? process.platform;
    this.nowFn = options?.nowFn ?? Date.now;
    this.maxScanDepth = options?.maxScanDepth ?? DEFAULT_MAX_SCAN_DEPTH;
    this.maxScanEntries = options?.maxScanEntries ?? DEFAULT_MAX_SCAN_ENTRIES;
    this.legacySymlinkTargetPrefixes = options?.legacySymlinkTargetPrefixes ?? [];
  }

  private collectEntryCollisionPaths(
    gameDirReal: string,
    deployedFiles: readonly string[],
    backedUpFiles: readonly string[],
    activeSwap?: ActiveDirectorySwapRecord | DirectorySwapSelection
  ): Array<{ readonly raw: string; readonly key: string }> {
    const rawPaths: string[] = [];
    for (const file of deployedFiles) {
      rawPaths.push(toRelPath(gameDirReal, file));
    }
    for (const file of backedUpFiles) {
      rawPaths.push(`${toRelPath(gameDirReal, file)}${BACKUP_FILE_SUFFIX}`);
    }
    if (activeSwap) {
      rawPaths.push(activeSwap.targetRelPath);
      if ('origBackupRelPath' in activeSwap) {
        rawPaths.push(activeSwap.origBackupRelPath);
        rawPaths.push(activeSwap.activeItemRelPath);
      } else {
        rawPaths.push(`${activeSwap.targetRelPath}${activeSwap.backupSuffix}`);
        rawPaths.push(activeSwap.itemRelPath);
      }
    }
    return rawPaths.map((raw) => ({
      raw,
      key: normalizeCollisionKey(raw, this.targetPlatform).key,
    }));
  }

  private assertNoCrossAddonCollisions(
    entries: readonly {
      readonly addonId: string;
      readonly paths: readonly { readonly raw: string; readonly key: string }[];
    }[]
  ): void {
    for (let i = 0; i < entries.length; i++) {
      for (let j = i + 1; j < entries.length; j++) {
        const a = entries[i];
        const b = entries[j];
        if (a.addonId === b.addonId) continue;
        for (const pa of a.paths) {
          for (const pb of b.paths) {
            if (hasNormalizedPathOverlap(pa.key, pb.key)) {
              throw new ShimFileCollisionError([a.addonId, b.addonId], pa.raw);
            }
          }
        }
      }
    }
  }

  async readGameAddonState(gameDir: string): Promise<ParsedGameStateResult> {
    const normGameDir = toPosixPath(gameDir);
    const gameDirReal = toPosixPath(await this.fs.realpath(normGameDir));
    return readGameAddonState(this.fs, gameDirReal, { targetPlatform: this.targetPlatform });
  }

  private async handleCorruptJournal(gameDirReal: string, reason: string): Promise<void> {
    const gameDirBasename = path.posix.basename(gameDirReal);
    safeLog(this.logger, 'warn', 'Corrupted .yumeshelf-session.json; running fallback scan before quarantine', () => ({
      operation: 'lifecycle.fallbackScan',
      gameDirBasename,
      reason,
    }));
    await runFallbackBackupScan(this.fs, gameDirReal, {
      logger: this.logger,
      maxScanDepth: this.maxScanDepth,
      maxScanEntries: this.maxScanEntries,
    });
    await quarantineCorruptSessionJournal(this.fs, gameDirReal, reason, {
      nowFn: this.nowFn,
      logger: this.logger,
    });
  }

  private async revertLegacyV1Journal(gameDirReal: string, journal: LegacySessionJournalV1): Promise<void> {
    const sessionPath = resolveCrossPlatformPath(gameDirReal, SESSION_FILE_NAME);
    await this.revertFilesAndDirs(gameDirReal, journal.deployedFiles, journal.backedUpFiles, journal.createdDirs);
    await safeUnlinkSessionFile(this.fs, gameDirReal, sessionPath);
  }

  private async revertFilesAndDirs(
    gameDirReal: string,
    deployedFiles: readonly string[],
    backedUpFiles: readonly string[],
    createdDirs: readonly string[]
  ): Promise<void> {
    // Validate containment of ALL deserialized paths BEFORE any mutation.
    for (const p of [...deployedFiles, ...backedUpFiles, ...createdDirs]) {
      await assertTargetContainment(this.fs, gameDirReal, p, 'lifecycle.cleanupContainment');
    }

    const backedUpSet = new Set(backedUpFiles.map((p) => resolveCrossPlatformPath(gameDirReal, p)));

    for (const p of backedUpFiles) {
      const target = resolveCrossPlatformPath(gameDirReal, p);
      const bakPath = `${target}${BACKUP_FILE_SUFFIX}`;
      await assertTargetContainment(this.fs, gameDirReal, bakPath, 'lifecycle.restoreBackup');
      try {
        await this.fs.lstat(bakPath);
        await this.fs.rename(bakPath, target);
      } catch (err) {
        if (getErrCode(err) !== 'ENOENT') throw err;
      }
    }

    for (const p of deployedFiles) {
      const target = resolveCrossPlatformPath(gameDirReal, p);
      if (backedUpSet.has(target)) continue;
      try {
        await this.fs.unlink(target);
      } catch (err) {
        if (getErrCode(err) !== 'ENOENT') throw err;
      }
    }

    const sortedDirs = [...createdDirs]
      .map((d) => resolveCrossPlatformPath(gameDirReal, d))
      .sort((a, b) => b.split('/').length - a.split('/').length);
    for (const dir of sortedDirs) {
      try {
        await this.fs.rmdir(dir);
      } catch (err) {
        const code = getErrCode(err);
        if (code !== 'ENOENT' && code !== 'ENOTEMPTY') throw err;
      }
    }
  }

  private async revertEntryDeployment(
    gameDirReal: string,
    entry: PersistedAddonDeployment
  ): Promise<void> {
    // Pre-mutation containment check for all file/dir lists before any swap/unlink/rmdir.
    for (const p of [...entry.deployedFiles, ...entry.backedUpFiles, ...entry.createdDirs]) {
      await assertTargetContainment(this.fs, gameDirReal, p, 'lifecycle.revertContainment');
    }
    if (entry.activeSwap) {
      await revertOrRecoverDirectorySwap(this.fs, gameDirReal, entry.activeSwap, this.targetPlatform);
    }
    await this.revertFilesAndDirs(gameDirReal, entry.deployedFiles, entry.backedUpFiles, entry.createdDirs);
  }

  private async isEntryPhysicallyIntact(
    gameDirReal: string,
    entry: PersistedAddonDeployment
  ): Promise<boolean> {
    if (entry.activeSwap) {
      const intact = await isCompletedDirectorySwapIntact(
        this.fs,
        gameDirReal,
        entry.activeSwap,
        this.targetPlatform
      );
      if (!intact) {
        return false;
      }
    }
    for (const file of entry.deployedFiles) {
      const target = resolveCrossPlatformPath(gameDirReal, file);
      await assertTargetContainment(this.fs, gameDirReal, target, 'lifecycle.verifyDeployed');
      try {
        const stat = await this.fs.lstat(target);
        if (stat.isSymbolicLink()) {
          throw new AddonError(
            'PATH_CONTAINMENT_VIOLATION',
            'Symlink detected at deployed file path',
            { operation: 'lifecycle.verifyDeployed', gameDirBasename: path.posix.basename(gameDirReal) }
          );
        }
        if (!stat.isFile()) {
          return false;
        }
      } catch (err) {
        if (isAddonError(err)) throw err;
        if (getErrCode(err) === 'ENOENT') {
          return false;
        }
        throw err;
      }
    }
    return true;
  }

  async prepareLaunch(
    gameDir: string,
    enabledAddons: readonly AddonDesiredInput[]
  ): Promise<PreparedLaunchPlan> {
    const normGameDir = toPosixPath(gameDir);
    const gameDirReal = toPosixPath(await this.fs.realpath(normGameDir));
    const gameDirBasename = path.posix.basename(gameDirReal);

    // Phase 1: State-aware recovery
    const parsedState = await readGameAddonState(this.fs, gameDirReal, {
      targetPlatform: this.targetPlatform,
    });
    const currentAddons: Record<string, PersistedAddonDeployment> = {};

    if (parsedState.kind === 'v1') {
      safeLog(this.logger, 'warn', 'Detected legacy v1 session journal before launch; running teardown', () => ({
        operation: 'lifecycle.staleRecovery',
        gameDirBasename,
      }));
      await this.revertLegacyV1Journal(gameDirReal, parsedState.journal);
    } else if (parsedState.kind === 'corrupt') {
      await this.handleCorruptJournal(gameDirReal, parsedState.reason);
    } else if (parsedState.kind === 'v2') {
      for (const [addonId, entry] of Object.entries(parsedState.state.addons)) {
        if (entry.status === 'applying' || entry.status === 'reverting') {
          safeLog(this.logger, 'warn', 'Recovering interrupted add-on deployment before launch', () => ({
            operation: 'lifecycle.recoverInterrupted',
            gameDirBasename,
            addonId,
            status: entry.status,
          }));
          await this.revertEntryDeployment(gameDirReal, entry);
        } else {
          currentAddons[addonId] = entry;
        }
      }
      if (Object.keys(currentAddons).length !== Object.keys(parsedState.state.addons).length) {
        await writeGameAddonStateV2(this.fs, gameDirReal, {
          schemaVersion: 2,
          sessionActive: parsedState.state.sessionActive,
          addons: currentAddons,
        });
      }
    }

    // Phase 2: Zero-Mutation Pre-Flight Validation (capability-based, zero manifest.strategy branches)
    const launchArgs: string[] = [];
    const launchEnv: Record<string, string> = {};
    const companions: CompanionLaunchSpec[] = [];
    const plannedAddons: PlannedAddonDeployment[] = [];
    const desiredIds = new Set<string>();
    const seenShimTargets = new Map<string, string>();

    for (const entry of enabledAddons) {
      const { manifest, installDir } = entry;
      desiredIds.add(manifest.id);

      const hasLaunchPayload =
        Boolean(manifest.launchArgs?.length) ||
        (manifest.launchEnv !== undefined && Object.keys(manifest.launchEnv).length > 0);
      if (hasLaunchPayload) {
        if (manifest.launchArgs?.length) {
          launchArgs.push(...manifest.launchArgs);
        }
        if (manifest.launchEnv !== undefined && Object.keys(manifest.launchEnv).length > 0) {
          Object.assign(launchEnv, manifest.launchEnv);
        }
      }

      const variant = manifest.variants?.[entry.variantIndex ?? 0];

      if (isCompanionVariantEligible(manifest, variant)) {
        companions.push({
          addonId: manifest.id,
          addonDir: toPosixPath(installDir),
          ...(variant?.entryPoint ? { entryPoint: variant.entryPoint } : {}),
          args: variant?.companionArgs ?? [],
          ...(manifest.externalExecutable !== undefined
            ? { externalExecutableSpec: manifest.externalExecutable }
            : {}),
        });
      }

      const ops: PlannedDeployOp[] = [];
      const hasShims = Boolean(variant?.shimFiles?.length || variant?.shimTemplates?.length);
      if (hasShims && variant) {
        const addonDirReal = toPosixPath(await this.fs.realpath(installDir));
        let sourceBaseDir = installDir;

        if (variant.shimRoot) {
          sourceBaseDir = resolveCrossPlatformPath(installDir, variant.shimRoot);
          try {
            const rootLstat = await this.fs.lstat(sourceBaseDir);
            if (rootLstat.isSymbolicLink()) {
              throw new AddonError('PATH_CONTAINMENT_VIOLATION', `shimRoot "${variant.shimRoot}" is a symlink`, {
                operation: 'lifecycle.validateShimRoot',
                gameDirBasename,
              });
            }
            const rootReal = toPosixPath(await this.fs.realpath(sourceBaseDir));
            if (!isStrictlyContained(addonDirReal, rootReal)) {
              throw new AddonError('PATH_CONTAINMENT_VIOLATION', `shimRoot "${variant.shimRoot}" escapes addonDir`, {
                operation: 'lifecycle.validateShimRoot',
                gameDirBasename,
              });
            }
          } catch (err) {
            if (isAddonError(err)) throw err;
            throw new AddonError(
              'PATH_CONTAINMENT_VIOLATION',
              `Failed validating shimRoot "${variant.shimRoot}"`,
              { operation: 'lifecycle.validateShimRoot', gameDirBasename },
              { cause: err }
            );
          }
        }

        if (variant.shimFiles) {
          for (const relShim of variant.shimFiles) {
            const { nfc, key } = normalizeCollisionKey(relShim, this.targetPlatform);
            const existingOwner = seenShimTargets.get(key);
            if (existingOwner && existingOwner !== manifest.id) {
              throw new ShimFileCollisionError([existingOwner, manifest.id], nfc);
            }
            seenShimTargets.set(key, manifest.id);
            const srcPath = resolveCrossPlatformPath(sourceBaseDir, nfc);
            const srcInfo = await validateShimSourceFile(
              this.fs,
              addonDirReal,
              srcPath,
              relShim,
              gameDirBasename
            );
            const targetPath = resolveCrossPlatformPath(gameDirReal, nfc);
            await assertTargetContainment(this.fs, gameDirReal, targetPath, 'lifecycle.validateTarget', {
              legacySymlinkTargetPrefixes: this.legacySymlinkTargetPrefixes,
              logger: this.logger,
            });
            ops.push({
              kind: 'copy',
              addonId: manifest.id,
              srcPath,
              targetPath,
              relPath: nfc,
              sourceSize: srcInfo.size,
              sourceMtimeMs: srcInfo.mtimeMs,
            });
          }
        }

        if (variant.shimTemplates) {
          for (const tpl of variant.shimTemplates) {
            const sourceNfc = tpl.source.replace(/\\/g, '/').normalize('NFC');
            const srcPath = resolveCrossPlatformPath(sourceBaseDir, sourceNfc);
            const srcInfo = await validateShimSourceFile(
              this.fs,
              addonDirReal,
              srcPath,
              tpl.source,
              gameDirBasename
            );
            if (!srcInfo.isFile) {
              throw new AddonError('PATH_CONTAINMENT_VIOLATION', `Shim template "${tpl.source}" is not a file`, {
                operation: 'lifecycle.validateTemplate',
                gameDirBasename,
              });
            }
            if (srcInfo.size > MAX_SHIM_TEMPLATE_BYTES) {
              throw new AddonError(
                'ARCHIVE_LIMIT_EXCEEDED',
                `Shim template "${tpl.source}" exceeds MAX_SHIM_TEMPLATE_BYTES (${MAX_SHIM_TEMPLATE_BYTES})`,
                { operation: 'lifecycle.validateTemplate', size: srcInfo.size, limit: MAX_SHIM_TEMPLATE_BYTES }
              );
            }
            const rawTemplate = await this.fs.readFile(srcPath, 'utf8');
            const templateText = typeof rawTemplate === 'string' ? rawTemplate : rawTemplate.toString('utf8');
            const rendered = renderShimTemplate(templateText, entry);
            const { nfc: targetNfc, key: targetKey } = normalizeCollisionKey(tpl.target, this.targetPlatform);
            const existingOwner = seenShimTargets.get(targetKey);
            if (existingOwner && existingOwner !== manifest.id) {
              throw new ShimFileCollisionError([existingOwner, manifest.id], targetNfc);
            }
            seenShimTargets.set(targetKey, manifest.id);
            const targetPath = resolveCrossPlatformPath(gameDirReal, targetNfc);
            await assertTargetContainment(this.fs, gameDirReal, targetPath, 'lifecycle.validateTarget', {
              legacySymlinkTargetPrefixes: this.legacySymlinkTargetPrefixes,
              logger: this.logger,
            });
            ops.push({
              kind: 'write',
              addonId: manifest.id,
              content: rendered,
              targetPath,
              relPath: targetNfc,
            });
          }
        }
      }

      if (ops.length > 0 || entry.swapSelection !== undefined) {
        const stateHash = computeAddonStateHash(entry, ops);
        plannedAddons.push({
          addonId: manifest.id,
          cleanOnExit: entry.cleanOnExit ?? false,
          stateHash,
          ops,
          ...(entry.swapSelection !== undefined ? { swapSelection: entry.swapSelection } : {}),
        });
      }
    }

    // Partition into: toRevert (disabled / hash-changed / drifted), toRetain (0ms no-op), toApply
    const toRevertIds: string[] = [];
    const toRetain: PlannedAddonDeployment[] = [];
    const toApply: PlannedAddonDeployment[] = [];

    for (const addonId of Object.keys(currentAddons)) {
      if (!desiredIds.has(addonId) || !plannedAddons.some((p) => p.addonId === addonId)) {
        toRevertIds.push(addonId);
      }
    }

    for (const plan of plannedAddons) {
      const existing = currentAddons[plan.addonId];
      if (!existing) {
        toApply.push(plan);
        continue;
      }
      if (existing.stateHash !== plan.stateHash) {
        toRevertIds.push(plan.addonId);
        toApply.push(plan);
        continue;
      }
      const intact = await this.isEntryPhysicallyIntact(gameDirReal, existing);
      if (!intact) {
        toRevertIds.push(plan.addonId);
        toApply.push(plan);
        continue;
      }
      toRetain.push(plan);
    }

    // Cross-add-on collision detection across ALL retained AND newly planned deployments BEFORE any mutation.
    const collisionEntries: Array<{
      readonly addonId: string;
      readonly paths: readonly { readonly raw: string; readonly key: string }[];
    }> = [];
    for (const plan of toRetain) {
      const existing = currentAddons[plan.addonId];
      if (existing) {
        collisionEntries.push({
          addonId: plan.addonId,
          paths: this.collectEntryCollisionPaths(
            gameDirReal,
            existing.deployedFiles,
            existing.backedUpFiles,
            existing.activeSwap
          ),
        });
      }
    }
    for (const plan of toApply) {
      collisionEntries.push({
        addonId: plan.addonId,
        paths: this.collectEntryCollisionPaths(
          gameDirReal,
          plan.ops.map((o) => o.targetPath),
          plan.ops.map((o) => o.targetPath),
          plan.swapSelection
        ),
      });
    }
    this.assertNoCrossAddonCollisions(collisionEntries);

    // Update cleanOnExit flags on retained entries without touching files
    let cleanOnExitChanged = false;
    for (const plan of toRetain) {
      const existing = currentAddons[plan.addonId];
      if (existing && existing.cleanOnExit !== plan.cleanOnExit) {
        currentAddons[plan.addonId] = {
          ...existing,
          cleanOnExit: plan.cleanOnExit,
        };
        cleanOnExitChanged = true;
      }
    }

    // Phase 3: Revert disabled / changed / drifted add-ons
    const modifiedAddonIds: string[] = [];
    for (const addonId of toRevertIds) {
      const existing = currentAddons[addonId];
      if (!existing) continue;
      currentAddons[addonId] = { ...existing, status: 'reverting' };
      await writeGameAddonStateV2(this.fs, gameDirReal, {
        schemaVersion: 2,
        sessionActive: true,
        addons: currentAddons,
      });
      await this.revertEntryDeployment(gameDirReal, existing);
      delete currentAddons[addonId];
      await writeGameAddonStateV2(this.fs, gameDirReal, {
        schemaVersion: 2,
        sessionActive: true,
        addons: currentAddons,
      });
    }

    // Pre-compute planned paths & missing dirs with per-call parent directory cache
    const parentExistsCache = new Map<string, boolean>();
    const checkExistsCached = async (dir: string): Promise<boolean> => {
      const cached = parentExistsCache.get(dir);
      if (cached !== undefined) return cached;
      const exists = await this.fs.exists(dir);
      parentExistsCache.set(dir, exists);
      return exists;
    };

    const touchedInThisLaunch = new Map<string, PersistedAddonDeployment>();

    // Phase 4: Apply new/updated add-ons with selective rollback on failure
    try {
      for (const plan of toApply) {
        const deployedFiles: string[] = [];
        const backedUpFiles: string[] = [];
        const createdDirsSet = new Set<string>();

        for (const op of plan.ops) {
          deployedFiles.push(op.targetPath);
          if (await this.fs.exists(op.targetPath)) {
            backedUpFiles.push(op.targetPath);
          }
          let dir = dirnameCrossPlatform(op.targetPath);
          const missingAncestors: string[] = [];
          while (dir !== gameDirReal && isStrictlyContained(gameDirReal, dir)) {
            if (await checkExistsCached(dir)) break;
            missingAncestors.push(dir);
            dir = dirnameCrossPlatform(dir);
          }
          for (let i = missingAncestors.length - 1; i >= 0; i--) {
            createdDirsSet.add(missingAncestors[i]);
          }
        }
        const createdDirs = [...createdDirsSet];

        const applyingEntry: PersistedAddonDeployment = {
          addonId: plan.addonId,
          stateHash: plan.stateHash,
          status: 'applying',
          cleanOnExit: plan.cleanOnExit,
          deployedFiles,
          backedUpFiles,
          createdDirs,
        };
        currentAddons[plan.addonId] = applyingEntry;
        touchedInThisLaunch.set(plan.addonId, applyingEntry);
        await writeGameAddonStateV2(this.fs, gameDirReal, {
          schemaVersion: 2,
          sessionActive: true,
          addons: currentAddons,
        });

        // Deploy shims/templates
        const backedUpSet = new Set(backedUpFiles);
        for (const dir of createdDirs) {
          await this.fs.mkdir(dir, { recursive: true });
          parentExistsCache.set(dir, true);
        }
        for (const op of plan.ops) {
          if (backedUpSet.has(op.targetPath)) {
            await this.fs.rename(op.targetPath, `${op.targetPath}${BACKUP_FILE_SUFFIX}`);
          }
          if (op.kind === 'copy') {
            await this.fs.copyFile(op.srcPath, op.targetPath);
          } else {
            await this.fs.writeFileAtomic(op.targetPath, op.content);
          }
        }

        // Apply O(1) directorySwap if requested
        let activeSwap: ActiveDirectorySwapRecord | undefined;
        if (plan.swapSelection) {
          activeSwap = await applyDirectorySwap(
            this.fs,
            gameDirReal,
            plan.swapSelection,
            async (record) => {
              const updatedApplying: PersistedAddonDeployment = {
                ...applyingEntry,
                activeSwap: record,
              };
              currentAddons[plan.addonId] = updatedApplying;
              touchedInThisLaunch.set(plan.addonId, updatedApplying);
              await writeGameAddonStateV2(this.fs, gameDirReal, {
                schemaVersion: 2,
                sessionActive: true,
                addons: currentAddons,
              });
            },
            this.logger,
            this.targetPlatform
          );
        }

        const appliedEntry: PersistedAddonDeployment = {
          addonId: plan.addonId,
          stateHash: plan.stateHash,
          status: 'applied',
          cleanOnExit: plan.cleanOnExit,
          deployedFiles,
          backedUpFiles,
          createdDirs,
          ...(activeSwap !== undefined ? { activeSwap } : {}),
        };
        currentAddons[plan.addonId] = appliedEntry;
        touchedInThisLaunch.set(plan.addonId, appliedEntry);
        modifiedAddonIds.push(plan.addonId);
        await writeGameAddonStateV2(this.fs, gameDirReal, {
          schemaVersion: 2,
          sessionActive: true,
          addons: currentAddons,
        });
      }
    } catch (err) {
      // Selective rollback: revert ONLY add-ons modified/marked 'applying' in this prepareLaunch call.
      for (const [addonId, entry] of touchedInThisLaunch.entries()) {
        try {
          await this.revertEntryDeployment(gameDirReal, entry);
          delete currentAddons[addonId];
        } catch (rollbackErr) {
          const sanitizedRollbackErr = sanitizeRollbackError(rollbackErr, gameDirReal);
          safeLog(this.logger, 'error', 'Selective rollback failed during prepareLaunch', () => ({
            operation: 'lifecycle.prepareLaunchRollbackFailed',
            gameDirBasename,
            addonId,
            rollbackError: sanitizedRollbackErr,
          }));
          throw new AddonError(
            'SWAP_STATE_CORRUPT',
            'Launch preparation failed and selective rollback also failed',
            {
              operation: 'lifecycle.prepareLaunchRollbackFailed',
              gameDirBasename,
              rollbackError: sanitizedRollbackErr,
            },
            { cause: err }
          );
        }
      }
      await writeGameAddonStateV2(this.fs, gameDirReal, {
        schemaVersion: 2,
        sessionActive: Object.keys(currentAddons).length > 0 ? parsedState.kind === 'v2' && parsedState.state.sessionActive : false,
        addons: currentAddons,
      });
      throw err;
    }

    // Persist sessionActive: true if any persisted add-ons remain (even on 0ms no-op launch)
    const hasRemaining = Object.keys(currentAddons).length > 0;
    if (
      hasRemaining &&
      (cleanOnExitChanged ||
        parsedState.kind !== 'v2' ||
        !parsedState.state.sessionActive ||
        modifiedAddonIds.length > 0)
    ) {
      await writeGameAddonStateV2(this.fs, gameDirReal, {
        schemaVersion: 2,
        sessionActive: true,
        addons: currentAddons,
      });
    } else if (!hasRemaining && (toRevertIds.length > 0 || parsedState.kind === 'v2')) {
      const sessionPath = resolveCrossPlatformPath(gameDirReal, SESSION_FILE_NAME);
      await safeUnlinkSessionFile(this.fs, gameDirReal, sessionPath);
    }

    const deployedFiles: string[] = [];
    const backedUpFiles: string[] = [];
    const createdDirs: string[] = [];
    for (const entry of Object.values(currentAddons)) {
      deployedFiles.push(...entry.deployedFiles);
      backedUpFiles.push(...entry.backedUpFiles);
      createdDirs.push(...entry.createdDirs);
    }

    return {
      launchArgs,
      launchEnv,
      deployedFiles,
      backedUpFiles,
      createdDirs,
      companions,
      modifiedAddonIds,
    };
  }

  async reconcileOnExit(
    gameDir: string,
    options?: ReconcileOnExitOptions
  ): Promise<void> {
    const normGameDir = toPosixPath(gameDir);
    const gameDirReal = toPosixPath(await this.fs.realpath(normGameDir));
    const parsedState = await readGameAddonState(this.fs, gameDirReal, {
      targetPlatform: this.targetPlatform,
    });

    if (parsedState.kind === 'none') {
      return;
    }
    if (parsedState.kind === 'v1') {
      await this.revertLegacyV1Journal(gameDirReal, parsedState.journal);
      return;
    }
    if (parsedState.kind === 'corrupt') {
      await this.handleCorruptJournal(gameDirReal, parsedState.reason);
      return;
    }

    const predicate = options?.shouldCleanAddon ?? ((_id, entry) => entry.cleanOnExit);
    const remaining: Record<string, PersistedAddonDeployment> = { ...parsedState.state.addons };

    for (const [addonId, entry] of Object.entries(parsedState.state.addons)) {
      if (!predicate(addonId, entry)) {
        continue;
      }
      remaining[addonId] = { ...entry, status: 'reverting' };
      await writeGameAddonStateV2(this.fs, gameDirReal, {
        schemaVersion: 2,
        sessionActive: parsedState.state.sessionActive,
        addons: remaining,
      });
      await this.revertEntryDeployment(gameDirReal, entry);
      delete remaining[addonId];
    }

    await writeGameAddonStateV2(this.fs, gameDirReal, {
      schemaVersion: 2,
      sessionActive: false,
      addons: remaining,
    });
  }

  async revertAddonDeployment(gameDir: string, addonId: string): Promise<void> {
    const normGameDir = toPosixPath(gameDir);
    const gameDirReal = toPosixPath(await this.fs.realpath(normGameDir));
    const parsedState = await readGameAddonState(this.fs, gameDirReal, {
      targetPlatform: this.targetPlatform,
    });

    if (parsedState.kind === 'none') {
      return;
    }
    if (parsedState.kind === 'v1') {
      await this.revertLegacyV1Journal(gameDirReal, parsedState.journal);
      return;
    }
    if (parsedState.kind === 'corrupt') {
      await this.handleCorruptJournal(gameDirReal, parsedState.reason);
      return;
    }

    const entry = parsedState.state.addons[addonId];
    if (!entry) {
      return;
    }

    const nextAddons: Record<string, PersistedAddonDeployment> = {
      ...parsedState.state.addons,
      [addonId]: { ...entry, status: 'reverting' },
    };
    await writeGameAddonStateV2(this.fs, gameDirReal, {
      schemaVersion: 2,
      sessionActive: parsedState.state.sessionActive,
      addons: nextAddons,
    });

    await this.revertEntryDeployment(gameDirReal, entry);
    delete nextAddons[addonId];

    await writeGameAddonStateV2(this.fs, gameDirReal, {
      schemaVersion: 2,
      sessionActive: parsedState.state.sessionActive,
      addons: nextAddons,
    });
  }

  async cleanupSession(gameDir: string): Promise<void> {
    await this.reconcileOnExit(gameDir, { shouldCleanAddon: () => true });
  }

  async recoverCrashedSessions(targetDirs: readonly string[]): Promise<void> {
    for (const dir of targetDirs) {
      const normDir = toPosixPath(dir);
      let gameDirReal: string;
      try {
        gameDirReal = toPosixPath(await this.fs.realpath(normDir));
      } catch (err) {
        if (getErrCode(err) === 'ENOENT') continue;
        throw err;
      }

      const parsedState = await readGameAddonState(this.fs, gameDirReal, {
        targetPlatform: this.targetPlatform,
      });
      if (parsedState.kind === 'none') {
        continue;
      }
      if (parsedState.kind === 'v1') {
        await this.revertLegacyV1Journal(gameDirReal, parsedState.journal);
        continue;
      }
      if (parsedState.kind === 'corrupt') {
        await this.handleCorruptJournal(gameDirReal, parsedState.reason);
        continue;
      }

      const { sessionActive, addons } = parsedState.state;
      const entries = Object.entries(addons);
      const hasInterrupted = entries.some(([, e]) => e.status === 'applying' || e.status === 'reverting');

      // Strict no-op when cleanly persisted between launches.
      if (!sessionActive && !hasInterrupted) {
        continue;
      }

      const remaining: Record<string, PersistedAddonDeployment> = { ...addons };
      for (const [addonId, entry] of entries) {
        const shouldRevert =
          entry.status === 'applying' ||
          entry.status === 'reverting' ||
          (sessionActive && entry.cleanOnExit);
        if (!shouldRevert) {
          continue;
        }
        remaining[addonId] = { ...entry, status: 'reverting' };
        await writeGameAddonStateV2(this.fs, gameDirReal, {
          schemaVersion: 2,
          sessionActive,
          addons: remaining,
        });
        await this.revertEntryDeployment(gameDirReal, entry);
        delete remaining[addonId];
      }

      await writeGameAddonStateV2(this.fs, gameDirReal, {
        schemaVersion: 2,
        sessionActive: false,
        addons: remaining,
      });
    }
  }
}
