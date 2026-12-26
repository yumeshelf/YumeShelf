import { isPlainObject, isSafeRecordKey } from '../identity/object-guards.js';
import { safeLog, type LibraryLogger } from '../logger.js';
import {
  createSerializedQueue,
  readJsonWithBackupRecovery,
  writeAtomicJsonWithBackup,
} from '../storage/atomic-json-store.js';
import { deepFreeze } from '../storage/deep-freeze.js';
import type { ILibraryFileSystem, LibraryFileStat } from '../vfs.js';
import {
  CATEGORY_STATE_VERSION,
  DEFAULT_MAX_CATEGORY_DEPTH,
  createCategoryId,
  flattenTree,
  normalizeCategoryId,
  normalizeCategoryName,
  normalizeCategoryState,
  pruneAssignments,
  removeCategorySubtree,
  type CategoryAssignments,
  type CategoryNode,
  type CategoryState,
  type CategoryTree,
} from './tree-utils.js';

export interface FileStatFingerprint {
  readonly size: number;
  readonly mtimeMs: number;
  readonly ino?: number;
}

export interface CategoryStoreOptions {
  readonly fs: ILibraryFileSystem;
  readonly stateFile: string;
  readonly retryCount?: number;
  readonly retryDelayMs?: number;
  readonly maxDepth?: number;
  readonly logger?: LibraryLogger;
}

export interface CategoryServiceResult {
  ok: boolean;
  categoryIds?: string[];
  reason?: string;
}

export interface CreateCategoryResult {
  ok: boolean;
  category?: CategoryNode;
  tree?: CategoryTree;
  reason?: string;
}

export interface RenameCategoryResult {
  ok: boolean;
  tree?: CategoryTree;
  reason?: string;
}

export interface DeleteCategoryResult {
  ok: boolean;
  tree?: CategoryTree;
  removedIds?: string[];
  reason?: string;
}

type CategoryStoreLifecycle =
  | { readonly status: 'unloaded' }
  | {
      readonly status: 'ready';
      readonly state: Readonly<CategoryState>;
      readonly fingerprint: FileStatFingerprint | null;
      readonly categoryIds: ReadonlySet<string>;
    }
  | {
      readonly status: 'degraded';
      readonly fallback: Readonly<CategoryState>;
    };

const EMPTY_CATEGORY_IDS: ReadonlySet<string> = new Set<string>();
const EMPTY_FROZEN_STATE: Readonly<CategoryState> = deepFreeze({
  version: CATEGORY_STATE_VERSION,
  tree: [],
  assignments: {},
});

function extractFingerprint(stat: LibraryFileStat | null | undefined): FileStatFingerprint | null {
  if (
    stat &&
    typeof stat.size === 'number' &&
    stat.size > 0 &&
    typeof stat.mtimeMs === 'number'
  ) {
    return typeof stat.ino === 'number'
      ? { size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino }
      : { size: stat.size, mtimeMs: stat.mtimeMs };
  }
  return null;
}

function fingerprintsMatch(
  cached: FileStatFingerprint,
  current: LibraryFileStat | null | undefined
): boolean {
  if (
    !current ||
    typeof current.size !== 'number' ||
    current.size <= 0 ||
    typeof current.mtimeMs !== 'number'
  ) {
    return false;
  }
  if (cached.size !== current.size || cached.mtimeMs !== current.mtimeMs) {
    return false;
  }
  if (typeof current.ino === 'number' && cached.ino !== current.ino) {
    return false;
  }
  return true;
}

export class CategoryStore {
  private readonly fs: ILibraryFileSystem;
  private readonly stateFile: string;
  private readonly retryCount?: number;
  private readonly retryDelayMs?: number;
  private readonly maxDepth: number;
  private readonly logger?: LibraryLogger;
  private readonly serializedQueue = createSerializedQueue();

  private lifecycle: CategoryStoreLifecycle = { status: 'unloaded' };
  private hasLoadedPersistentState = false;
  private commitEpoch = 0;

  constructor(options: CategoryStoreOptions) {
    this.fs = options.fs;
    this.stateFile = options.stateFile;
    this.retryCount = options.retryCount;
    this.retryDelayMs = options.retryDelayMs;
    this.maxDepth = options.maxDepth ?? DEFAULT_MAX_CATEGORY_DEPTH;
    this.logger = options.logger;
  }

  private get traversalOptions(): { readonly maxDepth: number; readonly logger?: LibraryLogger } {
    return {
      maxDepth: this.maxDepth,
      ...(this.logger ? { logger: this.logger } : {}),
    };
  }

  private resolveConcurrentState(fallbackState: Readonly<CategoryState>): Readonly<CategoryState> {
    switch (this.lifecycle.status) {
      case 'ready':
        return this.lifecycle.state;
      case 'degraded':
        return this.lifecycle.fallback;
      case 'unloaded':
        return fallbackState;
    }
  }

  private getActiveCategoryIds(): ReadonlySet<string> {
    if (this.lifecycle.status === 'ready') {
      return this.lifecycle.categoryIds;
    }
    if (this.lifecycle.status === 'degraded') {
      return new Set(
        flattenTree(this.lifecycle.fallback.tree, new Map(), this.traversalOptions).keys()
      );
    }
    return EMPTY_CATEGORY_IDS;
  }

  private buildReadonlyFallback(): Readonly<CategoryState> {
    switch (this.lifecycle.status) {
      case 'ready':
        return this.lifecycle.state;
      case 'degraded':
        return this.lifecycle.fallback;
      case 'unloaded':
        return EMPTY_FROZEN_STATE;
    }
  }

  isDegraded(): boolean {
    return this.lifecycle.status === 'degraded';
  }

  async loadCategoryState(): Promise<Readonly<CategoryState>> {
    if (!this.stateFile) {
      return this.buildReadonlyFallback();
    }

    if (
      this.lifecycle.status === 'ready' &&
      this.lifecycle.fingerprint !== null &&
      typeof this.fs.stat === 'function'
    ) {
      const stat = await this.fs.stat(this.stateFile).catch(() => null);
      if (fingerprintsMatch(this.lifecycle.fingerprint, stat)) {
        return this.lifecycle.state;
      }
    }

    const entryEpoch = this.commitEpoch;
    const preStat =
      typeof this.fs.stat === 'function'
        ? await this.fs.stat(this.stateFile).catch(() => null)
        : null;

    const recovery = await readJsonWithBackupRecovery<Record<string, unknown>>(this.stateFile, {
      fs: this.fs,
      retryCount: this.retryCount,
      retryDelayMs: this.retryDelayMs,
      hasLoadedBefore: this.hasLoadedPersistentState,
      validate: isPlainObject,
      logger: this.logger,
    });

    if (recovery.status === 'cold-start') {
      if (this.commitEpoch !== entryEpoch) {
        return this.resolveConcurrentState(EMPTY_FROZEN_STATE);
      }
      this.lifecycle = { status: 'unloaded' };
      return EMPTY_FROZEN_STATE;
    }

    if (recovery.status === 'degraded') {
      if (this.commitEpoch !== entryEpoch) {
        return this.resolveConcurrentState(this.buildReadonlyFallback());
      }
      const fallback = this.buildReadonlyFallback();
      this.commitEpoch++;
      this.lifecycle = { status: 'degraded', fallback };
      safeLog(
        this.logger,
        'error',
        '[CATEGORY_STATE] Storage load failed, entering degraded state:',
        () => ({
          stateFile: this.stateFile,
          reason: recovery.reason,
          error: recovery.error,
          backupError: recovery.backupError,
        })
      );
      return fallback;
    }

    const normalized = normalizeCategoryState(recovery.data, this.traversalOptions);
    const frozen = deepFreeze(normalized);
    const categoryIds: ReadonlySet<string> = new Set(
      flattenTree(normalized.tree, new Map(), this.traversalOptions).keys()
    );
    const nextFingerprint = recovery.status === 'ok' ? extractFingerprint(preStat) : null;

    if (this.commitEpoch !== entryEpoch) {
      return this.resolveConcurrentState(frozen);
    }

    if (recovery.status === 'restored') {
      safeLog(
        this.logger,
        'warn',
        '[CATEGORY_STATE][BACKUP_RESTORED] Recovered category state from rolling .bak snapshot:',
        () => ({ stateFile: this.stateFile })
      );
    }

    this.hasLoadedPersistentState = true;
    this.lifecycle = {
      status: 'ready',
      state: frozen,
      fingerprint: nextFingerprint,
      categoryIds,
    };
    return frozen;
  }

  private async persistCategoryStateDirectly(nextState: CategoryState): Promise<Readonly<CategoryState>> {
    if (this.isDegraded()) {
      safeLog(
        this.logger,
        'warn',
        '[CATEGORY_STATE] Persistence aborted: category state is in DEGRADED state.',
        () => ({ stateFile: this.stateFile })
      );
      return this.lifecycle.status === 'degraded'
        ? this.lifecycle.fallback
        : deepFreeze(normalizeCategoryState(nextState, this.traversalOptions));
    }

    const cloned = structuredClone(nextState);
    const normalized = normalizeCategoryState(cloned, this.traversalOptions);

    if (this.stateFile) {
      await writeAtomicJsonWithBackup(this.stateFile, normalized, {
        fs: this.fs,
        retryCount: this.retryCount,
        retryDelayMs: this.retryDelayMs,
        logger: this.logger,
      });
      const postStat =
        typeof this.fs.stat === 'function'
          ? await this.fs.stat(this.stateFile).catch(() => null)
          : null;
      const fingerprint = extractFingerprint(postStat);
      const frozen = deepFreeze(normalized);
      const categoryIds: ReadonlySet<string> = new Set(
        flattenTree(normalized.tree, new Map(), this.traversalOptions).keys()
      );
      this.commitEpoch++;
      this.hasLoadedPersistentState = true;
      this.lifecycle = {
        status: 'ready',
        state: frozen,
        fingerprint,
        categoryIds,
      };
      return frozen;
    }

    const frozen = deepFreeze(normalized);
    const categoryIds: ReadonlySet<string> = new Set(
      flattenTree(normalized.tree, new Map(), this.traversalOptions).keys()
    );
    this.commitEpoch++;
    this.lifecycle = {
      status: 'ready',
      state: frozen,
      fingerprint: null,
      categoryIds,
    };
    return frozen;
  }

  async saveCategoryState(nextState: CategoryState): Promise<Readonly<CategoryState>> {
    return this.serializedQueue(() => this.persistCategoryStateDirectly(nextState));
  }

  async getCategoryTree(): Promise<Readonly<CategoryTree>> {
    return (await this.loadCategoryState()).tree;
  }

  async getAssignmentsForGameId(gameId: string): Promise<string[]> {
    const normalizedGameId = String(gameId ?? '').trim();
    if (!isSafeRecordKey(normalizedGameId)) {
      return [];
    }
    const state = await this.loadCategoryState();
    return Object.hasOwn(state.assignments, normalizedGameId)
      ? [...state.assignments[normalizedGameId]]
      : [];
  }

  private async createCategoryInternal({
    parentId = null,
    name,
  }: {
    parentId?: string | null;
    name: string;
  }): Promise<CreateCategoryResult> {
    if (this.isDegraded()) {
      return { ok: false, reason: 'degraded-state' };
    }
    const normalizedName = normalizeCategoryName(name);
    if (!normalizedName) {
      return { ok: false, reason: 'invalid-name' };
    }
    const state = await this.loadCategoryState();
    if (this.isDegraded()) {
      return { ok: false, reason: 'degraded-state' };
    }
    const nextNode: CategoryNode = {
      id: createCategoryId(),
      name: normalizedName,
      children: [],
    };
    const parentKey = normalizeCategoryId(parentId);
    if (!parentKey) {
      const nextState: CategoryState = {
        version: state.version,
        tree: [...state.tree, nextNode],
        assignments: state.assignments,
      };
      const persisted = await this.persistCategoryStateDirectly(nextState);
      return { ok: true, category: nextNode, tree: persisted.tree as CategoryTree };
    }

    let inserted = false;
    let hitMaxDepth = false;
    const maxDepth = this.maxDepth;
    const activeStack = new Set<object>();

    const append = (nodes: unknown, depth: number): CategoryNode[] => {
      if (!Array.isArray(nodes) || nodes.length === 0) return [];
      if (depth > maxDepth) {
        hitMaxDepth = true;
        return [];
      }
      const nextNodes: CategoryNode[] = [];
      for (const rawNode of nodes) {
        if (!isPlainObject(rawNode)) continue;
        const node = rawNode as unknown as CategoryNode;
        if (activeStack.has(node)) {
          safeLog(this.logger, 'warn', '[CATEGORY_TREE] Cycle detected during createCategory', () => ({
            reason: 'cycle-detected',
          }));
          continue;
        }
        const children = Array.isArray(node.children) ? node.children : [];
        if (node.id === parentKey) {
          if (depth >= maxDepth) {
            hitMaxDepth = true;
            nextNodes.push({ ...node, children: [...children] });
            continue;
          }
          inserted = true;
          nextNodes.push({
            ...node,
            children: [...children, nextNode],
          });
          continue;
        }
        try {
          activeStack.add(node);
          nextNodes.push({
            ...node,
            children: append(children, depth + 1),
          });
        } finally {
          activeStack.delete(node);
        }
      }
      return nextNodes;
    };

    const nextTree = append(state.tree, 0);
    if (!inserted) {
      return { ok: false, reason: hitMaxDepth ? 'max-depth-exceeded' : 'parent-not-found' };
    }
    const nextState: CategoryState = {
      version: state.version,
      tree: nextTree,
      assignments: state.assignments,
    };
    const persisted = await this.persistCategoryStateDirectly(nextState);
    return { ok: true, category: nextNode, tree: persisted.tree as CategoryTree };
  }

  async createCategory(options: {
    parentId?: string | null;
    name: string;
  }): Promise<CreateCategoryResult> {
    return this.serializedQueue(() => this.createCategoryInternal(options));
  }

  private async renameCategoryInternal(
    categoryId: string,
    name: string
  ): Promise<RenameCategoryResult> {
    if (this.isDegraded()) {
      return { ok: false, reason: 'degraded-state' };
    }
    const normalizedId = normalizeCategoryId(categoryId);
    const normalizedName = normalizeCategoryName(name);
    if (!normalizedId || !normalizedName) {
      return { ok: false, reason: 'invalid-input' };
    }
    const state = await this.loadCategoryState();
    if (this.isDegraded()) {
      return { ok: false, reason: 'degraded-state' };
    }

    let renamed = false;
    let hitMaxDepth = false;
    const maxDepth = this.maxDepth;
    const activeStack = new Set<object>();

    const rename = (nodes: unknown, depth: number): CategoryNode[] => {
      if (!Array.isArray(nodes) || nodes.length === 0) return [];
      if (depth > maxDepth) {
        hitMaxDepth = true;
        return [];
      }
      const nextNodes: CategoryNode[] = [];
      for (const rawNode of nodes) {
        if (!isPlainObject(rawNode)) continue;
        const node = rawNode as unknown as CategoryNode;
        if (activeStack.has(node)) {
          safeLog(this.logger, 'warn', '[CATEGORY_TREE] Cycle detected during renameCategory', () => ({
            reason: 'cycle-detected',
          }));
          continue;
        }
        const children = Array.isArray(node.children) ? node.children : [];
        if (node.id === normalizedId) {
          renamed = true;
          nextNodes.push({ ...node, name: normalizedName, children: [...children] });
          continue;
        }
        try {
          activeStack.add(node);
          nextNodes.push({
            ...node,
            children: rename(children, depth + 1),
          });
        } finally {
          activeStack.delete(node);
        }
      }
      return nextNodes;
    };

    const nextTree = rename(state.tree, 0);
    if (!renamed) {
      return { ok: false, reason: hitMaxDepth ? 'max-depth-exceeded' : 'not-found' };
    }
    const nextState: CategoryState = {
      version: state.version,
      tree: nextTree,
      assignments: state.assignments,
    };
    const persisted = await this.persistCategoryStateDirectly(nextState);
    return { ok: true, tree: persisted.tree as CategoryTree };
  }

  async renameCategory(categoryId: string, name: string): Promise<RenameCategoryResult> {
    return this.serializedQueue(() => this.renameCategoryInternal(categoryId, name));
  }

  private async deleteCategoryInternal(categoryId: string): Promise<DeleteCategoryResult> {
    if (this.isDegraded()) {
      return { ok: false, reason: 'degraded-state' };
    }
    const normalizedId = normalizeCategoryId(categoryId);
    if (!normalizedId) {
      return { ok: false, reason: 'invalid-id' };
    }
    const state = await this.loadCategoryState();
    if (this.isDegraded()) {
      return { ok: false, reason: 'degraded-state' };
    }
    const { removedIds, tree } = removeCategorySubtree(
      state.tree,
      normalizedId,
      this.traversalOptions
    );
    if (removedIds.size === 0) {
      return { ok: false, reason: 'not-found' };
    }
    const nextState: CategoryState = {
      version: state.version,
      tree,
      assignments: pruneAssignments(state.assignments, removedIds),
    };
    const persisted = await this.persistCategoryStateDirectly(nextState);
    return {
      ok: true,
      tree: persisted.tree as CategoryTree,
      removedIds: [...removedIds],
    };
  }

  async deleteCategory(categoryId: string): Promise<DeleteCategoryResult> {
    return this.serializedQueue(() => this.deleteCategoryInternal(categoryId));
  }

  private async assignGameToCategoryInternal(
    gameId: string,
    categoryId: string
  ): Promise<CategoryServiceResult> {
    if (this.isDegraded()) {
      return { ok: false, reason: 'degraded-state' };
    }
    const normalizedGameId = String(gameId ?? '').trim();
    const normalizedCategoryId = normalizeCategoryId(categoryId);
    if (!isSafeRecordKey(normalizedGameId) || !normalizedCategoryId) {
      return { ok: false, reason: 'invalid-input' };
    }
    const state = await this.loadCategoryState();
    if (this.isDegraded()) {
      return { ok: false, reason: 'degraded-state' };
    }
    const categoryIds = this.getActiveCategoryIds();
    if (!categoryIds.has(normalizedCategoryId)) {
      return { ok: false, reason: 'category-not-found' };
    }
    const existing = Object.hasOwn(state.assignments, normalizedGameId)
      ? state.assignments[normalizedGameId]
      : [];
    const nextIds = [...new Set([...existing, normalizedCategoryId])];
    const nextAssignments: CategoryAssignments = {
      ...state.assignments,
      [normalizedGameId]: nextIds,
    };
    await this.persistCategoryStateDirectly({
      version: state.version,
      tree: state.tree,
      assignments: nextAssignments,
    });
    return { ok: true, categoryIds: [...nextIds] };
  }

  async assignGameToCategory(
    gameId: string,
    categoryId: string
  ): Promise<CategoryServiceResult> {
    return this.serializedQueue(() => this.assignGameToCategoryInternal(gameId, categoryId));
  }

  private async assignGameCategoriesInternal(
    gameId: string,
    categoryIds: string[]
  ): Promise<CategoryServiceResult> {
    if (this.isDegraded()) {
      return { ok: false, reason: 'degraded-state' };
    }
    const normalizedGameId = String(gameId ?? '').trim();
    if (!isSafeRecordKey(normalizedGameId)) {
      return { ok: false, reason: 'invalid-game-id' };
    }
    const state = await this.loadCategoryState();
    if (this.isDegraded()) {
      return { ok: false, reason: 'degraded-state' };
    }
    const validCategoryIds = this.getActiveCategoryIds();
    const nextIds = [
      ...new Set(
        (Array.isArray(categoryIds) ? categoryIds : [])
          .map((entry) => normalizeCategoryId(entry))
          .filter((entry): entry is string => entry !== null && validCategoryIds.has(entry))
      ),
    ];
    const nextAssignments: CategoryAssignments = { ...state.assignments };
    if (nextIds.length > 0) {
      nextAssignments[normalizedGameId] = nextIds;
    } else {
      delete nextAssignments[normalizedGameId];
    }
    await this.persistCategoryStateDirectly({
      version: state.version,
      tree: state.tree,
      assignments: nextAssignments,
    });
    return { ok: true, categoryIds: [...nextIds] };
  }

  async assignGameCategories(
    gameId: string,
    categoryIds: string[]
  ): Promise<CategoryServiceResult> {
    return this.serializedQueue(() => this.assignGameCategoriesInternal(gameId, categoryIds));
  }

  private async removeGameFromCategoryInternal(
    gameId: string,
    categoryId: string
  ): Promise<CategoryServiceResult> {
    if (this.isDegraded()) {
      return { ok: false, reason: 'degraded-state' };
    }
    const normalizedGameId = String(gameId ?? '').trim();
    const normalizedCategoryId = normalizeCategoryId(categoryId);
    if (!isSafeRecordKey(normalizedGameId) || !normalizedCategoryId) {
      return { ok: false, reason: 'invalid-input' };
    }
    const state = await this.loadCategoryState();
    if (this.isDegraded()) {
      return { ok: false, reason: 'degraded-state' };
    }
    const existing = Object.hasOwn(state.assignments, normalizedGameId)
      ? state.assignments[normalizedGameId]
      : [];
    const nextIds = existing.filter((id) => id !== normalizedCategoryId);
    const nextAssignments: CategoryAssignments = { ...state.assignments };
    if (nextIds.length > 0) {
      nextAssignments[normalizedGameId] = nextIds;
    } else {
      delete nextAssignments[normalizedGameId];
    }
    await this.persistCategoryStateDirectly({
      version: state.version,
      tree: state.tree,
      assignments: nextAssignments,
    });
    return { ok: true, categoryIds: [...nextIds] };
  }

  async removeGameFromCategory(
    gameId: string,
    categoryId: string
  ): Promise<CategoryServiceResult> {
    return this.serializedQueue(() => this.removeGameFromCategoryInternal(gameId, categoryId));
  }
}
