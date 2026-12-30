import { useCallback, useContext, useEffect, useRef } from 'react';
import { useSyncExternalStoreWithSelector } from 'use-sync-external-store/with-selector';
import type { SaveFieldDto } from '@yumeshelf/engine/types';
import { sanitizeUserPaths } from '../../../shared/path-sanitizer';
import type { ElectronAPI } from '../../../shared/types/ipc';
import { isCancellationError } from '../../utils/errors';
import {
  SaveEditorDispatchContext,
  SaveEditorElectronApiContext,
  SaveEditorStoreContext,
  type ObservableSaveEditorStore,
  type SaveEditorActionDispatchers,
} from '../store/save-editor-store';

function createAbortError(): Error {
  return typeof DOMException !== 'undefined'
    ? new DOMException('Aborted', 'AbortError')
    : new Error('Aborted');
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? createAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    // Suppress unhandled rejection if caller aborts before IPC settles
    promise.catch(() => {});

    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(signal.reason ?? createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

interface TabLoaderCoordinator {
  fileEpoch: number;
  activeFileName: string | null;
  mountCount: number;
  nextRequestId: number;
  tabRequestIds: Map<string, number>;
  inFlightSingleTabs: Set<string>;
  bulkAbort: AbortController | null;
  bulkPromise: Promise<boolean> | null;
  bulkFileName: string | null;
}

const coordinatorRegistry = new WeakMap<ObservableSaveEditorStore, TabLoaderCoordinator>();

function getCoordinator(store: ObservableSaveEditorStore): TabLoaderCoordinator {
  let coord = coordinatorRegistry.get(store);
  if (!coord) {
    coord = {
      fileEpoch: 0,
      activeFileName: null,
      mountCount: 0,
      nextRequestId: 0,
      tabRequestIds: new Map(),
      inFlightSingleTabs: new Set(),
      bulkAbort: null,
      bulkPromise: null,
      bulkFileName: null,
    };
    coordinatorRegistry.set(store, coord);
  }
  return coord;
}

function syncCoordinatorFile(coord: TabLoaderCoordinator, currentFileName: string | null): void {
  if (coord.activeFileName !== currentFileName) {
    coord.activeFileName = currentFileName;
    coord.fileEpoch += 1;
    coord.tabRequestIds.clear();
    coord.inFlightSingleTabs.clear();
    if (coord.bulkAbort) {
      coord.bulkAbort.abort();
      coord.bulkAbort = null;
    }
    coord.bulkPromise = null;
    coord.bulkFileName = null;
  }
}

export interface UseProgressiveTabLoaderOptions {
  store?: ObservableSaveEditorStore;
  dispatch?: SaveEditorActionDispatchers;
  api?: ElectronAPI;
}

export interface UseProgressiveTabLoaderResult {
  loadTab: (tabId: string) => Promise<SaveFieldDto[] | null>;
  ensureAllTabsLoaded: () => Promise<boolean>;
  cancelBulkLoad: () => void;
  dismissBulkLoadError: () => void;
}

/**
 * Shared per-store coordinator for on-demand single-tab fetches and sequential
 * cancellable bulk tab loading across Save Editor components and hooks.
 */
export function useProgressiveTabLoader(
  options?: UseProgressiveTabLoaderOptions
): UseProgressiveTabLoaderResult {
  const ctxStore = useContext(SaveEditorStoreContext);
  const ctxDispatch = useContext(SaveEditorDispatchContext);
  const ctxApi = useContext(SaveEditorElectronApiContext);

  const store = options?.store ?? ctxStore;
  if (!store) {
    throw new Error(
      'useProgressiveTabLoader must be used within SaveEditorStoreProvider or with an explicit store'
    );
  }
  const dispatch = options?.dispatch ?? ctxDispatch ?? store;
  const api =
    options?.api ??
    ctxApi ??
    (typeof window !== 'undefined' ? window.electronAPI : undefined);

  const apiRef = useRef(api);
  apiRef.current = api;
  const dispatchRef = useRef(dispatch);
  dispatchRef.current = dispatch;
  const storeRef = useRef(store);
  storeRef.current = store;

  const activeFileName = useSyncExternalStoreWithSelector(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
    (s) => (s.fileStatus.state === 'loaded' ? s.fileStatus.dto.fileName : null)
  );

  // Sync coordinator epoch on activeFileName transitions inside React's commit cycle
  // (so getSnapshot failures route through ErrorBoundaries rather than raw listeners).
  useEffect(() => {
    const coord = getCoordinator(store);
    syncCoordinatorFile(coord, activeFileName);
  }, [store, activeFileName]);

  // Abort stale work on last-consumer unmount
  useEffect(() => {
    const coord = getCoordinator(store);
    coord.mountCount += 1;
    return () => {
      coord.mountCount = Math.max(0, coord.mountCount - 1);
      if (coord.mountCount === 0) {
        coord.fileEpoch += 1;
        coord.tabRequestIds.clear();
        coord.inFlightSingleTabs.clear();
        if (coord.bulkAbort) {
          coord.bulkAbort.abort();
          coord.bulkAbort = null;
        }
        coord.bulkPromise = null;
        coord.bulkFileName = null;
      }
    };
  }, [store]);

  const loadTab = useCallback(async (tabId: string): Promise<SaveFieldDto[] | null> => {
    const activeStore = storeRef.current;
    const activeDispatch = dispatchRef.current;
    const currentApi = apiRef.current;
    const snap = activeStore.getSnapshot();

    if (snap.fileStatus.state !== 'loaded') {
      return null;
    }
    const targetFileName = snap.fileStatus.dto.fileName;
    const targetGameKey = snap.gameKey || snap.fileStatus.dto.gameKey;
    const allowLargeSaves = snap.fileStatus.allowLargeSaves === true;

    const tab = snap.fileStatus.dto.tabs.find((t) => t.id === tabId);
    if (!tab || tab.loaded !== false) {
      return snap.pristineFieldsByTab.get(tabId)
        ? [...(snap.pristineFieldsByTab.get(tabId) as readonly SaveFieldDto[])]
        : [];
    }

    const coord = getCoordinator(activeStore);
    syncCoordinatorFile(coord, targetFileName);

    if (coord.inFlightSingleTabs.has(tabId)) {
      return null;
    }

    if (typeof currentApi?.loadSaveTab !== 'function') {
      activeDispatch.setTabError(tabId, 'loadSaveTab API unavailable', targetFileName);
      return null;
    }

    const myEpoch = coord.fileEpoch;
    const requestId = ++coord.nextRequestId;
    coord.tabRequestIds.set(tabId, requestId);
    coord.inFlightSingleTabs.add(tabId);
    activeDispatch.setTabLoading(tabId, targetFileName);

    try {
      const result = await currentApi.loadSaveTab({
        gameKey: targetGameKey,
        fileName: targetFileName,
        tabId,
        ...(allowLargeSaves ? { options: { allowLargeSaves: true } } : {}),
      });

      const postSnap = activeStore.getSnapshot();
      if (
        coord.fileEpoch !== myEpoch ||
        coord.tabRequestIds.get(tabId) !== requestId ||
        postSnap.fileStatus.state !== 'loaded' ||
        postSnap.fileStatus.dto.fileName !== targetFileName
      ) {
        return null;
      }

      if (result.fileName !== targetFileName || result.tabId !== tabId) {
        return null;
      }

      activeDispatch.setTabLoaded(tabId, result.fields, targetFileName);
      return result.fields;
    } catch (err) {
      const postSnap = activeStore.getSnapshot();
      if (
        coord.fileEpoch !== myEpoch ||
        coord.tabRequestIds.get(tabId) !== requestId ||
        postSnap.fileStatus.state !== 'loaded' ||
        postSnap.fileStatus.dto.fileName !== targetFileName
      ) {
        return null;
      }
      if (isCancellationError(err)) {
        return null;
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      activeDispatch.setTabError(tabId, sanitizeUserPaths(rawMsg), targetFileName);
      return null;
    } finally {
      if (coord.fileEpoch === myEpoch && coord.tabRequestIds.get(tabId) === requestId) {
        coord.inFlightSingleTabs.delete(tabId);
      }
    }
  }, []);

  const ensureAllTabsLoaded = useCallback(async (): Promise<boolean> => {
    const activeStore = storeRef.current;
    const activeDispatch = dispatchRef.current;
    const currentApi = apiRef.current;
    const initialSnap = activeStore.getSnapshot();

    if (initialSnap.fileStatus.state !== 'loaded') {
      return false;
    }

    const targetFileName = initialSnap.fileStatus.dto.fileName;
    const targetGameKey = initialSnap.gameKey || initialSnap.fileStatus.dto.gameKey;
    const allowLargeSaves = initialSnap.fileStatus.allowLargeSaves === true;
    const coord = getCoordinator(activeStore);
    syncCoordinatorFile(coord, targetFileName);

    const allTabs = initialSnap.fileStatus.dto.tabs;
    const totalCount = allTabs.length;
    const unloadedTabs = allTabs.filter((t) => t.loaded === false);
    if (unloadedTabs.length === 0) {
      return true;
    }

    if (coord.bulkPromise && coord.bulkFileName === targetFileName) {
      return coord.bulkPromise;
    }

    if (typeof currentApi?.loadSaveTab !== 'function') {
      const loadedCount = totalCount - unloadedTabs.length;
      activeDispatch.setBulkLoadState({
        status: 'error',
        loadedCount,
        totalCount,
        errorMessage: 'loadSaveTab API unavailable',
      });
      throw new Error('loadSaveTab API unavailable');
    }

    const controller = new AbortController();
    const myEpoch = coord.fileEpoch;
    coord.bulkAbort = controller;
    coord.bulkFileName = targetFileName;

    let loadedCount = totalCount - unloadedTabs.length;

    const isStaleOrAborted = (): boolean => {
      if (controller.signal.aborted || coord.fileEpoch !== myEpoch) {
        return true;
      }
      const live = activeStore.getSnapshot().fileStatus;
      return live.state !== 'loaded' || live.dto.fileName !== targetFileName;
    };

    const run = (async (): Promise<boolean> => {
      activeDispatch.setBulkLoadState({ status: 'loading', loadedCount, totalCount });
      try {
        for (const tab of unloadedTabs) {
          if (isStaleOrAborted()) {
            throw createAbortError();
          }

          const liveSnap = activeStore.getSnapshot();
          if (liveSnap.fileStatus.state !== 'loaded') {
            throw createAbortError();
          }
          const liveTab = liveSnap.fileStatus.dto.tabs.find((t) => t.id === tab.id);
          if (!liveTab || liveTab.loaded !== false) {
            loadedCount += 1;
            activeDispatch.setBulkLoadState({ status: 'loading', loadedCount, totalCount });
            continue;
          }

          const requestId = ++coord.nextRequestId;
          coord.tabRequestIds.set(tab.id, requestId);

          const result = await raceWithSignal(
            currentApi.loadSaveTab({
              gameKey: targetGameKey,
              fileName: targetFileName,
              tabId: tab.id,
              ...(allowLargeSaves ? { options: { allowLargeSaves: true } } : {}),
            }),
            controller.signal
          );

          if (isStaleOrAborted()) {
            throw createAbortError();
          }

          if (
            result.fileName === targetFileName &&
            result.tabId === tab.id &&
            coord.tabRequestIds.get(tab.id) === requestId
          ) {
            activeDispatch.setTabLoaded(tab.id, result.fields, targetFileName);
          }

          loadedCount += 1;
          activeDispatch.setBulkLoadState({ status: 'loading', loadedCount, totalCount });
        }

        if (!isStaleOrAborted()) {
          activeDispatch.setBulkLoadState({ status: 'idle' });
        }
        return true;
      } catch (err) {
        if (isCancellationError(err) || isStaleOrAborted()) {
          const live = activeStore.getSnapshot().fileStatus;
          if (
            coord.fileEpoch === myEpoch &&
            live.state === 'loaded' &&
            live.dto.fileName === targetFileName
          ) {
            activeDispatch.setBulkLoadState({ status: 'idle' });
          }
          throw err instanceof Error && isCancellationError(err) ? err : createAbortError();
        }
        const rawMsg = err instanceof Error ? err.message : String(err);
        activeDispatch.setBulkLoadState({
          status: 'error',
          loadedCount,
          totalCount,
          errorMessage: sanitizeUserPaths(rawMsg),
        });
        throw err;
      } finally {
        if (coord.bulkAbort === controller) {
          coord.bulkAbort = null;
          coord.bulkPromise = null;
          coord.bulkFileName = null;
        }
      }
    })();

    coord.bulkPromise = run;
    return run;
  }, []);

  const cancelBulkLoad = useCallback(() => {
    const activeStore = storeRef.current;
    const coord = getCoordinator(activeStore);
    if (coord.bulkAbort) {
      coord.bulkAbort.abort();
      coord.bulkAbort = null;
    }
    coord.bulkPromise = null;
    coord.bulkFileName = null;
    dispatchRef.current.setBulkLoadState({ status: 'idle' });
  }, []);

  const dismissBulkLoadError = useCallback(() => {
    const activeStore = storeRef.current;
    if (activeStore.getSnapshot().bulkLoadState.status === 'error') {
      dispatchRef.current.setBulkLoadState({ status: 'idle' });
    }
  }, []);

  return {
    loadTab,
    ensureAllTabsLoaded,
    cancelBulkLoad,
    dismissBulkLoadError,
  };
}
