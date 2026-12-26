import {
  CategoryStore,
  type CategoryAssignments,
  type CategoryNode,
  type CategoryServiceResult,
  type CategoryState,
  type CategoryTree,
  type CreateCategoryResult,
  type DeleteCategoryResult,
  type RenameCategoryResult,
} from '@yumeshelf/library';
import {
  createNodeLibraryFileSystem,
  type NodeLibraryFsPromisesLike,
} from '@yumeshelf/library/node';
import { createSanitizedLibraryHostLogger } from '../core/library-host-logger';
import { resilientRename } from '../core/resilient-rename';

export type CategoryStateFs = NodeLibraryFsPromisesLike;

export type {
  CategoryAssignments,
  CategoryNode,
  CategoryState,
  CategoryTree,
};

export interface CategoryStateOptions {
  fs?: CategoryStateFs | null;
  stateFile: string;
  retryCount?: number;
  retryDelayMs?: number;
}

export interface CategoryStateService {
  assignGameCategories(gameId: string, categoryIds: string[]): Promise<CategoryServiceResult>;
  assignGameToCategory(gameId: string, categoryId: string): Promise<CategoryServiceResult>;
  createCategory(options: { parentId?: string | null; name: string }): Promise<CreateCategoryResult>;
  deleteCategory(categoryId: string): Promise<DeleteCategoryResult>;
  getAssignmentsForGameId(gameId: string): Promise<string[]>;
  getCategoryTree(): Promise<Readonly<CategoryTree>>;
  loadCategoryState(): Promise<Readonly<CategoryState>>;
  removeGameFromCategory(gameId: string, categoryId: string): Promise<CategoryServiceResult>;
  renameCategory(categoryId: string, name: string): Promise<RenameCategoryResult>;
  saveCategoryState(nextState: CategoryState): Promise<Readonly<CategoryState>>;
  isDegraded(): boolean;
}

export function createCategoryState({
  fs,
  stateFile,
  retryCount,
  retryDelayMs,
}: CategoryStateOptions): CategoryStateService {
  const fsAdapter = createNodeLibraryFileSystem(fs ?? null, (src, dest) =>
    resilientRename(src, dest)
  );
  const store = new CategoryStore({
    fs: fsAdapter,
    stateFile,
    retryCount,
    retryDelayMs,
    logger: createSanitizedLibraryHostLogger(),
  });

  return {
    assignGameCategories: (gameId, categoryIds) =>
      store.assignGameCategories(gameId, categoryIds),
    assignGameToCategory: (gameId, categoryId) =>
      store.assignGameToCategory(gameId, categoryId),
    createCategory: (options) => store.createCategory(options),
    deleteCategory: (categoryId) => store.deleteCategory(categoryId),
    getAssignmentsForGameId: (gameId) => store.getAssignmentsForGameId(gameId),
    getCategoryTree: () => store.getCategoryTree(),
    loadCategoryState: () => store.loadCategoryState(),
    removeGameFromCategory: (gameId, categoryId) =>
      store.removeGameFromCategory(gameId, categoryId),
    renameCategory: (categoryId, name) => store.renameCategory(categoryId, name),
    saveCategoryState: (nextState) => store.saveCategoryState(nextState),
    isDegraded: () => store.isDegraded(),
  };
}
