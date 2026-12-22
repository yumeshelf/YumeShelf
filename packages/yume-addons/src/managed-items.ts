import * as path from 'node:path';
import type { DirectorySwapSelection } from './directory-swap.js';
import { AddonError, isAddonError } from './errors.js';
import type { IAddonFileSystem } from './fs-adapter.js';
import {
  DEFAULT_MAX_SCAN_DEPTH,
  DEFAULT_MAX_SCAN_ENTRIES,
  DEFAULT_SWAP_ORIG_SUFFIX,
  assertTargetContainment,
  normalizeCollisionKey,
  type ActiveDirectorySwapRecord,
} from './game-state-store.js';
import type { InstalledAddonStore } from './installed-store.js';
import { resolveContainedAddonDataPath } from './installer.js';
import type { AddonLifecycleEngine } from './lifecycle-engine.js';
import {
  buildCanonicalFolderKey,
  computeGameDirHash,
  isReservedHostArtifact,
  isStrictlyContained,
  normalizeGameDirPath,
  resolveAliasedGameKeysForFolder,
  resolveCrossPlatformPath,
  toPosixPath,
  type GameFolderEntry,
} from './path-utils.js';
import type { IAddonSessionGamePort } from './session-coordinator.js';
import {
  NOOP_LOGGER,
  safeLog,
  type AddonItemCategorySpec,
  type AddonItemKind,
  type AddonItemRoot,
  type AddonLogger,
  type AddonManifest,
  type DirectoryPatternItemCategorySpec,
} from './types.js';
import { assertValidAddonId, assertValidGameKey } from './validation-utils.js';

const MAX_SCAN_CONCURRENCY = 16;
const MAX_DESCRIPTOR_BYTES = 65_536;
const MAX_DESCRIPTOR_METADATA_ENTRIES = 32;
const MAX_DESCRIPTOR_STRING_CHARS = 1024;
const MAX_SWAP_PATTERNS = 16;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const WINDOWS_RESERVED_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface ManagedItemEntry {
  readonly id: string;
  readonly label: string;
  readonly relPath: string;
  readonly root: AddonItemRoot;
  readonly sizeBytes: number;
  readonly fileCount: number;
  readonly isActive: boolean;
  readonly swapTarget?: string;
  readonly metadata?: Readonly<Record<string, string>>;
}

export interface ManagedItemCategorySnapshot {
  readonly categoryId: string;
  readonly label: string;
  readonly description?: string;
  readonly kind: AddonItemKind;
  readonly selectableAs?: string;
  readonly items: readonly ManagedItemEntry[];
}

export interface GameAddonItemsSnapshot {
  readonly gameKey: string;
  readonly addonId: string;
  readonly hasPersistedDeployment: boolean;
  readonly categories: readonly ManagedItemCategorySnapshot[];
}

export interface DeleteManagedItemResult {
  readonly deleted: boolean;
  readonly clearedSettingKey?: string;
  readonly clearedSettingValue?: string;
}

export interface ManagedItemsServiceOptions {
  readonly fs: IAddonFileSystem;
  readonly addonDataDir: string;
  readonly installedStore: InstalledAddonStore;
  readonly lifecycleEngine: AddonLifecycleEngine;
  readonly gamePort: IAddonSessionGamePort;
  readonly hasBlockingTaskForGame: (gameKey: string) => boolean;
  readonly hasTaskForAddon?: (addonId: string) => boolean;
  readonly isGameLaunching?: (gameKey: string) => boolean;
  readonly withGameMutationLock?: <T>(gameKey: string, fn: () => Promise<T>) => Promise<T>;
  readonly maxScanDepth?: number;
  readonly maxScanEntries?: number;
  readonly targetPlatform?: NodeJS.Platform;
  readonly logger?: AddonLogger;
}

interface ParsedItemDescriptor {
  readonly label?: string;
  readonly swapTarget?: string;
  readonly metadata?: Readonly<Record<string, string>>;
}

interface ScanBudget {
  entriesScanned: number;
  readonly maxScanEntries: number;
  readonly maxScanDepth: number;
  truncationLogged: boolean;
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

function isValidItemId(itemId: string): boolean {
  if (typeof itemId !== 'string' || itemId.trim().length === 0) {
    return false;
  }
  if (itemId === '.' || itemId === '..') {
    return false;
  }
  if (
    itemId.includes('/') ||
    itemId.includes('\\') ||
    itemId.includes(':') ||
    CONTROL_CHAR_RE.test(itemId)
  ) {
    return false;
  }
  if (itemId.endsWith('.') || itemId.endsWith(' ')) {
    return false;
  }
  if (FORBIDDEN_KEYS.has(itemId)) {
    return false;
  }
  if (WINDOWS_RESERVED_DEVICE_RE.test(itemId)) {
    return false;
  }
  return true;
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

function normalizeSwapMatchKey(value: string): string {
  return value
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .normalize('NFC')
    .toLowerCase();
}

export class ManagedItemsService {
  private readonly fs: IAddonFileSystem;
  private readonly addonDataDir: string;
  private readonly installedStore: InstalledAddonStore;
  private readonly lifecycleEngine: AddonLifecycleEngine;
  private readonly gamePort: IAddonSessionGamePort;
  private readonly hasBlockingTaskForGame: (gameKey: string) => boolean;
  private readonly hasTaskForAddon?: (addonId: string) => boolean;
  private readonly isGameLaunching?: (gameKey: string) => boolean;
  private readonly withGameMutationLock?: <T>(gameKey: string, fn: () => Promise<T>) => Promise<T>;
  private readonly maxScanDepth: number;
  private readonly maxScanEntries: number;
  private readonly targetPlatform: NodeJS.Platform;
  private readonly logger: AddonLogger;

  constructor(options: ManagedItemsServiceOptions) {
    this.fs = options.fs;
    this.addonDataDir = options.addonDataDir.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
    this.installedStore = options.installedStore;
    this.lifecycleEngine = options.lifecycleEngine;
    this.gamePort = options.gamePort;
    this.hasBlockingTaskForGame = options.hasBlockingTaskForGame;
    this.hasTaskForAddon = options.hasTaskForAddon;
    this.isGameLaunching = options.isGameLaunching;
    this.withGameMutationLock = options.withGameMutationLock;
    this.maxScanDepth = options.maxScanDepth ?? DEFAULT_MAX_SCAN_DEPTH;
    this.maxScanEntries = options.maxScanEntries ?? DEFAULT_MAX_SCAN_ENTRIES;
    this.targetPlatform = options.targetPlatform ?? process.platform;
    this.logger = options.logger ?? NOOP_LOGGER;
  }

  private async resolveCategoryRootReal(
    root: AddonItemRoot,
    gameDir: string,
    addonId: string
  ): Promise<string | null> {
    if (root === 'gameDir') {
      try {
        return toPosixPath(await this.fs.realpath(gameDir));
      } catch (err) {
        const code = getErrCode(err);
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          return null;
        }
        throw err;
      }
    }

    let addonDataDirReal: string;
    try {
      addonDataDirReal = toPosixPath(await this.fs.realpath(this.addonDataDir));
    } catch (err) {
      const code = getErrCode(err);
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return null;
      }
      throw err;
    }

    const scopedAddonDataDir = resolveContainedAddonDataPath(addonDataDirReal, addonId);
    let stat;
    try {
      stat = await this.fs.lstat(scopedAddonDataDir);
    } catch (err) {
      const code = getErrCode(err);
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return null;
      }
      throw err;
    }

    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new AddonError(
        'PATH_CONTAINMENT_VIOLATION',
        `Scoped addonDataDir for "${addonId}" must be a real directory`,
        { operation: 'managedItems.resolveRoot', addonId }
      );
    }

    const rootReal = toPosixPath(await this.fs.realpath(scopedAddonDataDir));
    if (!isStrictlyContained(addonDataDirReal, rootReal)) {
      throw new AddonError(
        'PATH_CONTAINMENT_VIOLATION',
        `Scoped addonDataDir for "${addonId}" escapes addonDataDir`,
        { operation: 'managedItems.resolveRoot', addonId }
      );
    }
    return rootReal;
  }

  private logInvalidDescriptor(
    addonId: string,
    categoryId: string,
    itemId: string,
    descriptorFile: string,
    reason: string
  ): void {
    safeLog(this.logger, 'warn', 'Ignoring invalid managed item descriptor file', () => ({
      operation: 'managedItems.invalidDescriptor',
      addonId,
      categoryId,
      itemId,
      descriptorFile,
      reason: reason.slice(0, 256),
    }));
  }

  private async readAndParseItemDescriptor(
    rootReal: string,
    itemDirPath: string,
    descriptorFile: string | undefined,
    manifest: AddonManifest,
    categoryId: string,
    itemId: string
  ): Promise<ParsedItemDescriptor | undefined> {
    if (!descriptorFile) {
      return undefined;
    }
    const descriptorPath = resolveCrossPlatformPath(itemDirPath, descriptorFile);
    if (!isStrictlyContained(rootReal, descriptorPath)) {
      this.logInvalidDescriptor(
        manifest.id,
        categoryId,
        itemId,
        descriptorFile,
        'Descriptor path escapes root directory'
      );
      return undefined;
    }

    let stat;
    try {
      stat = await this.fs.lstat(descriptorPath);
    } catch (err) {
      const code = getErrCode(err);
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return undefined;
      }
      this.logInvalidDescriptor(
        manifest.id,
        categoryId,
        itemId,
        descriptorFile,
        `lstat failed (${code ?? 'error'})`
      );
      return undefined;
    }

    if (stat.isSymbolicLink() || !stat.isFile()) {
      this.logInvalidDescriptor(
        manifest.id,
        categoryId,
        itemId,
        descriptorFile,
        'Descriptor must be a regular non-symlink file'
      );
      return undefined;
    }

    if (stat.size > MAX_DESCRIPTOR_BYTES) {
      this.logInvalidDescriptor(
        manifest.id,
        categoryId,
        itemId,
        descriptorFile,
        `Descriptor exceeds ${MAX_DESCRIPTOR_BYTES} bytes`
      );
      return undefined;
    }

    let rawText: string;
    try {
      const content = await this.fs.readFile(descriptorPath, 'utf8');
      rawText = typeof content === 'string' ? content : content.toString('utf8');
    } catch (err) {
      const code = getErrCode(err);
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return undefined;
      }
      this.logInvalidDescriptor(
        manifest.id,
        categoryId,
        itemId,
        descriptorFile,
        `readFile failed (${code ?? 'error'})`
      );
      return undefined;
    }

    const stripped = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
    let parsed: unknown;
    try {
      parsed = JSON.parse(stripped);
    } catch {
      this.logInvalidDescriptor(manifest.id, categoryId, itemId, descriptorFile, 'Malformed JSON');
      return undefined;
    }

    if (!isStrictPlainObject(parsed)) {
      this.logInvalidDescriptor(
        manifest.id,
        categoryId,
        itemId,
        descriptorFile,
        'Descriptor root must be a plain object'
      );
      return undefined;
    }

    const rootSafetyErr = hasForbiddenKeysOrSymbols(parsed);
    if (rootSafetyErr) {
      this.logInvalidDescriptor(manifest.id, categoryId, itemId, descriptorFile, rootSafetyErr);
      return undefined;
    }

    let label: string | undefined;
    if (parsed.label !== undefined) {
      if (
        typeof parsed.label !== 'string' ||
        parsed.label.trim().length === 0 ||
        parsed.label.length > MAX_DESCRIPTOR_STRING_CHARS ||
        CONTROL_CHAR_RE.test(parsed.label)
      ) {
        this.logInvalidDescriptor(
          manifest.id,
          categoryId,
          itemId,
          descriptorFile,
          'Invalid label field'
        );
        return undefined;
      }
      label = parsed.label.trim();
    }

    let swapTarget: string | undefined;
    if (parsed.swapTarget !== undefined) {
      if (
        typeof parsed.swapTarget !== 'string' ||
        parsed.swapTarget.trim().length === 0 ||
        CONTROL_CHAR_RE.test(parsed.swapTarget)
      ) {
        this.logInvalidDescriptor(
          manifest.id,
          categoryId,
          itemId,
          descriptorFile,
          'Invalid swapTarget field'
        );
        return undefined;
      }
      const candidates = manifest.directorySwap?.targetCandidates ?? [];
      if (candidates.length > 0) {
        const wantedKey = normalizeSwapMatchKey(parsed.swapTarget);
        const matched = candidates.find((c) => normalizeSwapMatchKey(c) === wantedKey);
        if (!matched) {
          this.logInvalidDescriptor(
            manifest.id,
            categoryId,
            itemId,
            descriptorFile,
            'swapTarget does not match declared directorySwap.targetCandidates'
          );
          return undefined;
        }
        swapTarget = matched;
      } else {
        swapTarget = parsed.swapTarget.trim();
      }
    }

    let metadata: Record<string, string> | undefined;
    if (parsed.metadata !== undefined) {
      if (!isStrictPlainObject(parsed.metadata)) {
        this.logInvalidDescriptor(
          manifest.id,
          categoryId,
          itemId,
          descriptorFile,
          'metadata must be a plain object'
        );
        return undefined;
      }
      const metaSafetyErr = hasForbiddenKeysOrSymbols(parsed.metadata);
      if (metaSafetyErr) {
        this.logInvalidDescriptor(
          manifest.id,
          categoryId,
          itemId,
          descriptorFile,
          `metadata: ${metaSafetyErr}`
        );
        return undefined;
      }
      const keys = Object.getOwnPropertyNames(parsed.metadata);
      if (keys.length > MAX_DESCRIPTOR_METADATA_ENTRIES) {
        this.logInvalidDescriptor(
          manifest.id,
          categoryId,
          itemId,
          descriptorFile,
          `metadata exceeds ${MAX_DESCRIPTOR_METADATA_ENTRIES} entries`
        );
        return undefined;
      }
      metadata = {};
      for (const k of keys) {
        const v = parsed.metadata[k];
        if (
          k.length === 0 ||
          k.length > MAX_DESCRIPTOR_STRING_CHARS ||
          CONTROL_CHAR_RE.test(k) ||
          typeof v !== 'string' ||
          v.length > MAX_DESCRIPTOR_STRING_CHARS ||
          CONTROL_CHAR_RE.test(v)
        ) {
          this.logInvalidDescriptor(
            manifest.id,
            categoryId,
            itemId,
            descriptorFile,
            'metadata keys and values must be bounded strings without control chars'
          );
          return undefined;
        }
        metadata[k] = v;
      }
    }

    return {
      ...(label !== undefined ? { label } : {}),
      ...(swapTarget !== undefined ? { swapTarget } : {}),
      ...(metadata !== undefined ? { metadata } : {}),
    };
  }

  private async measureDirectoryBounded(
    rootReal: string,
    dirPath: string,
    budget: ScanBudget,
    context: { readonly addonId: string; readonly categoryId: string; readonly itemId: string }
  ): Promise<{ readonly sizeBytes: number; readonly fileCount: number }> {
    let sizeBytes = 0;
    let fileCount = 0;
    const queue: Array<{ readonly dir: string; readonly depth: number }> = [
      { dir: dirPath, depth: 0 },
    ];
    let truncated = false;

    while (queue.length > 0 && !truncated) {
      const batch = queue.splice(0, MAX_SCAN_CONCURRENCY);
      const results = await Promise.all(
        batch.map(async ({ dir, depth }) => {
          if (depth >= budget.maxScanDepth) {
            truncated = true;
            return { subdirs: [] as Array<{ dir: string; depth: number }>, bytes: 0, files: 0 };
          }
          let names: string[];
          try {
            names = await this.fs.readdir(dir);
          } catch {
            return { subdirs: [] as Array<{ dir: string; depth: number }>, bytes: 0, files: 0 };
          }

          const subdirs: Array<{ dir: string; depth: number }> = [];
          let bytes = 0;
          let files = 0;

          for (const name of names) {
            if (budget.entriesScanned >= budget.maxScanEntries) {
              truncated = true;
              break;
            }
            budget.entriesScanned++;
            const full = `${dir}/${name}`;
            if (!isStrictlyContained(rootReal, full)) {
              continue;
            }
            try {
              const st = await this.fs.lstat(full);
              if (st.isSymbolicLink()) {
                continue;
              }
              if (st.isDirectory()) {
                if (depth + 1 >= budget.maxScanDepth) {
                  truncated = true;
                  continue;
                }
                subdirs.push({ dir: full, depth: depth + 1 });
              } else if (st.isFile()) {
                bytes += st.size;
                files += 1;
              }
            } catch {
              // Ignore disappearing entries during size traversal
            }
          }

          return { subdirs, bytes, files };
        })
      );

      for (const r of results) {
        sizeBytes += r.bytes;
        fileCount += r.files;
        if (!truncated) {
          queue.push(...r.subdirs);
        }
      }
    }

    if (truncated && !budget.truncationLogged) {
      budget.truncationLogged = true;
      safeLog(this.logger, 'warn', 'Managed item scan hit configured bounds and was truncated', () => ({
        operation: 'managedItems.scanTruncated',
        addonId: context.addonId,
        categoryId: context.categoryId,
        itemId: context.itemId,
        maxScanDepth: budget.maxScanDepth,
        maxScanEntries: budget.maxScanEntries,
      }));
    }

    return { sizeBytes, fileCount };
  }

  private isTargetCandidateMatch(relPath: string, manifest: AddonManifest): boolean {
    const candidates = manifest.directorySwap?.targetCandidates;
    if (!candidates || candidates.length === 0) {
      return false;
    }
    const relKey = normalizeCollisionKey(relPath, this.targetPlatform).key;
    return candidates.some((c) => normalizeCollisionKey(c, this.targetPlatform).key === relKey);
  }

  public async listItemsForGameAddon(
    gameKey: string,
    addonId: string
  ): Promise<GameAddonItemsSnapshot> {
    assertValidGameKey(gameKey);
    assertValidAddonId(addonId);

    const [gameRecord, installedEnvelope] = await Promise.all([
      this.gamePort.getGameRecord(gameKey),
      this.installedStore.load(),
    ]);
    const record = installedEnvelope.addons.find((a) => a.id === addonId);
    const manifest = record?.manifest;
    if (
      !gameRecord ||
      typeof gameRecord.folderPath !== 'string' ||
      gameRecord.folderPath.trim().length === 0 ||
      !manifest
    ) {
      return {
        gameKey,
        addonId,
        hasPersistedDeployment: false,
        categories: [],
      };
    }

    const gameDir = normalizeGameDirPath(gameRecord.folderPath.trim());
    const parsedState = await this.lifecycleEngine.readGameAddonState(gameDir);
    const persistedEntry =
      parsedState.kind === 'v2' ? parsedState.state.addons[addonId] : undefined;
    const hasPersistedDeployment = Boolean(persistedEntry);
    const activeSwap = persistedEntry?.activeSwap;
    const gameHash = computeGameDirHash(gameDir, this.targetPlatform);
    const budget: ScanBudget = {
      entriesScanned: 0,
      maxScanEntries: this.maxScanEntries,
      maxScanDepth: this.maxScanDepth,
      truncationLogged: false,
    };

    const categories: ManagedItemCategorySnapshot[] = [];

    for (const category of manifest.itemsSchema ?? []) {
      const items = await this.scanCategoryItems(
        category,
        manifest,
        gameDir,
        gameHash,
        persistedEntry?.deployedFiles ?? [],
        activeSwap,
        budget
      );
      categories.push({
        categoryId: category.id,
        label: category.label,
        ...(category.description !== undefined ? { description: category.description } : {}),
        kind: category.kind,
        ...(category.kind === 'directory-pattern' && category.selectableAs !== undefined
          ? { selectableAs: category.selectableAs }
          : {}),
        items,
      });
    }

    return {
      gameKey,
      addonId,
      hasPersistedDeployment,
      categories,
    };
  }

  private async scanCategoryItems(
    category: AddonItemCategorySpec,
    manifest: AddonManifest,
    gameDir: string,
    gameHash: string,
    deployedFiles: readonly string[],
    activeSwap: ActiveDirectorySwapRecord | undefined,
    budget: ScanBudget
  ): Promise<ManagedItemEntry[]> {
    switch (category.kind) {
      case 'deployed-shims': {
        if (deployedFiles.length === 0) {
          return [];
        }
        const gameDirReal = await this.resolveCategoryRootReal('gameDir', gameDir, manifest.id);
        if (!gameDirReal) {
          return [];
        }
        let sizeBytes = 0;
        let fileCount = 0;
        for (const filePath of deployedFiles) {
          const targetPath = resolveCrossPlatformPath(gameDirReal, filePath);
          if (!isStrictlyContained(gameDirReal, targetPath)) {
            continue;
          }
          try {
            const st = await this.fs.lstat(targetPath);
            if (!st.isSymbolicLink() && st.isFile()) {
              sizeBytes += st.size;
              fileCount += 1;
            }
          } catch {
            // Skip missing deployed files
          }
        }
        return [
          {
            id: 'deployed-shims',
            label: category.label,
            relPath: '.',
            root: 'gameDir',
            sizeBytes,
            fileCount,
            isActive: true,
          },
        ];
      }

      case 'directory-pattern': {
        const rootReal = await this.resolveCategoryRootReal(category.root, gameDir, manifest.id);
        if (!rootReal) {
          return [];
        }
        const itemsById = new Map<string, ManagedItemEntry>();

        for (const pattern of category.patterns) {
          const { parentDir, prefix, hasWildcard } = splitPatternParts(pattern);
          const scanDir = parentDir
            ? resolveCrossPlatformPath(rootReal, parentDir)
            : rootReal;

          if (parentDir) {
            await assertTargetContainment(this.fs, rootReal, scanDir, 'managedItems.scanPatternParent');
          }

          let names: string[];
          try {
            names = await this.fs.readdir(scanDir);
          } catch (err) {
            const code = getErrCode(err);
            if (code === 'ENOENT' || code === 'ENOTDIR') {
              continue;
            }
            throw err;
          }

          for (const name of names) {
            if (hasWildcard) {
              if (!name.startsWith(prefix) || name.length <= prefix.length) {
                continue;
              }
            } else if (name !== prefix) {
              continue;
            }

            const relPath = parentDir ? `${parentDir}/${name}` : name;
            if (
              isReservedHostArtifact(relPath, {
                backupSuffix: manifest.directorySwap?.backupSuffix,
                descriptorFile: category.descriptorFile,
              })
            ) {
              continue;
            }
            if (this.isTargetCandidateMatch(relPath, manifest)) {
              continue;
            }

            const candidatePath = resolveCrossPlatformPath(rootReal, relPath);
            if (!isStrictlyContained(rootReal, candidatePath)) {
              continue;
            }

            let stat;
            try {
              stat = await this.fs.lstat(candidatePath);
            } catch (err) {
              const code = getErrCode(err);
              if (code === 'ENOENT' || code === 'ENOTDIR') {
                continue;
              }
              throw err;
            }
            if (stat.isSymbolicLink() || !stat.isDirectory()) {
              continue;
            }

            const id = hasWildcard ? name.slice(prefix.length) : name;
            if (itemsById.has(id)) {
              continue;
            }

            const descriptor = await this.readAndParseItemDescriptor(
              rootReal,
              candidatePath,
              category.descriptorFile,
              manifest,
              category.id,
              id
            );
            const { sizeBytes, fileCount } = await this.measureDirectoryBounded(
              rootReal,
              candidatePath,
              budget,
              { addonId: manifest.id, categoryId: category.id, itemId: id }
            );

            itemsById.set(id, {
              id,
              label: descriptor?.label ?? id,
              relPath,
              root: category.root,
              sizeBytes,
              fileCount,
              isActive: false,
              ...(descriptor?.swapTarget !== undefined ? { swapTarget: descriptor.swapTarget } : {}),
              ...(descriptor?.metadata !== undefined ? { metadata: descriptor.metadata } : {}),
            });
          }
        }

        if (activeSwap && activeSwap.itemCategoryId === category.id) {
          const activePath = resolveCrossPlatformPath(rootReal, activeSwap.targetRelPath);
          let descriptor: ParsedItemDescriptor | undefined;
          let sizeBytes = 0;
          let fileCount = 0;
          if (isStrictlyContained(rootReal, activePath)) {
            await assertTargetContainment(this.fs, rootReal, activePath, 'managedItems.scanActiveSwap');
            descriptor = await this.readAndParseItemDescriptor(
              rootReal,
              activePath,
              category.descriptorFile,
              manifest,
              category.id,
              activeSwap.activeItemId
            );
            const measured = await this.measureDirectoryBounded(
              rootReal,
              activePath,
              budget,
              { addonId: manifest.id, categoryId: category.id, itemId: activeSwap.activeItemId }
            );
            sizeBytes = measured.sizeBytes;
            fileCount = measured.fileCount;
          }
          itemsById.set(activeSwap.activeItemId, {
            id: activeSwap.activeItemId,
            label: descriptor?.label ?? activeSwap.activeItemId,
            relPath: activeSwap.targetRelPath,
            root: category.root,
            sizeBytes,
            fileCount,
            isActive: true,
            swapTarget: activeSwap.targetRelPath,
            ...(descriptor?.metadata !== undefined ? { metadata: descriptor.metadata } : {}),
          });
        }

        return [...itemsById.values()];
      }

      case 'path': {
        const rootReal = await this.resolveCategoryRootReal(category.root, gameDir, manifest.id);
        if (!rootReal) {
          return [];
        }
        const items: ManagedItemEntry[] = [];
        for (const rawPath of category.paths) {
          const relPath = rawPath.replaceAll('{{gameHash}}', gameHash);
          if (
            isReservedHostArtifact(relPath, {
              backupSuffix: manifest.directorySwap?.backupSuffix,
            })
          ) {
            continue;
          }
          const targetPath = resolveCrossPlatformPath(rootReal, relPath);
          if (!isStrictlyContained(rootReal, targetPath)) {
            continue;
          }
          await assertTargetContainment(this.fs, rootReal, targetPath, 'managedItems.scanPath');
          let stat;
          try {
            stat = await this.fs.lstat(targetPath);
          } catch (err) {
            const code = getErrCode(err);
            if (code === 'ENOENT' || code === 'ENOTDIR') {
              continue;
            }
            throw err;
          }
          if (stat.isSymbolicLink()) {
            continue;
          }
          let sizeBytes = 0;
          let fileCount = 0;
          if (stat.isFile()) {
            sizeBytes = stat.size;
            fileCount = 1;
          } else if (stat.isDirectory()) {
            const measured = await this.measureDirectoryBounded(
              rootReal,
              targetPath,
              budget,
              { addonId: manifest.id, categoryId: category.id, itemId: relPath }
            );
            sizeBytes = measured.sizeBytes;
            fileCount = measured.fileCount;
          } else {
            continue;
          }
          items.push({
            id: relPath,
            label: path.posix.basename(relPath) || category.label,
            relPath,
            root: category.root,
            sizeBytes,
            fileCount,
            isActive: false,
          });
        }
        return items;
      }

      default: {
        const _exhaustive: never = category;
        throw new Error(`Unhandled managed item category kind: ${JSON.stringify(_exhaustive)}`);
      }
    }
  }

  /**
   * O(1) metadata-only swap selection resolver for `prepareGameLaunch`.
   * Performs zero `readdir` calls and zero recursive directory sizing.
   */
  public async resolveSwapSelectionForLaunch(
    gameKey: string,
    addonId: string,
    categoryId: string,
    itemId: string
  ): Promise<DirectorySwapSelection | undefined> {
    assertValidGameKey(gameKey);
    assertValidAddonId(addonId);
    if (!isValidItemId(itemId)) {
      return undefined;
    }

    const [gameRecord, installedEnvelope] = await Promise.all([
      this.gamePort.getGameRecord(gameKey),
      this.installedStore.load(),
    ]);
    const manifest = installedEnvelope.addons.find((a) => a.id === addonId)?.manifest;
    if (
      !manifest?.directorySwap ||
      !gameRecord ||
      typeof gameRecord.folderPath !== 'string' ||
      gameRecord.folderPath.trim().length === 0
    ) {
      return undefined;
    }

    const category = manifest.itemsSchema?.find((c) => c.id === categoryId);
    if (!category || category.kind !== 'directory-pattern' || category.root !== 'gameDir') {
      return undefined;
    }

    const backupSuffix = manifest.directorySwap.backupSuffix ?? DEFAULT_SWAP_ORIG_SUFFIX;
    const gameDir = normalizeGameDirPath(gameRecord.folderPath.trim());
    const parsedState = await this.lifecycleEngine.readGameAddonState(gameDir);
    const activeSwap =
      parsedState.kind === 'v2' ? parsedState.state.addons[addonId]?.activeSwap : undefined;
    if (
      activeSwap &&
      activeSwap.itemCategoryId === categoryId &&
      activeSwap.activeItemId === itemId
    ) {
      return {
        itemId: activeSwap.activeItemId,
        itemCategoryId: activeSwap.itemCategoryId,
        itemRelPath: activeSwap.activeItemRelPath,
        targetRelPath: activeSwap.targetRelPath,
        backupSuffix,
      };
    }

    let gameDirReal: string;
    try {
      gameDirReal = toPosixPath(await this.fs.realpath(gameDir));
    } catch (err) {
      const code = getErrCode(err);
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return undefined;
      }
      throw err;
    }

    const patterns = category.patterns.slice(0, MAX_SWAP_PATTERNS);
    for (const pattern of patterns) {
      const { parentDir, prefix, hasWildcard } = splitPatternParts(pattern);
      if (!hasWildcard && prefix !== itemId) {
        continue;
      }
      const leaf = hasWildcard ? `${prefix}${itemId}` : prefix;
      const relPath = parentDir ? `${parentDir}/${leaf}` : leaf;

      if (
        isReservedHostArtifact(relPath, {
          backupSuffix,
          descriptorFile: category.descriptorFile,
        })
      ) {
        continue;
      }

      const candidatePath = resolveCrossPlatformPath(gameDirReal, relPath);
      if (!isStrictlyContained(gameDirReal, candidatePath)) {
        throw new AddonError(
          'PATH_CONTAINMENT_VIOLATION',
          `Swap item candidate "${relPath}" escapes gameDir`,
          { operation: 'managedItems.resolveSwapSelection', addonId, categoryId, itemId }
        );
      }

      await assertTargetContainment(
        this.fs,
        gameDirReal,
        candidatePath,
        'managedItems.resolveSwapSelection'
      );

      let stat;
      try {
        stat = await this.fs.lstat(candidatePath);
      } catch (err) {
        if (getErrCode(err) === 'ENOENT') {
          continue;
        }
        throw err;
      }

      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new AddonError(
          'PATH_CONTAINMENT_VIOLATION',
          `Swap item candidate "${relPath}" must be a non-symlink directory`,
          { operation: 'managedItems.resolveSwapSelection', addonId, categoryId, itemId }
        );
      }

      const candidateReal = toPosixPath(await this.fs.realpath(candidatePath));
      if (!isStrictlyContained(gameDirReal, candidateReal)) {
        throw new AddonError(
          'PATH_CONTAINMENT_VIOLATION',
          `Resolved swap item candidate "${relPath}" escapes gameDir`,
          { operation: 'managedItems.resolveSwapSelection', addonId, categoryId, itemId }
        );
      }

      const descriptor = await this.readAndParseItemDescriptor(
        gameDirReal,
        candidatePath,
        category.descriptorFile,
        manifest,
        categoryId,
        itemId
      );

      let targetRelPath = descriptor?.swapTarget;
      if (!targetRelPath) {
        const candidates = manifest.directorySwap.targetCandidates;
        for (const candidateTarget of candidates) {
          const tPath = resolveCrossPlatformPath(gameDirReal, candidateTarget);
          if (!isStrictlyContained(gameDirReal, tPath)) {
            continue;
          }
          try {
            const tStat = await this.fs.lstat(tPath);
            if (!tStat.isSymbolicLink() && tStat.isDirectory()) {
              targetRelPath = candidateTarget;
              break;
            }
          } catch (err) {
            if (getErrCode(err) !== 'ENOENT') {
              throw err;
            }
          }
        }
        targetRelPath ??= candidates[0];
      }

      return {
        itemId,
        itemCategoryId: categoryId,
        itemRelPath: relPath,
        targetRelPath,
        backupSuffix,
      };
    }

    return undefined;
  }

  private assertGroupUnlocked(
    aliasKeys: readonly string[],
    activeCheckKeys: readonly string[],
    context: Record<string, unknown>
  ): void {
    for (const k of activeCheckKeys) {
      if (this.gamePort.isGameActive(k)) {
        throw new AddonError(
          'TASK_GAME_ACTIVE_CONFLICT',
          `Cannot modify managed add-on items while game "${k}" is active`,
          context
        );
      }
    }
    for (const k of aliasKeys) {
      if (this.isGameLaunching?.(k) || this.hasBlockingTaskForGame(k)) {
        throw new AddonError(
          'TASK_GAME_ACTIVE_CONFLICT',
          `Cannot modify managed add-on items while game "${k}" is launching or has a blocking task`,
          context
        );
      }
    }
  }

  private async withSortedMutationLocks<T>(
    aliasKeys: readonly string[],
    fn: () => Promise<T>
  ): Promise<T> {
    if (!this.withGameMutationLock || aliasKeys.length === 0) {
      return fn();
    }
    const sorted = [...new Set(aliasKeys)].sort();
    const acquireAt = (idx: number): Promise<T> => {
      if (idx >= sorted.length) {
        return fn();
      }
      return this.withGameMutationLock!(sorted[idx], () => acquireAt(idx + 1));
    };
    return acquireAt(0);
  }

  private async resolveGroupForGame(
    gameKey: string,
    gameDir: string
  ): Promise<{ readonly aliasKeys: readonly string[]; readonly activeCheckKeys: readonly string[] }> {
    let entries: readonly GameFolderEntry[] = [];
    if (this.gamePort.listAllGameFolderEntries) {
      entries = await this.gamePort.listAllGameFolderEntries();
    }
    return resolveAliasedGameKeysForFolder(entries, gameDir, gameKey, this.targetPlatform);
  }

  private async resolveDormantRelPath(
    category: Exclude<AddonItemCategorySpec, { readonly kind: 'deployed-shims' }>,
    manifest: AddonManifest,
    rootReal: string,
    gameDir: string,
    itemId: string
  ): Promise<string | null> {
    if (category.kind === 'path') {
      const gameHash = computeGameDirHash(gameDir, this.targetPlatform);
      for (const rawPath of category.paths) {
        const relPath = rawPath.replaceAll('{{gameHash}}', gameHash);
        if (relPath === itemId) {
          return relPath;
        }
      }
      return null;
    }

    if (!isValidItemId(itemId)) {
      return null;
    }
    for (const pattern of (category as DirectoryPatternItemCategorySpec).patterns) {
      const { parentDir, prefix, hasWildcard } = splitPatternParts(pattern);
      if (!hasWildcard && prefix !== itemId) {
        continue;
      }
      const leaf = hasWildcard ? `${prefix}${itemId}` : prefix;
      const relPath = parentDir ? `${parentDir}/${leaf}` : leaf;
      if (
        isReservedHostArtifact(relPath, {
          backupSuffix: manifest.directorySwap?.backupSuffix,
          descriptorFile: category.descriptorFile,
        })
      ) {
        throw new AddonError(
          'PATH_CONTAINMENT_VIOLATION',
          `Refusing to delete reserved host artifact "${relPath}"`,
          { operation: 'managedItems.deleteItem', addonId: manifest.id, categoryId: category.id }
        );
      }
      const candidatePath = resolveCrossPlatformPath(rootReal, relPath);
      if (!isStrictlyContained(rootReal, candidatePath)) {
        throw new AddonError(
          'PATH_CONTAINMENT_VIOLATION',
          `Item path "${relPath}" escapes root directory`,
          { operation: 'managedItems.deleteItem', addonId: manifest.id, categoryId: category.id }
        );
      }
      await assertTargetContainment(this.fs, rootReal, candidatePath, 'managedItems.deleteItem');
      try {
        const stat = await this.fs.lstat(candidatePath);
        if (stat.isSymbolicLink()) {
          throw new AddonError(
            'PATH_CONTAINMENT_VIOLATION',
            `Refusing to delete symlink item "${relPath}"`,
            { operation: 'managedItems.deleteItem', addonId: manifest.id, categoryId: category.id }
          );
        }
        if (stat.isDirectory()) {
          return relPath;
        }
      } catch (err) {
        if (getErrCode(err) !== 'ENOENT') {
          throw err;
        }
      }
    }
    return null;
  }

  public async deleteItem(
    gameKey: string,
    addonId: string,
    categoryId: string,
    itemId: string
  ): Promise<DeleteManagedItemResult> {
    assertValidGameKey(gameKey);
    assertValidAddonId(addonId);

    const [gameRecord, installedEnvelope] = await Promise.all([
      this.gamePort.getGameRecord(gameKey),
      this.installedStore.load(),
    ]);
    const manifest = installedEnvelope.addons.find((a) => a.id === addonId)?.manifest;
    if (!manifest) {
      throw new AddonError('MANIFEST_INVALID', `Add-on "${addonId}" is not installed`, { addonId });
    }
    const category = manifest.itemsSchema?.find((c) => c.id === categoryId);
    if (!category) {
      throw new AddonError(
        'ADDON_CONFIG_INVALID',
        `Category "${categoryId}" not declared on add-on "${addonId}"`,
        { addonId, categoryId }
      );
    }

    if (
      !gameRecord ||
      typeof gameRecord.folderPath !== 'string' ||
      gameRecord.folderPath.trim().length === 0
    ) {
      return { deleted: false };
    }

    const gameDir = normalizeGameDirPath(gameRecord.folderPath.trim());
    const clearedSettingKey =
      category.kind === 'directory-pattern' ? category.selectableAs : undefined;
    const gameAddonCfg = Array.isArray(gameRecord.addons)
      ? gameRecord.addons.find((e) => e && e.addonId === addonId)
      : undefined;
    const clearedSettingValue =
      clearedSettingKey && gameAddonCfg?.settings?.[clearedSettingKey] === itemId
        ? itemId
        : undefined;
    const buildResult = (deleted: boolean): DeleteManagedItemResult => ({
      deleted,
      ...(clearedSettingKey && clearedSettingValue !== undefined
        ? { clearedSettingKey, clearedSettingValue }
        : {}),
    });

    const { aliasKeys, activeCheckKeys } = await this.resolveGroupForGame(gameKey, gameDir);

    return this.withSortedMutationLocks(aliasKeys, async () => {
      this.assertGroupUnlocked(aliasKeys, activeCheckKeys, {
        operation: 'managedItems.deleteItem',
        gameKey,
        addonId,
        categoryId,
        itemId,
      });

      if (category.kind === 'deployed-shims') {
        await this.lifecycleEngine.revertAddonDeployment(gameDir, addonId);
        return buildResult(true);
      }

      const rootReal = await this.resolveCategoryRootReal(category.root, gameDir, addonId);
      if (!rootReal) {
        return buildResult(false);
      }

      const parsedState = await this.lifecycleEngine.readGameAddonState(gameDir);
      const activeSwap =
        parsedState.kind === 'v2' ? parsedState.state.addons[addonId]?.activeSwap : undefined;
      const isActiveSwapItem =
        category.kind === 'directory-pattern' &&
        activeSwap !== undefined &&
        activeSwap.itemCategoryId === categoryId &&
        activeSwap.activeItemId === itemId;

      let targetRelPath: string | null;
      if (isActiveSwapItem && activeSwap) {
        await this.lifecycleEngine.revertAddonDeployment(gameDir, addonId);
        targetRelPath = activeSwap.activeItemRelPath;
      } else {
        targetRelPath = await this.resolveDormantRelPath(
          category,
          manifest,
          rootReal,
          gameDir,
          itemId
        );
      }

      if (!targetRelPath) {
        return buildResult(false);
      }

      const gameHash =
        category.kind === 'path' && category.root === 'addonDataDir'
          ? computeGameDirHash(gameDir, this.targetPlatform)
          : undefined;
      const isSharedAddonDataPath =
        category.kind === 'path' &&
        category.root === 'addonDataDir' &&
        gameHash !== undefined &&
        category.paths.some(
          (rawPath) =>
            rawPath.replaceAll('{{gameHash}}', gameHash) === targetRelPath &&
            !rawPath.includes('{{gameHash}}')
        );

      if (isSharedAddonDataPath && this.hasTaskForAddon?.(addonId)) {
        throw new AddonError(
          'TASK_GAME_ACTIVE_CONFLICT',
          'Cannot delete shared add-on data while a task for this add-on is running or queued',
          { operation: 'managedItems.deleteItem', gameKey, addonId, categoryId, itemId }
        );
      }

      // Identical pre-delete safety gate for both post-revert active and dormant branches.
      if (
        isReservedHostArtifact(targetRelPath, {
          backupSuffix: manifest.directorySwap?.backupSuffix,
          descriptorFile:
            category.kind === 'directory-pattern' ? category.descriptorFile : undefined,
        })
      ) {
        throw new AddonError(
          'PATH_CONTAINMENT_VIOLATION',
          `Refusing to delete reserved host artifact "${targetRelPath}"`,
          { operation: 'managedItems.deleteItem', addonId, categoryId, itemId }
        );
      }

      const targetPath = resolveCrossPlatformPath(rootReal, targetRelPath);
      if (!isStrictlyContained(rootReal, targetPath)) {
        throw new AddonError(
          'PATH_CONTAINMENT_VIOLATION',
          `Target "${targetRelPath}" escapes root directory`,
          { operation: 'managedItems.deleteItem', addonId, categoryId, itemId }
        );
      }

      await assertTargetContainment(this.fs, rootReal, targetPath, 'managedItems.deleteItem');

      let stat;
      try {
        stat = await this.fs.lstat(targetPath);
      } catch (err) {
        if (getErrCode(err) === 'ENOENT') {
          return buildResult(false);
        }
        throw err;
      }

      if (stat.isSymbolicLink() || (category.kind === 'directory-pattern' && !stat.isDirectory())) {
        throw new AddonError(
          'PATH_CONTAINMENT_VIOLATION',
          `Refusing to delete invalid or symlink target "${targetRelPath}"`,
          { operation: 'managedItems.deleteItem', addonId, categoryId, itemId }
        );
      }

      let targetReal: string;
      try {
        targetReal = toPosixPath(await this.fs.realpath(targetPath));
      } catch (err) {
        if (getErrCode(err) === 'ENOENT') {
          return buildResult(false);
        }
        throw err;
      }

      if (!isStrictlyContained(rootReal, targetReal)) {
        throw new AddonError(
          'PATH_CONTAINMENT_VIOLATION',
          `Resolved target "${targetRelPath}" escapes root directory`,
          { operation: 'managedItems.deleteItem', addonId, categoryId, itemId }
        );
      }

      if (isSharedAddonDataPath && this.hasTaskForAddon?.(addonId)) {
        throw new AddonError(
          'TASK_GAME_ACTIVE_CONFLICT',
          'Cannot delete shared add-on data while a task for this add-on is running or queued',
          { operation: 'managedItems.deleteItem', gameKey, addonId, categoryId, itemId }
        );
      }

      await this.fs.rm(targetReal, { recursive: true, force: true });
      return buildResult(true);
    });
  }

  public async cleanPersistedDeployment(gameKey: string, addonId: string): Promise<void> {
    assertValidGameKey(gameKey);
    assertValidAddonId(addonId);

    const gameRecord = await this.gamePort.getGameRecord(gameKey);
    if (
      !gameRecord ||
      typeof gameRecord.folderPath !== 'string' ||
      gameRecord.folderPath.trim().length === 0
    ) {
      return;
    }

    const gameDir = normalizeGameDirPath(gameRecord.folderPath.trim());
    const { aliasKeys, activeCheckKeys } = await this.resolveGroupForGame(gameKey, gameDir);

    await this.withSortedMutationLocks(aliasKeys, async () => {
      this.assertGroupUnlocked(aliasKeys, activeCheckKeys, {
        operation: 'managedItems.cleanPersistedDeployment',
        gameKey,
        addonId,
      });
      await this.lifecycleEngine.revertAddonDeployment(gameDir, addonId);
    });
  }

  public async revertAllPersistedForAddon(addonId: string): Promise<void> {
    assertValidAddonId(addonId);

    if (this.gamePort.listAllGameFolderEntries) {
      const entries = await this.gamePort.listAllGameFolderEntries();
      const groups = new Map<
        string,
        {
          readonly folderPath: string;
          readonly aliasSet: Set<string>;
          readonly activeSet: Set<string>;
        }
      >();

      for (const entry of entries) {
        if (typeof entry?.folderPath !== 'string' || entry.folderPath.trim().length === 0) {
          continue;
        }
        const canonical = buildCanonicalFolderKey(entry.folderPath, this.targetPlatform);
        let group = groups.get(canonical);
        if (!group) {
          group = {
            folderPath: normalizeGameDirPath(entry.folderPath.trim()),
            aliasSet: new Set<string>(),
            activeSet: new Set<string>(),
          };
          groups.set(canonical, group);
        }
        if (typeof entry.gameKey === 'string' && entry.gameKey.length > 0) {
          group.aliasSet.add(entry.gameKey);
          group.activeSet.add(entry.gameKey);
        }
        if (typeof entry.logicalGameId === 'string' && entry.logicalGameId.length > 0) {
          group.activeSet.add(entry.logicalGameId);
        }
      }

      for (const group of groups.values()) {
        const aliasKeys = [...group.aliasSet].sort();
        const activeCheckKeys = [...group.activeSet].sort();

        // Check outside catch-and-continue so onBeforeUninstall aborts cleanly.
        this.assertGroupUnlocked(aliasKeys, activeCheckKeys, {
          operation: 'managedItems.revertAllPersistedForAddon',
          addonId,
        });

        await this.withSortedMutationLocks(aliasKeys, async () => {
          this.assertGroupUnlocked(aliasKeys, activeCheckKeys, {
            operation: 'managedItems.revertAllPersistedForAddon',
            addonId,
          });
          try {
            await this.lifecycleEngine.revertAddonDeployment(group.folderPath, addonId);
          } catch (err) {
            if (isAddonError(err) && err.code === 'TASK_GAME_ACTIVE_CONFLICT') {
              throw err;
            }
            const code = getErrCode(err);
            if (code === 'ENOENT' || code === 'ENOTDIR') {
              safeLog(this.logger, 'debug', 'Skipping missing/unmounted game folder during uninstall revert', () => ({
                operation: 'managedItems.revertAllSkipMissing',
                addonId,
                code,
              }));
              return;
            }
            safeLog(this.logger, 'warn', 'Failed reverting persisted add-on deployment during uninstall sweep', () => ({
              operation: 'managedItems.revertAllError',
              addonId,
              error: err instanceof Error ? err.message : String(err),
            }));
          }
        });
      }
      return;
    }

    const folderPaths = await this.gamePort.listAllGameFolderPaths();
    const seen = new Set<string>();
    for (const rawPath of folderPaths) {
      if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
        continue;
      }
      const canonical = buildCanonicalFolderKey(rawPath, this.targetPlatform);
      if (seen.has(canonical)) {
        continue;
      }
      seen.add(canonical);
      const gameDir = normalizeGameDirPath(rawPath.trim());
      try {
        await this.lifecycleEngine.revertAddonDeployment(gameDir, addonId);
      } catch (err) {
        const code = getErrCode(err);
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          safeLog(this.logger, 'debug', 'Skipping missing/unmounted game folder during uninstall revert', () => ({
            operation: 'managedItems.revertAllSkipMissing',
            addonId,
            code,
          }));
          continue;
        }
        safeLog(this.logger, 'warn', 'Failed reverting persisted add-on deployment during uninstall sweep', () => ({
          operation: 'managedItems.revertAllError',
          addonId,
          error: err instanceof Error ? err.message : String(err),
        }));
      }
    }
  }
}
