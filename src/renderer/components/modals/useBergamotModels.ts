import { useCallback, useEffect, useRef, useState } from 'react';
import { sanitizeUserPaths } from '../../../shared/path-sanitizer';
import type {
  BergamotDownloadProgressEvent,
  BergamotModelListItem,
  BergamotRuntimeStatus,
  ElectronAPI,
} from '../../../shared/types/ipc';
import { isCancellationError } from '../../utils/errors';

export type BergamotPairPendingAction = 'downloading' | 'cancelling' | 'deleting';

export type BergamotLoadState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready' }
  | { readonly kind: 'error'; readonly error: string };

export interface UseBergamotModelsOptions {
  readonly electronAPI?: ElectronAPI;
  readonly isOpen: boolean;
}

export interface UseBergamotModelsResult {
  readonly models: readonly BergamotModelListItem[];
  readonly downloadProgressByPair: Readonly<Record<string, BergamotDownloadProgressEvent>>;
  readonly runtimeStatus: BergamotRuntimeStatus | null;
  readonly loadState: BergamotLoadState;
  readonly actionError: string | null;
  readonly pendingActionByPair: Readonly<Record<string, BergamotPairPendingAction>>;
  readonly isUnloading: boolean;
  readonly refresh: () => Promise<void>;
  readonly downloadModel: (pairId: string) => Promise<void>;
  readonly cancelDownload: (pairId: string) => Promise<void>;
  readonly deleteModel: (pairId: string) => Promise<void>;
  readonly unloadWorker: () => Promise<void>;
}

export function useBergamotModels({
  electronAPI,
  isOpen,
}: UseBergamotModelsOptions): UseBergamotModelsResult {
  const api =
    electronAPI ?? (typeof window !== 'undefined' ? window.electronAPI : undefined);

  const [models, setModels] = useState<readonly BergamotModelListItem[]>([]);
  const [downloadProgressByPair, setDownloadProgressByPair] = useState<
    Readonly<Record<string, BergamotDownloadProgressEvent>>
  >({});
  const [runtimeStatus, setRuntimeStatus] = useState<BergamotRuntimeStatus | null>(null);
  const [loadState, setLoadState] = useState<BergamotLoadState>({ kind: 'idle' });
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingActionByPair, setPendingActionByPair] = useState<
    Readonly<Record<string, BergamotPairPendingAction>>
  >({});
  const [isUnloading, setIsUnloading] = useState(false);

  const isMountedRef = useRef(true);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const setPendingAction = useCallback((pairId: string, action: BergamotPairPendingAction) => {
    setPendingActionByPair((prev) => ({ ...prev, [pairId]: action }));
  }, []);

  const clearPendingAction = useCallback((pairId: string) => {
    setPendingActionByPair((prev) => {
      if (!(pairId in prev)) return prev;
      const next = { ...prev };
      delete next[pairId];
      return next;
    });
  }, []);

  const clearProgress = useCallback((pairId: string) => {
    setDownloadProgressByPair((prev) => {
      if (!(pairId in prev)) return prev;
      const next = { ...prev };
      delete next[pairId];
      return next;
    });
  }, []);

  const revertModelToNotInstalled = useCallback((pairId: string) => {
    setModels((prev) =>
      prev.map((item) =>
        item.pairId === pairId ? { ...item, state: { kind: 'not-installed' } } : item
      )
    );
  }, []);

  const refresh = useCallback(async () => {
    if (!api?.listBergamotModels || !api?.getBergamotRuntimeStatus) {
      return;
    }
    const seq = ++requestSeqRef.current;
    setLoadState({ kind: 'loading' });
    try {
      const [nextModels, nextStatus] = await Promise.all([
        api.listBergamotModels(),
        api.getBergamotRuntimeStatus(),
      ]);
      if (!isMountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      setModels(Array.isArray(nextModels) ? nextModels : []);
      setRuntimeStatus(nextStatus ?? null);
      setLoadState({ kind: 'ready' });
    } catch (err) {
      if (!isMountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      const safeError = sanitizeUserPaths(msg);
      console.error('[useBergamotModels] Failed to refresh models:', {
        error: safeError,
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      setLoadState({ kind: 'error', error: safeError });
    }
  }, [api]);

  useEffect(() => {
    if (isOpen) {
      void refresh();
    } else {
      requestSeqRef.current += 1;
      setLoadState({ kind: 'idle' });
      setActionError(null);
    }
  }, [isOpen, refresh]);

  useEffect(() => {
    if (!api?.onBergamotDownloadProgress) {
      return;
    }
    const unsubscribe = api.onBergamotDownloadProgress((ev) => {
      if (!isMountedRef.current) {
        return;
      }
      if (ev.status === 'downloading' || ev.status === 'verifying') {
        setDownloadProgressByPair((prev) => ({ ...prev, [ev.pairId]: ev }));
        setModels((prev) =>
          prev.map((item) =>
            item.pairId === ev.pairId
              ? {
                  ...item,
                  state: {
                    kind: 'downloading',
                    downloadedBytes: ev.downloadedBytes,
                    totalBytes: ev.totalBytes,
                    percent: ev.percent,
                  },
                }
              : item
          )
        );
        return;
      }

      if (ev.status === 'completed') {
        clearProgress(ev.pairId);
        clearPendingAction(ev.pairId);
        setModels((prev) =>
          prev.map((item) =>
            item.pairId === ev.pairId
              ? { ...item, state: { kind: 'installed', sizeBytes: ev.sizeBytes } }
              : item
          )
        );
        return;
      }

      if (ev.status === 'cancelled') {
        clearProgress(ev.pairId);
        clearPendingAction(ev.pairId);
        revertModelToNotInstalled(ev.pairId);
        return;
      }

      if (ev.status === 'error') {
        clearProgress(ev.pairId);
        clearPendingAction(ev.pairId);
        revertModelToNotInstalled(ev.pairId);
        const safeError = sanitizeUserPaths(ev.message);
        console.error('[useBergamotModels] Download progress error:', {
          pairId: ev.pairId,
          error: safeError,
        });
        setActionError(safeError);
      }
    });

    return () => {
      unsubscribe?.();
    };
  }, [api, clearPendingAction, clearProgress, revertModelToNotInstalled]);

  const downloadModel = useCallback(
    async (pairId: string) => {
      if (!api?.downloadBergamotModel) return;
      setActionError(null);
      setPendingAction(pairId, 'downloading');
      try {
        const res = await api.downloadBergamotModel(pairId);
        if (!isMountedRef.current) return;
        if (res && typeof res === 'object' && res.cancelled) {
          clearProgress(pairId);
          revertModelToNotInstalled(pairId);
        } else if (res && typeof res === 'object' && typeof res.sizeBytes === 'number') {
          clearProgress(pairId);
          setModels((prev) =>
            prev.map((item) =>
              item.pairId === pairId
                ? { ...item, state: { kind: 'installed', sizeBytes: res.sizeBytes! } }
                : item
            )
          );
        }
      } catch (err) {
        if (!isMountedRef.current) return;
        clearProgress(pairId);
        revertModelToNotInstalled(pairId);
        if (!isCancellationError(err)) {
          const msg = err instanceof Error ? err.message : String(err);
          const safeError = sanitizeUserPaths(msg);
          console.error('[useBergamotModels] Failed to download model:', {
            pairId,
            error: safeError,
            stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
          });
          setActionError(safeError);
        }
      } finally {
        if (isMountedRef.current) {
          clearPendingAction(pairId);
        }
      }
    },
    [api, clearPendingAction, clearProgress, revertModelToNotInstalled, setPendingAction]
  );

  const cancelDownload = useCallback(
    async (pairId: string) => {
      if (!api?.cancelBergamotDownload) return;
      setPendingAction(pairId, 'cancelling');
      try {
        await api.cancelBergamotDownload(pairId);
      } catch (err) {
        if (!isMountedRef.current) return;
        if (!isCancellationError(err)) {
          const msg = err instanceof Error ? err.message : String(err);
          const safeError = sanitizeUserPaths(msg);
          console.warn('[useBergamotModels] Failed to cancel download:', {
            pairId,
            error: safeError,
            stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
          });
          setActionError(safeError);
        }
      } finally {
        if (isMountedRef.current) {
          clearPendingAction(pairId);
        }
      }
    },
    [api, clearPendingAction, setPendingAction]
  );

  const deleteModel = useCallback(
    async (pairId: string) => {
      if (!api?.deleteBergamotModel) return;
      setActionError(null);
      setPendingAction(pairId, 'deleting');
      try {
        const res = await api.deleteBergamotModel(pairId);
        if (!isMountedRef.current) return;
        if (res && Array.isArray(res.models)) {
          setModels(res.models);
        } else {
          revertModelToNotInstalled(pairId);
        }
        if (res && res.runtimeStatus) {
          setRuntimeStatus(res.runtimeStatus);
        }
      } catch (err) {
        if (!isMountedRef.current) return;
        const msg = err instanceof Error ? err.message : String(err);
        const safeError = sanitizeUserPaths(msg);
        console.error('[useBergamotModels] Failed to delete model:', {
          pairId,
          error: safeError,
          stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
        });
        setActionError(safeError);
      } finally {
        if (isMountedRef.current) {
          clearPendingAction(pairId);
        }
      }
    },
    [api, clearPendingAction, revertModelToNotInstalled, setPendingAction]
  );

  const unloadWorker = useCallback(async () => {
    if (!api?.unloadBergamotWorker) return;
    setActionError(null);
    setIsUnloading(true);
    try {
      const status = await api.unloadBergamotWorker();
      if (!isMountedRef.current) return;
      if (status) {
        setRuntimeStatus(status);
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      const safeError = sanitizeUserPaths(msg);
      console.error('[useBergamotModels] Failed to unload worker:', {
        error: safeError,
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      setActionError(safeError);
    } finally {
      if (isMountedRef.current) {
        setIsUnloading(false);
      }
    }
  }, [api]);

  return {
    models,
    downloadProgressByPair,
    runtimeStatus,
    loadState,
    actionError,
    pendingActionByPair,
    isUnloading,
    refresh,
    downloadModel,
    cancelDownload,
    deleteModel,
    unloadWorker,
  };
}
