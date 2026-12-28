import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { sanitizeUserPaths } from '../../../shared/path-sanitizer';
import type { ElectronAPI } from '../../../shared/types/ipc';
import {
  flattenCategoryTree,
  type CategoryNode,
  type FlattenedCategoryItem,
} from '../../domain/category-tree';
import { annotateGamesForDisplay } from '../../game-annotations';
import type { ObservableUiRuntimeStore } from '../../state/ui-runtime-state';
import type { LibraryConfig } from '../../types/game';
import { clearIconUrlCache } from '../GameIcon';
import type {
  LibraryAsyncStatus,
  LibraryPathOperationStatus,
} from './SettingsLibraryTab';

export interface SettingsLibraryFocusRefs {
  newCategoryInputRef: React.RefObject<HTMLInputElement | null>;
  categoryItemRefs: React.MutableRefObject<Map<string, HTMLElement>>;
  categoryListContainerRef: React.RefObject<HTMLDivElement | null>;
  deleteTriggerRefs: React.MutableRefObject<Map<string, HTMLButtonElement>>;
  pathItemRefs: React.MutableRefObject<Map<string, HTMLElement>>;
  pathListContainerRef: React.RefObject<HTMLDivElement | null>;
}

export interface UseSettingsLibraryControllerOptions {
  api: ElectronAPI | undefined;
  store: ObservableUiRuntimeStore;
  config: LibraryConfig | null;
  categoryTree: readonly CategoryNode[];
  rescanInactivityTimeoutMs?: number;
  showToast: (message: string) => void;
  onLibraryPathsUpdated?: (paths: string[]) => void;
  onCategoryTreeUpdated?: (tree: readonly CategoryNode[]) => void;
  refs: SettingsLibraryFocusRefs;
}

export interface UseSettingsLibraryControllerResult {
  flattenedCategories: readonly FlattenedCategoryItem[];
  operationStatus: LibraryPathOperationStatus;
  onAddLibraryPath: () => Promise<void>;
  onAddManualGame: () => Promise<void>;
  onChangePath: (pathToChange: string) => Promise<void>;
  onRemovePath: (pathToRemove: string) => Promise<void>;
  onReorderPaths: (newPaths: string[]) => Promise<void>;
  createCategory: {
    isCreating: boolean;
    name: string;
    status: LibraryAsyncStatus;
    inputRef: React.RefObject<HTMLInputElement | null>;
    onStart: () => void;
    onCancel: () => void;
    onNameChange: (name: string) => void;
    onSubmit: (e: React.FormEvent) => void;
  };
  renameCategory: {
    renamingId: string | null;
    draft: string;
    status: LibraryAsyncStatus;
    onStart: (categoryId: string, currentName: string) => void;
    onCancel: () => void;
    onDraftChange: (draft: string) => void;
    onSubmit: (e: React.FormEvent, categoryId: string) => void;
  };
  deleteCategory: {
    pendingId: string | null;
    status: LibraryAsyncStatus;
    onRequest: (categoryId: string) => void;
    onCancel: (categoryId: string) => void;
    onConfirm: (categoryId: string, index: number) => void;
  };
}

export function useSettingsLibraryController({
  api,
  store,
  config,
  categoryTree,
  rescanInactivityTimeoutMs,
  showToast,
  onLibraryPathsUpdated,
  onCategoryTreeUpdated,
  refs,
}: UseSettingsLibraryControllerOptions): UseSettingsLibraryControllerResult {
  const {
    newCategoryInputRef,
    categoryItemRefs,
    categoryListContainerRef,
    deleteTriggerRefs,
    pathItemRefs,
    pathListContainerRef,
  } = refs;

  // Library path & scan state
  const [operationStatus, setOperationStatus] = useState<LibraryPathOperationStatus>({
    kind: 'idle',
  });

  // Category creation state
  const [isCreatingCategory, setIsCreatingCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [categoryCreateStatus, setCategoryCreateStatus] = useState<LibraryAsyncStatus>({
    status: 'idle',
  });

  // Category rename state
  const [renamingCategoryId, setRenamingCategoryId] = useState<string | null>(null);
  const [renameCategoryDraft, setRenameCategoryDraft] = useState('');
  const [categoryRenameStatus, setCategoryRenameStatus] = useState<LibraryAsyncStatus>({
    status: 'idle',
  });

  // Category deletion confirmation state
  const [pendingDeleteCategoryId, setPendingDeleteCategoryId] = useState<string | null>(null);
  const [categoryDeleteStatus, setCategoryDeleteStatus] = useState<LibraryAsyncStatus>({
    status: 'idle',
  });

  const rescanWatchdogTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rescanTokenRef = useRef(0);
  const reorderSeqRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (rescanWatchdogTimerRef.current) {
        clearTimeout(rescanWatchdogTimerRef.current);
        rescanWatchdogTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (isCreatingCategory) {
      newCategoryInputRef.current?.focus();
    }
  }, [isCreatingCategory, newCategoryInputRef]);

  const flattenedCategories = useMemo(() => flattenCategoryTree(categoryTree), [categoryTree]);

  // --- Handlers: Library Paths & Rescan Watchdog ---

  const handleAddLibraryPath = async () => {
    if (operationStatus.kind !== 'idle') return;
    let updatedConfig: LibraryConfig | null = null;
    let willScan = false;
    setOperationStatus({ kind: 'mutating' });
    try {
      // 1. Native OS picker runs in Main process; returns null if cancelled
      updatedConfig = (await api?.addLibraryPath?.()) ?? null;
      willScan = Boolean(updatedConfig);
    } catch (err) {
      console.error('[SettingsModal] Failed to add library path:', {
        error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      showToast('Failed to add library path');
      return;
    } finally {
      if (isMountedRef.current && !willScan) setOperationStatus({ kind: 'idle' });
    }

    if (!updatedConfig) return; // User cancelled OS picker; zero timer armed

    // 2. Arm watchdog timer & loading state strictly for subsequent scan
    if (isMountedRef.current) setOperationStatus({ kind: 'scanning' });
    const token = ++rescanTokenRef.current;
    const timeoutMs =
      typeof rescanInactivityTimeoutMs === 'number'
        ? rescanInactivityTimeoutMs <= 0
          ? 0
          : rescanInactivityTimeoutMs
        : 30000;

    if (timeoutMs > 0) {
      rescanWatchdogTimerRef.current = setTimeout(() => {
        if (isMountedRef.current && rescanTokenRef.current === token) {
          setOperationStatus({ kind: 'idle' });
          showToast('Library scan taking longer than expected. Continuing in background...');
        }
      }, timeoutMs);
    }

    try {
      const [games, checkedConfig] = await Promise.all([
        api?.getGames?.() ?? [],
        api?.checkConfig?.() ?? updatedConfig,
      ]);
      const resolvedConfig = checkedConfig ?? updatedConfig;
      if (rescanTokenRef.current === token) {
        store.setCurrentLibraryConfig(resolvedConfig);
        clearIconUrlCache();
        store.setAllGames(
          annotateGamesForDisplay(
            games,
            resolvedConfig,
            store.getSnapshot().locationDisplayMode
          )
        );
        onLibraryPathsUpdated?.(resolvedConfig.libraryPaths);
      }
    } catch (err) {
      if (rescanTokenRef.current === token) {
        console.error('[SettingsModal] Library scan failed:', {
          error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
          stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
        });
        showToast('Library scan failed');
      }
    } finally {
      if (rescanWatchdogTimerRef.current) {
        clearTimeout(rescanWatchdogTimerRef.current);
        rescanWatchdogTimerRef.current = null;
      }
      if (isMountedRef.current && rescanTokenRef.current === token) {
        setOperationStatus({ kind: 'idle' });
      }
    }
  };

  const handleRemovePath = async (pathToRemove: string) => {
    if (operationStatus.kind !== 'idle') return;
    setOperationStatus({ kind: 'mutating' });

    const currentPaths = config?.libraryPaths || [];
    const idx = currentPaths.indexOf(pathToRemove);
    const neighbor = currentPaths[idx + 1] ?? currentPaths[idx - 1] ?? null;

    try {
      const updatedConfig = await api?.removeLibraryPath?.(pathToRemove);
      if (updatedConfig) {
        if (isMountedRef.current) {
          if (neighbor && pathItemRefs.current.get(neighbor)) {
            pathItemRefs.current.get(neighbor)?.focus();
          } else {
            pathListContainerRef.current?.focus();
          }
        }
        const [games, tree] = await Promise.all([
          api?.getGames?.() ?? [],
          api?.getCategoryTree?.() ?? [],
        ]);
        store.setCurrentLibraryConfig(updatedConfig);
        store.setCategoryTree(tree);
        clearIconUrlCache();
        store.setAllGames(
          annotateGamesForDisplay(
            games,
            updatedConfig,
            store.getSnapshot().locationDisplayMode
          )
        );
        onLibraryPathsUpdated?.(updatedConfig.libraryPaths);
      }
    } catch (err) {
      console.error('[SettingsModal] Failed to remove library path:', {
        pathToRemove: sanitizeUserPaths(pathToRemove),
        error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      showToast('Failed to remove library path');
    } finally {
      if (isMountedRef.current) {
        setOperationStatus({ kind: 'idle' });
      }
    }
  };

  const handleChangePath = async (pathToChange: string) => {
    if (operationStatus.kind !== 'idle') return;
    setOperationStatus({ kind: 'mutating' });
    try {
      const updatedConfig = await api?.changeLibraryPath?.(pathToChange);
      if (updatedConfig) {
        const [games, tree] = await Promise.all([
          api?.getGames?.() ?? [],
          api?.getCategoryTree?.() ?? [],
        ]);
        store.setCurrentLibraryConfig(updatedConfig);
        store.setCategoryTree(tree);
        clearIconUrlCache();
        store.setAllGames(
          annotateGamesForDisplay(
            games,
            updatedConfig,
            store.getSnapshot().locationDisplayMode
          )
        );
        onLibraryPathsUpdated?.(updatedConfig.libraryPaths);
      }
    } catch (err) {
      console.error('[SettingsModal] Failed to change library path:', {
        pathToChange: sanitizeUserPaths(pathToChange),
        error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      showToast('Failed to change library path');
    } finally {
      if (isMountedRef.current) {
        setOperationStatus({ kind: 'idle' });
      }
    }
  };

  const handleReorderPaths = async (newPaths: string[]): Promise<void> => {
    if (operationStatus.kind !== 'idle') {
      throw new Error('Cannot reorder library paths while another operation is in progress');
    }
    setOperationStatus({ kind: 'mutating' });
    const seq = ++reorderSeqRef.current;
    try {
      const updatedConfig = await api?.updateLibraryConfig?.({ libraryPaths: newPaths });
      const latestConfig = store.getSnapshot().currentLibraryConfig;
      if (seq === reorderSeqRef.current) {
        const nextConfig =
          updatedConfig ?? (latestConfig ? { ...latestConfig, libraryPaths: newPaths } : null);
        if (nextConfig) {
          store.setCurrentLibraryConfig(nextConfig);
          onLibraryPathsUpdated?.(nextConfig.libraryPaths);
        }
      }
    } finally {
      if (isMountedRef.current) {
        setOperationStatus({ kind: 'idle' });
      }
    }
  };

  const handleAddManualGame = async () => {
    if (operationStatus.kind !== 'idle') return;
    setOperationStatus({ kind: 'adding-game' });
    try {
      const res = await api?.addManualGame?.();
      if (!res || res.canceled) return;
      if (!res.ok) {
        const sanitized = res.error ? sanitizeUserPaths(String(res.error)) : 'Failed to add game';
        console.error('[SettingsModal] Failed to add manual game:', { error: sanitized });
        showToast(sanitized);
        return;
      }
      const games = await api?.getGames?.();
      const snapshot = store.getSnapshot();
      if (Array.isArray(games)) {
        store.setAllGames(
          annotateGamesForDisplay(
            games,
            snapshot.currentLibraryConfig ?? '',
            snapshot.locationDisplayMode
          )
        );
      }
      showToast('Game added to library');
    } catch (err) {
      console.error('[SettingsModal] Failed to add manual game:', {
        error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      showToast('Failed to add game');
    } finally {
      if (isMountedRef.current) {
        setOperationStatus({ kind: 'idle' });
      }
    }
  };

  // --- Handlers: Categories ---

  const validateCategoryName = (rawName: string, excludeId?: string): string | null => {
    const trimmed = rawName.trim();
    if (!trimmed) {
      return 'Category name cannot be empty';
    }
    const lower = trimmed.toLowerCase();
    const isDuplicate = flattenedCategories.some(
      (cat) => cat.id !== excludeId && cat.name.trim().toLowerCase() === lower
    );
    if (isDuplicate) {
      return 'A category with this name already exists';
    }
    return null;
  };

  const handleCreateCategorySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (categoryCreateStatus.status === 'submitting') return;

    const validationError = validateCategoryName(newCategoryName);
    if (validationError) {
      setCategoryCreateStatus({ status: 'error', error: validationError });
      showToast(validationError);
      return;
    }

    setCategoryCreateStatus({ status: 'submitting' });
    const trimmedName = newCategoryName.trim();

    try {
      const res = await api?.createCategory?.({ name: trimmedName });
      if (!res?.ok) {
        const reason = sanitizeUserPaths(res?.reason || res?.error || 'Failed to create category');
        if (isMountedRef.current) {
          setCategoryCreateStatus({ status: 'error', error: reason });
        }
        showToast(reason);
        return;
      }
      const updatedTree = res.tree ?? res.categoryTree;
      if (Array.isArray(updatedTree)) {
        store.setCategoryTree(updatedTree);
        onCategoryTreeUpdated?.(updatedTree);
      }
      if (isMountedRef.current) {
        setCategoryCreateStatus({ status: 'success' });
        setNewCategoryName('');
        setIsCreatingCategory(false);
      }
      showToast('Category created');
    } catch (err) {
      const reason = sanitizeUserPaths(err instanceof Error ? err.message : String(err));
      console.error('[SettingsModal] Failed to create category:', {
        error: reason,
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      if (isMountedRef.current) {
        setCategoryCreateStatus({
          status: 'error',
          error: reason || 'Failed to create category',
        });
      }
      showToast(reason || 'Failed to create category');
    }
  };

  const handleRenameCategorySubmit = async (e: React.FormEvent, categoryId: string) => {
    e.preventDefault();
    if (categoryRenameStatus.status === 'submitting') return;

    const validationError = validateCategoryName(renameCategoryDraft, categoryId);
    if (validationError) {
      setCategoryRenameStatus({ status: 'error', error: validationError });
      showToast(validationError);
      return;
    }

    setCategoryRenameStatus({ status: 'submitting' });
    const trimmedName = renameCategoryDraft.trim();

    try {
      const res = await api?.renameCategory?.({ categoryId, name: trimmedName });
      if (!res?.ok) {
        const reason = sanitizeUserPaths(res?.reason || res?.error || 'Failed to rename category');
        if (isMountedRef.current) {
          setCategoryRenameStatus({ status: 'error', error: reason });
        }
        showToast(reason);
        return;
      }
      const updatedTree = res.tree ?? res.categoryTree;
      if (Array.isArray(updatedTree)) {
        store.setCategoryTree(updatedTree);
        onCategoryTreeUpdated?.(updatedTree);
      }
      if (isMountedRef.current) {
        setCategoryRenameStatus({ status: 'success' });
        setRenamingCategoryId(null);
        setRenameCategoryDraft('');
      }
      showToast('Category renamed');
    } catch (err) {
      const reason = sanitizeUserPaths(err instanceof Error ? err.message : String(err));
      console.error('[SettingsModal] Failed to rename category:', {
        categoryId,
        error: reason,
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      if (isMountedRef.current) {
        setCategoryRenameStatus({
          status: 'error',
          error: reason || 'Failed to rename category',
        });
      }
      showToast(reason || 'Failed to rename category');
    }
  };

  const handleRequestDeleteCategory = (categoryId: string) => {
    setPendingDeleteCategoryId(categoryId);
    setCategoryDeleteStatus({ status: 'idle' });
  };

  const handleCancelDeleteCategory = (categoryId: string) => {
    if (categoryDeleteStatus.status === 'submitting') return;
    setPendingDeleteCategoryId(null);
    setCategoryDeleteStatus({ status: 'idle' });
    // Restore focus to delete trigger button that opened prompt
    deleteTriggerRefs.current.get(categoryId)?.focus();
  };

  const handleConfirmDeleteCategory = async (categoryId: string, index: number) => {
    if (categoryDeleteStatus.status === 'submitting') return;
    setCategoryDeleteStatus({ status: 'submitting' });

    // Resolve adjacent surviving category before deletion mutation
    const survivingCategory = flattenedCategories[index + 1] ?? flattenedCategories[index - 1];

    try {
      const res = await api?.deleteCategory?.(categoryId);
      if (!res?.ok) {
        throw new Error(res?.reason || 'Failed to delete category');
      }
      const updatedTree = res?.tree ?? res?.categoryTree;
      if (updatedTree) {
        store.setCategoryTree(updatedTree);
        onCategoryTreeUpdated?.(updatedTree);
      }
      setCategoryDeleteStatus({ status: 'success' });
      setPendingDeleteCategoryId(null);
      // Symmetrical focus handoff to adjacent surviving row or container fallback
      queueMicrotask(() => {
        if (survivingCategory && categoryItemRefs.current.get(survivingCategory.id)) {
          categoryItemRefs.current.get(survivingCategory.id)?.focus();
        } else {
          categoryListContainerRef.current?.focus();
        }
      });
    } catch (err) {
      console.error('[SettingsModal] Failed to delete category:', {
        categoryId,
        error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      setCategoryDeleteStatus({
        status: 'error',
        error: sanitizeUserPaths(
          err instanceof Error ? err.message : 'Failed to delete category'
        ),
      });
    }
  };

  return {
    flattenedCategories,
    operationStatus,
    onAddLibraryPath: handleAddLibraryPath,
    onAddManualGame: handleAddManualGame,
    onChangePath: handleChangePath,
    onRemovePath: handleRemovePath,
    onReorderPaths: handleReorderPaths,
    createCategory: {
      isCreating: isCreatingCategory,
      name: newCategoryName,
      status: categoryCreateStatus,
      inputRef: newCategoryInputRef,
      onStart: () => {
        setIsCreatingCategory(true);
        setCategoryCreateStatus({ status: 'idle' });
      },
      onCancel: () => {
        setIsCreatingCategory(false);
        setNewCategoryName('');
        setCategoryCreateStatus({ status: 'idle' });
      },
      onNameChange: (name: string) => {
        setNewCategoryName(name);
        if (categoryCreateStatus.status === 'error') {
          setCategoryCreateStatus({ status: 'idle' });
        }
      },
      onSubmit: handleCreateCategorySubmit,
    },
    renameCategory: {
      renamingId: renamingCategoryId,
      draft: renameCategoryDraft,
      status: categoryRenameStatus,
      onStart: (categoryId: string, currentName: string) => {
        setRenamingCategoryId(categoryId);
        setRenameCategoryDraft(currentName);
        setCategoryRenameStatus({ status: 'idle' });
      },
      onCancel: () => {
        setRenamingCategoryId(null);
        setRenameCategoryDraft('');
        setCategoryRenameStatus({ status: 'idle' });
      },
      onDraftChange: (draft: string) => {
        setRenameCategoryDraft(draft);
        if (categoryRenameStatus.status === 'error') {
          setCategoryRenameStatus({ status: 'idle' });
        }
      },
      onSubmit: handleRenameCategorySubmit,
    },
    deleteCategory: {
      pendingId: pendingDeleteCategoryId,
      status: categoryDeleteStatus,
      onRequest: handleRequestDeleteCategory,
      onCancel: handleCancelDeleteCategory,
      onConfirm: handleConfirmDeleteCategory,
    },
  };
}
