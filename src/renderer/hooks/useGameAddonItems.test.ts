import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  AddonTaskEvent,
  GameAddonConfig,
  GameAddonItemsSnapshot,
} from '@yumeshelf/addons';
import type { ElectronAPI, GameAddonItemsDeleteResult } from '../../shared/types/ipc';
import { useGameAddonItems } from './useGameAddonItems';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSnapshot(gameKey: string, addonId: string, itemIds: readonly string[]): GameAddonItemsSnapshot {
  return {
    gameKey,
    addonId,
    hasPersistedDeployment: true,
    categories: [
      {
        categoryId: 'translations',
        label: 'Translations',
        kind: 'directory-pattern',
        selectableAs: 'activeLang',
        items: itemIds.map((id) => ({
          id,
          label: id.toUpperCase(),
          relPath: `translations/${id}`,
          root: 'gameDir',
          sizeBytes: 1024,
          fileCount: 2,
          isActive: false,
        })),
      },
    ],
  };
}

describe('useGameAddonItems', () => {
  it('ignores out-of-order fetch responses on rapid (gameKey, addonId) switch', async () => {
    const first = createDeferred<GameAddonItemsSnapshot>();
    const second = createDeferred<GameAddonItemsSnapshot>();

    const listGameAddonItems = vi.fn((gameKey: string, addonId: string) => {
      if (addonId === 'addon-a') return first.promise;
      return second.promise;
    });

    const api: Partial<ElectronAPI> = { listGameAddonItems };
    const { result, rerender } = renderHook(
      ({ gameKey, addonId }) =>
        useGameAddonItems({ gameKey, addonId, enabled: true, electronAPI: api }),
      { initialProps: { gameKey: 'g1', addonId: 'addon-a' } }
    );

    rerender({ gameKey: 'g1', addonId: 'addon-b' });

    await act(async () => {
      second.resolve(makeSnapshot('g1', 'addon-b', ['en']));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(result.current.state.status).toBe('ready');
    });
    if (result.current.state.status === 'ready') {
      expect(result.current.state.snapshot.addonId).toBe('addon-b');
    }

    await act(async () => {
      first.resolve(makeSnapshot('g1', 'addon-a', ['ja']));
      await Promise.resolve();
    });

    expect(result.current.state.status).toBe('ready');
    if (result.current.state.status === 'ready') {
      expect(result.current.state.snapshot.addonId).toBe('addon-b');
    }
  });

  it('calls onAddonsUpdated with (capturedGameKey, updatedAddons) and skips stale delete responses', async () => {
    const snapA = makeSnapshot('g1', 'addon-a', ['en', 'vi']);
    const snapB = makeSnapshot('g2', 'addon-b', ['ja']);
    const deleteDeferred = createDeferred<GameAddonItemsDeleteResult>();
    const onAddonsUpdated = vi.fn();

    const listGameAddonItems = vi.fn(async (_gk: string, addonId: string) =>
      addonId === 'addon-a' ? snapA : snapB
    );
    const deleteGameAddonItem = vi.fn(() => deleteDeferred.promise);

    const api: Partial<ElectronAPI> = { listGameAddonItems, deleteGameAddonItem };
    const { result, rerender } = renderHook(
      ({ gameKey, addonId }) =>
        useGameAddonItems({
          gameKey,
          addonId,
          enabled: true,
          electronAPI: api,
          onAddonsUpdated,
        }),
      { initialProps: { gameKey: 'g1', addonId: 'addon-a' } }
    );

    await waitFor(() => {
      expect(result.current.state.status).toBe('ready');
    });

    let deletePromise!: Promise<void>;
    act(() => {
      deletePromise = result.current.deleteItem('translations', 'en');
    });

    // Switch scope rapidly while delete for g1/addon-a is still pending
    rerender({ gameKey: 'g2', addonId: 'addon-b' });
    await waitFor(() => {
      expect(result.current.state.status).toBe('ready');
      if (result.current.state.status === 'ready') {
        expect(result.current.state.snapshot.addonId).toBe('addon-b');
      }
    });

    const updatedAddons: GameAddonConfig[] = [{ addonId: 'addon-a', enabled: true }];
    await act(async () => {
      deleteDeferred.resolve({
        snapshot: makeSnapshot('g1', 'addon-a', ['vi']),
        updatedAddons,
      });
      await deletePromise;
    });

    // Stale response must NOT fire onAddonsUpdated or clobber addon-b snapshot
    expect(onAddonsUpdated).not.toHaveBeenCalled();
    if (result.current.state.status === 'ready') {
      expect(result.current.state.snapshot.addonId).toBe('addon-b');
    }
  });

  it('calls onAddonsUpdated once when deleteGameAddonItem returns updatedAddons and skips when omitted', async () => {
    const snap = makeSnapshot('g1', 'addon-a', ['en', 'vi']);
    const updatedAddons: GameAddonConfig[] = [
      { addonId: 'addon-a', enabled: true, settings: {} },
    ];
    const onAddonsUpdated = vi.fn();

    const listGameAddonItems = vi.fn(async () => snap);
    const deleteGameAddonItem = vi
      .fn<NonNullable<ElectronAPI['deleteGameAddonItem']>>()
      .mockResolvedValueOnce({
        snapshot: makeSnapshot('g1', 'addon-a', ['vi']),
        updatedAddons,
      })
      .mockResolvedValueOnce({
        snapshot: makeSnapshot('g1', 'addon-a', []),
      });

    const api: Partial<ElectronAPI> = { listGameAddonItems, deleteGameAddonItem };
    const { result } = renderHook(() =>
      useGameAddonItems({
        gameKey: 'g1',
        addonId: 'addon-a',
        enabled: true,
        electronAPI: api,
        onAddonsUpdated,
      })
    );

    await waitFor(() => expect(result.current.state.status).toBe('ready'));

    await act(async () => {
      await result.current.deleteItem('translations', 'en');
    });
    expect(onAddonsUpdated).toHaveBeenCalledTimes(1);
    expect(onAddonsUpdated).toHaveBeenCalledWith('g1', updatedAddons);

    await act(async () => {
      await result.current.deleteItem('translations', 'vi');
    });
    expect(onAddonsUpdated).toHaveBeenCalledTimes(1);
  });

  it('recovers from fetch error via retry and preserves snapshot on mutation rejection', async () => {
    const snap = makeSnapshot('g1', 'addon-a', ['en']);
    const listGameAddonItems = vi
      .fn<NonNullable<ElectronAPI['listGameAddonItems']>>()
      .mockRejectedValueOnce(new Error('disk error'))
      .mockResolvedValueOnce(snap);
    const deleteGameAddonItem = vi
      .fn<NonNullable<ElectronAPI['deleteGameAddonItem']>>()
      .mockRejectedValueOnce(new Error('EBUSY'));
    const cleanGameAddonDeployment = vi
      .fn<NonNullable<ElectronAPI['cleanGameAddonDeployment']>>()
      .mockRejectedValueOnce(new Error('locked'));

    const api: Partial<ElectronAPI> = {
      listGameAddonItems,
      deleteGameAddonItem,
      cleanGameAddonDeployment,
    };

    const { result } = renderHook(() =>
      useGameAddonItems({
        gameKey: 'g1',
        addonId: 'addon-a',
        enabled: true,
        electronAPI: api,
      })
    );

    await waitFor(() => expect(result.current.state.status).toBe('error'));

    act(() => {
      result.current.retry();
    });

    await waitFor(() => expect(result.current.state.status).toBe('ready'));

    await act(async () => {
      await result.current.deleteItem('translations', 'en');
    });
    expect(result.current.state.status).toBe('ready');
    if (result.current.state.status === 'ready') {
      expect(result.current.state.snapshot).toEqual(snap);
      expect(result.current.state.mutatingKey).toBeNull();
      expect(result.current.state.mutationError).toContain('EBUSY');
    }

    act(() => {
      result.current.dismissMutationError();
    });
    if (result.current.state.status === 'ready') {
      expect(result.current.state.mutationError).toBeNull();
    }

    await act(async () => {
      await result.current.cleanDeployed();
    });
    if (result.current.state.status === 'ready') {
      expect(result.current.state.snapshot).toEqual(snap);
      expect(result.current.state.mutatingKey).toBeNull();
      expect(result.current.state.mutationError).toContain('locked');
    }
  });

  it('auto-refreshes when a task for (gameKey, addonId) completes', async () => {
    let listener: ((event: AddonTaskEvent) => void) | null = null;
    const listGameAddonItems = vi
      .fn<NonNullable<ElectronAPI['listGameAddonItems']>>()
      .mockResolvedValueOnce(makeSnapshot('g1', 'addon-a', []))
      .mockResolvedValueOnce(makeSnapshot('g1', 'addon-a', ['en']));
    const onAddonTaskEvent = vi.fn((cb: (event: AddonTaskEvent) => void) => {
      listener = cb;
      return () => {
        listener = null;
      };
    });

    const api: Partial<ElectronAPI> = { listGameAddonItems, onAddonTaskEvent };
    const { result } = renderHook(() =>
      useGameAddonItems({
        gameKey: 'g1',
        addonId: 'addon-a',
        enabled: true,
        electronAPI: api,
      })
    );

    await waitFor(() => expect(result.current.state.status).toBe('ready'));
    expect(listGameAddonItems).toHaveBeenCalledTimes(1);

    await act(async () => {
      listener?.({
        seq: 1,
        task: {
          taskId: 't1',
          seq: 1,
          gameKey: 'g1',
          addonId: 'addon-a',
          addonName: 'Addon A',
          actionId: 'translate',
          actionLabel: 'Translate',
          status: 'completed',
          createdAt: 1,
          startedAt: 2,
          finishedAt: 3,
          mutatesGameFiles: true,
          cancellable: true,
        },
      });
    });

    await waitFor(() => expect(listGameAddonItems).toHaveBeenCalledTimes(2));
    if (result.current.state.status === 'ready') {
      expect(result.current.state.snapshot.categories[0].items.map((i) => i.id)).toEqual(['en']);
    }
  });
});
