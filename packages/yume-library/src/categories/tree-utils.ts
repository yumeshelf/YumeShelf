import { isPlainObject, isSafeRecordKey } from '../identity/object-guards.js';
import { safeLog, type LibraryLogger } from '../logger.js';

export const CATEGORY_STATE_VERSION = 1;
export const DEFAULT_MAX_CATEGORY_DEPTH = 64;

export interface CategoryNode {
  id: string;
  name: string;
  children: CategoryNode[];
}

export type CategoryTree = CategoryNode[];

export interface CategoryAssignments {
  [gameId: string]: string[];
}

export interface CategoryState {
  version: number;
  tree: CategoryTree;
  assignments: CategoryAssignments;
}

export interface TreeTraversalOptions {
  readonly maxDepth?: number;
  readonly logger?: LibraryLogger;
}

export interface RemoveCategorySubtreeResult {
  removedIds: Set<string>;
  tree: CategoryTree;
}

export function normalizeCategoryId(value: unknown): string | null {
  const normalized = String(value ?? '').trim();
  return normalized || null;
}

export function normalizeCategoryName(value: unknown): string {
  return String(value ?? '').trim();
}

export function createCategoryId(): string {
  const g = globalThis as { crypto?: { randomUUID?: () => string } };
  if (typeof g.crypto?.randomUUID === 'function') {
    return `cat_${g.crypto.randomUUID().replaceAll('-', '')}`;
  }
  return `cat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function flattenTree(
  tree: CategoryTree,
  bucket: Map<string, CategoryNode> = new Map(),
  options?: TreeTraversalOptions
): Map<string, CategoryNode> {
  const maxDepth = options?.maxDepth ?? DEFAULT_MAX_CATEGORY_DEPTH;
  const logger = options?.logger;
  const activeStack = new Set<object>();

  function visit(nodes: unknown, depth: number): void {
    if (!Array.isArray(nodes)) return;
    if (depth > maxDepth) {
      safeLog(logger, 'warn', '[CATEGORY_TREE] Max depth exceeded during flattenTree', () => ({
        reason: 'max-depth-exceeded',
        maxDepth,
      }));
      return;
    }

    for (const rawNode of nodes) {
      if (!isPlainObject(rawNode)) continue;
      const node = rawNode as unknown as CategoryNode;
      if (activeStack.has(node)) {
        safeLog(logger, 'warn', '[CATEGORY_TREE] Cycle detected during flattenTree', () => ({
          reason: 'cycle-detected',
        }));
        continue;
      }
      if (!node.id) continue;
      bucket.set(node.id, node);
      try {
        activeStack.add(node);
        const children = Array.isArray(node.children) ? node.children : [];
        visit(children, depth + 1);
      } finally {
        activeStack.delete(node);
      }
    }
  }

  visit(tree, 0);
  return bucket;
}

export function normalizeTree(tree: unknown, options?: TreeTraversalOptions): CategoryTree {
  if (!Array.isArray(tree)) return [];
  const maxDepth = options?.maxDepth ?? DEFAULT_MAX_CATEGORY_DEPTH;
  const logger = options?.logger;
  const seen = new Set<string>();
  const activeStack = new Set<object>();

  function normalizeNode(node: unknown, depth: number): CategoryNode | null {
    if (!isPlainObject(node)) return null;
    if (activeStack.has(node)) {
      safeLog(logger, 'warn', '[CATEGORY_TREE] Cycle detected during normalizeTree', () => ({
        reason: 'cycle-detected',
      }));
      return null;
    }
    const id = normalizeCategoryId(node.id);
    const name = normalizeCategoryName(node.name);
    if (!id || !name || seen.has(id)) return null;
    seen.add(id);
    try {
      activeStack.add(node);
      return {
        id,
        name,
        children: normalizeTreeNodes(node.children, depth + 1),
      };
    } finally {
      activeStack.delete(node);
    }
  }

  function normalizeTreeNodes(nodes: unknown, depth: number): CategoryNode[] {
    if (!Array.isArray(nodes)) return [];
    if (depth > maxDepth) {
      safeLog(logger, 'warn', '[CATEGORY_TREE] Max depth exceeded during normalizeTree', () => ({
        reason: 'max-depth-exceeded',
        maxDepth,
      }));
      return [];
    }
    const normalized: CategoryNode[] = [];
    for (const rawNode of nodes) {
      const next = normalizeNode(rawNode, depth);
      if (next !== null) {
        normalized.push(next);
      }
    }
    return normalized;
  }

  return normalizeTreeNodes(tree, 0);
}

export function normalizeAssignments(
  assignments: unknown,
  tree: CategoryTree,
  options?: TreeTraversalOptions
): CategoryAssignments {
  const categoryIds = new Set<string>(flattenTree(tree, new Map(), options).keys());
  if (!isPlainObject(assignments)) return {};
  const normalized: CategoryAssignments = {};

  for (const [gameId, value] of Object.entries(assignments)) {
    const normalizedGameId = String(gameId ?? '').trim();
    if (!isSafeRecordKey(normalizedGameId) || !Array.isArray(value)) continue;
    const nextIds = [
      ...new Set(
        value
          .map((entry) => normalizeCategoryId(entry))
          .filter((entry): entry is string => entry !== null && categoryIds.has(entry))
      ),
    ];
    if (nextIds.length > 0) {
      normalized[normalizedGameId] = nextIds;
    }
  }

  return normalized;
}

export function normalizeCategoryState(
  rawState: unknown,
  options?: TreeTraversalOptions
): CategoryState {
  const record = isPlainObject(rawState) ? rawState : undefined;
  const tree = normalizeTree(record?.tree, options);
  return {
    version: CATEGORY_STATE_VERSION,
    tree,
    assignments: normalizeAssignments(record?.assignments, tree, options),
  };
}

export function removeCategorySubtree(
  tree: CategoryTree,
  categoryId: string,
  options?: TreeTraversalOptions
): RemoveCategorySubtreeResult {
  const maxDepth = options?.maxDepth ?? DEFAULT_MAX_CATEGORY_DEPTH;
  const logger = options?.logger;
  const removedIds = new Set<string>();
  const activeStack = new Set<object>();

  function collectIds(node: CategoryNode, depth: number): void {
    if (depth > maxDepth) {
      safeLog(logger, 'warn', '[CATEGORY_TREE] Max depth exceeded during removeCategorySubtree', () => ({
        reason: 'max-depth-exceeded',
        maxDepth,
      }));
      return;
    }
    if (activeStack.has(node)) {
      safeLog(logger, 'warn', '[CATEGORY_TREE] Cycle detected during removeCategorySubtree', () => ({
        reason: 'cycle-detected',
      }));
      return;
    }
    if (node.id) {
      removedIds.add(node.id);
    }
    try {
      activeStack.add(node);
      const children = Array.isArray(node.children) ? node.children : [];
      for (const child of children) {
        if (isPlainObject(child)) {
          collectIds(child as unknown as CategoryNode, depth + 1);
        }
      }
    } finally {
      activeStack.delete(node);
    }
  }

  function walk(nodes: unknown, depth: number): CategoryNode[] {
    if (!Array.isArray(nodes)) return [];
    if (depth > maxDepth) {
      safeLog(logger, 'warn', '[CATEGORY_TREE] Max depth exceeded during removeCategorySubtree', () => ({
        reason: 'max-depth-exceeded',
        maxDepth,
      }));
      return [];
    }
    const nextNodes: CategoryNode[] = [];
    for (const rawNode of nodes) {
      if (!isPlainObject(rawNode)) continue;
      const node = rawNode as unknown as CategoryNode;
      if (activeStack.has(node)) {
        safeLog(logger, 'warn', '[CATEGORY_TREE] Cycle detected during removeCategorySubtree', () => ({
          reason: 'cycle-detected',
        }));
        continue;
      }
      if (node.id === categoryId) {
        collectIds(node, depth);
        continue;
      }
      try {
        activeStack.add(node);
        const children = Array.isArray(node.children) ? node.children : [];
        nextNodes.push({
          ...node,
          children: walk(children, depth + 1),
        });
      } finally {
        activeStack.delete(node);
      }
    }
    return nextNodes;
  }

  return {
    removedIds,
    tree: walk(tree, 0),
  };
}

export function pruneAssignments(
  assignments: CategoryAssignments,
  removedIds: Set<string>
): CategoryAssignments {
  const nextAssignments: CategoryAssignments = {};
  if (!isPlainObject(assignments)) return nextAssignments;
  for (const [gameId, categoryIds] of Object.entries(assignments)) {
    if (!isSafeRecordKey(gameId) || !Array.isArray(categoryIds)) continue;
    const keptIds = categoryIds.filter((id) => !removedIds.has(id));
    if (keptIds.length > 0) {
      nextAssignments[gameId] = keptIds;
    }
  }
  return nextAssignments;
}
