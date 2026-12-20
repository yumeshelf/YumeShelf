import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  GameAddonConfig,
  GameAddonItemsSnapshot,
} from '@yumeshelf/addons';
import { sanitizeUserPaths } from '../../shared/path-sanitizer';
import type { ElectronAPI } from '../../shared/types/ipc';

export type GameAddonItemsState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly error: string }
  | {
      readonly status: 'ready';
      readonly snapshot: GameAddonItemsSnapshot;
      readonly mutatingKey: string | null;
      readonly mutationError: string | null;
    };

export interface UseGameAddonItemsOptions {
  readonly gameKey?: string;
  readonly addonId: string;
  readonly enabled: boolean;
  readonly electronAPI?: Partial<ElectronAPI>;
  readonly onAddonsUpdated?: (gameKey: string, addons: GameAddonConfig[]) => void;
}

export interface UseGameAddonItemsResult {
  readonly state: GameAddonItemsState;
  readonly deleteItem: (categoryId: string, itemId: string) => Promise<void>;
  readonly cleanDeployed: () => Promise<void>;
  readonly retry: () => void;
  readonly dismissMutationError: () => void;
}

export const CLEAN_DEPLOYED_MUTATING_KEY = '__clean__';

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  return sanitizeUserPaths(raw) || 'Unknown error';
}

export function useGameAddonItems({
  gameKey,
  addonId,
  enabled,
  electronAPI,
  onAddonsUpdated,
}: UseGameAddonItemsOptions): UseGameAddonItemsResult {
  const api: Partial<ElectronAPI> | undefined =
    electronAPI ?? (typeof window !== 'undefined' ? window.electronAPI : undefined);

  const [state, setState] = useState<GameAddonItemsState>({ status: 'idle' });
  const [reloadTick, setReloadTick] = useState(0);

  const activeScopeRef = useRef<string>('');
  const requestSeqRef = useRef<number>(0);
  const mountedRef = useRef<boolean>(true);
  const onAddonsUpdatedRef = useRef(onAddonsUpdated);
  onAddonsUpdatedRef.current = onAddonsUpdated;

  const scopeKey = `${gameKey ?? ''}:${addonId}`;
  activeScopeRef.current = scopeKey;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!enabled || !gameKey || !addonId) {
      requestSeqRef.current += 1;
      setState({ status: 'idle' });
      return;
    }

    if (!api?.listGameAddonItems) {
      setState({ status: 'idle' });
      return;
    }

    const capturedScope = scopeKey;
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    let cancelled = false;

    setState({ status: 'loading' });

    void (async () => {
      try {
        const snapshot = await api.listGameAddonItems!(gameKey, addonId);
        if (
          cancelled ||
          !mountedRef.current ||
          activeScopeRef.current !== capturedScope ||
          requestSeqRef.current !== seq
        ) {
          return;
        }
        setState({
          status: 'ready',
          snapshot,
          mutatingKey: null,
          mutationError: null,
        });
      } catch (err) {
        if (
          cancelled ||
          !mountedRef.current ||
          activeScopeRef.current !== capturedScope ||
          requestSeqRef.current !== seq
        ) {
          return;
        }
        setState({
          status: 'error',
          error: sanitizeErrorMessage(err),
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [enabled, gameKey, addonId, scopeKey, reloadTick, api]);

  useEffect(() => {
    if (!enabled || !gameKey || !addonId || !api?.onAddonTaskEvent) {
      return;
    }

    const unsubscribe = api.onAddonTaskEvent((event) => {
      const task = event?.task;
      if (!task) return;
      if (task.gameKey !== gameKey || task.addonId !== addonId) return;
      if (
        task.status === 'completed' ||
        task.status === 'failed' ||
        task.status === 'cancelled'
      ) {
        setReloadTick((t) => t + 1);
      }
    });

    return () => {
      unsubscribe?.();
    };
  }, [enabled, gameKey, addonId, api]);

  const deleteItem = useCallback(
    async (categoryId: string, itemId: string): Promise<void> => {
      if (!gameKey || !addonId || !api?.deleteGameAddonItem) return;

      const capturedGameKey = gameKey;
      const capturedAddonId = addonId;
      const capturedScope = `${capturedGameKey}:${capturedAddonId}`;
      const itemKey = `${categoryId}:${itemId}`;

      setState((prev) => {
        if (prev.status !== 'ready') return prev;
        return {
          ...prev,
          mutatingKey: itemKey,
          mutationError: null,
        };
      });

      try {
        const result = await api.deleteGameAddonItem(
          capturedGameKey,
          capturedAddonId,
          categoryId,
          itemId
        );
        if (!mountedRef.current || activeScopeRef.current !== capturedScope) {
          return;
        }
        setState({
          status: 'ready',
          snapshot: result.snapshot,
          mutatingKey: null,
          mutationError: null,
        });
        if (result.updatedAddons) {
          onAddonsUpdatedRef.current?.(capturedGameKey, result.updatedAddons);
        }
      } catch (err) {
        if (!mountedRef.current || activeScopeRef.current !== capturedScope) {
          return;
        }
        const safeError = sanitizeErrorMessage(err);
        setState((prev) => {
          if (prev.status !== 'ready') return prev;
          return {
            ...prev,
            mutatingKey: null,
            mutationError: safeError,
          };
        });
      }
    },
    [gameKey, addonId, api]
  );

  const cleanDeployed = useCallback(async (): Promise<void> => {
    if (!gameKey || !addonId || !api?.cleanGameAddonDeployment) return;

    const capturedGameKey = gameKey;
    const capturedAddonId = addonId;
    const capturedScope = `${capturedGameKey}:${capturedAddonId}`;

    setState((prev) => {
      if (prev.status !== 'ready') return prev;
      return {
        ...prev,
        mutatingKey: CLEAN_DEPLOYED_MUTATING_KEY,
        mutationError: null,
      };
    });

    try {
      const snapshot = await api.cleanGameAddonDeployment(capturedGameKey, capturedAddonId);
      if (!mountedRef.current || activeScopeRef.current !== capturedScope) {
        return;
      }
      setState({
        status: 'ready',
        snapshot,
        mutatingKey: null,
        mutationError: null,
      });
    } catch (err) {
      if (!mountedRef.current || activeScopeRef.current !== capturedScope) {
        return;
      }
      const safeError = sanitizeErrorMessage(err);
      setState((prev) => {
        if (prev.status !== 'ready') return prev;
        return {
          ...prev,
          mutatingKey: null,
          mutationError: safeError,
        };
      });
    }
  }, [gameKey, addonId, api]);

  const retry = useCallback(() => {
    setReloadTick((t) => t + 1);
  }, []);

  const dismissMutationError = useCallback(() => {
    setState((prev) => {
      if (prev.status !== 'ready' || prev.mutationError === null) return prev;
      return {
        ...prev,
        mutationError: null,
      };
    });
  }, []);

  return {
    state,
    deleteItem,
    cleanDeployed,
    retry,
    dismissMutationError,
  };
}
