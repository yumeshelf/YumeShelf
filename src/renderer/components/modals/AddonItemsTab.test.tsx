import React, { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { GameAddonItemsSnapshot } from '@yumeshelf/addons';
import enPack from '../../../locales/builtins/en.json';
import type { LocaleStrings } from '../../i18n/locale-strings';
import type { GameAddonItemsState } from '../../hooks/useGameAddonItems';
import { AddonItemsTab, formatBytes } from './AddonItemsTab';

const strings = enPack.strings as unknown as LocaleStrings;

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSnapshot(opts?: {
  hasPersistedDeployment?: boolean;
  items?: readonly { id: string; label: string; sizeBytes?: number; fileCount?: number; isActive?: boolean }[];
  extraCategory?: boolean;
  description?: string;
}): GameAddonItemsSnapshot {
  const items = opts?.items ?? [
    { id: 'en', label: 'English', sizeBytes: 1024, fileCount: 3, isActive: true },
    { id: 'vi', label: 'Vietnamese', sizeBytes: 1_048_576, fileCount: 4, isActive: false },
  ];
  const categories: GameAddonItemsSnapshot['categories'] = [
    {
      categoryId: 'translations',
      label: 'Translations',
      kind: 'directory-pattern',
      ...(opts?.description !== undefined ? { description: opts.description } : {}),
      items: items.map((item) => ({
        id: item.id,
        label: item.label,
        relPath: `translations/${item.id}`,
        root: 'gameDir',
        sizeBytes: item.sizeBytes ?? 1024,
        fileCount: item.fileCount ?? 1,
        isActive: item.isActive ?? false,
      })),
    },
    ...(opts?.extraCategory
      ? [
          {
            categoryId: 'cache',
            label: 'Cache',
            kind: 'path' as const,
            items: [
              {
                id: 'main-cache',
                label: 'Main Cache',
                relPath: 'cache',
                root: 'addonDataDir' as const,
                sizeBytes: 1023,
                fileCount: 2,
                isActive: false,
              },
            ],
          },
        ]
      : []),
  ];
  return {
    gameKey: 'g1',
    addonId: 'addon-1',
    hasPersistedDeployment: opts?.hasPersistedDeployment ?? true,
    categories,
  };
}

describe('AddonItemsTab', () => {
  it('formats byte sizes accurately for boundary values', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(1_048_576)).toBe('1 MB');
  });

  it('moves focus to surviving neighbor on deleting 1 of 2 items and to empty state on deleting last item', async () => {
    const deleteDeferred1 = createDeferred<GameAddonItemsSnapshot>();
    const deleteDeferred2 = createDeferred<GameAddonItemsSnapshot>();
    const onDeleteItem = vi
      .fn()
      .mockImplementationOnce(() => deleteDeferred1.promise)
      .mockImplementationOnce(() => deleteDeferred2.promise);

    function Harness() {
      const [state, setState] = useState<GameAddonItemsState>({
        status: 'ready',
        snapshot: makeSnapshot(),
        mutatingKey: null,
        mutationError: null,
      });
      return (
        <AddonItemsTab
          state={state}
          isGameRunning={false}
          strings={strings}
          onDeleteItem={async (catId, itemId) => {
            setState((prev) =>
              prev.status === 'ready'
                ? { ...prev, mutatingKey: `${catId}:${itemId}`, mutationError: null }
                : prev
            );
            const nextSnap = await onDeleteItem(catId, itemId);
            setState({
              status: 'ready',
              snapshot: nextSnap,
              mutatingKey: null,
              mutationError: null,
            });
          }}
          onCleanDeployed={vi.fn()}
          onRetry={vi.fn()}
          onDismissMutationError={vi.fn()}
        />
      );
    }

    render(<Harness />);

    const deleteEn = screen.getByTestId('addon-item-delete-translations-en');
    deleteEn.focus();
    fireEvent.click(deleteEn);
    fireEvent.click(screen.getByTestId('addon-items-confirm-submit-btn'));

    await act(async () => {
      deleteDeferred1.resolve(
        makeSnapshot({
          items: [{ id: 'vi', label: 'Vietnamese', sizeBytes: 1_048_576, fileCount: 4 }],
        })
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const deleteVi = screen.getByTestId('addon-item-delete-translations-vi');
    expect(document.activeElement).toBe(deleteVi);

    fireEvent.click(deleteVi);
    fireEvent.click(screen.getByTestId('addon-items-confirm-submit-btn'));

    await act(async () => {
      deleteDeferred2.resolve(makeSnapshot({ items: [] }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const emptyEl = screen.getByTestId('addon-items-category-empty');
    expect(emptyEl).toHaveAttribute('tabindex', '-1');
    expect(document.activeElement).toBe(emptyEl);
  });

  it('moves focus to first category tab after Clean Add-on Files unmounts banner', async () => {
    const cleanDeferred = createDeferred<GameAddonItemsSnapshot>();

    function Harness() {
      const [state, setState] = useState<GameAddonItemsState>({
        status: 'ready',
        snapshot: makeSnapshot({ hasPersistedDeployment: true }),
        mutatingKey: null,
        mutationError: null,
      });
      return (
        <AddonItemsTab
          state={state}
          isGameRunning={false}
          strings={strings}
          onDeleteItem={vi.fn()}
          onCleanDeployed={async () => {
            setState((prev) =>
              prev.status === 'ready'
                ? { ...prev, mutatingKey: '__clean__', mutationError: null }
                : prev
            );
            const nextSnap = await cleanDeferred.promise;
            setState({
              status: 'ready',
              snapshot: nextSnap,
              mutatingKey: null,
              mutationError: null,
            });
          }}
          onRetry={vi.fn()}
          onDismissMutationError={vi.fn()}
        />
      );
    }

    render(<Harness />);
    const cleanBtn = screen.getByTestId('addon-items-clean-btn');
    cleanBtn.focus();
    fireEvent.click(cleanBtn);
    fireEvent.click(screen.getByTestId('addon-items-confirm-submit-btn'));

    await act(async () => {
      cleanDeferred.resolve(makeSnapshot({ hasPersistedDeployment: false }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.queryByTestId('addon-items-clean-banner')).toBeNull();
    const firstTab = screen.getByTestId('addon-items-category-tab-translations');
    expect(document.activeElement).toBe(firstTab);
    expect(document.activeElement).not.toBe(document.body);
  });

  it('keeps focus on surviving trigger button when delete rejects', async () => {
    const deleteDeferred = createDeferred<void>();

    function Harness() {
      const [state, setState] = useState<GameAddonItemsState>({
        status: 'ready',
        snapshot: makeSnapshot(),
        mutatingKey: null,
        mutationError: null,
      });
      return (
        <AddonItemsTab
          state={state}
          isGameRunning={false}
          strings={strings}
          onDeleteItem={async () => {
            setState((prev) =>
              prev.status === 'ready'
                ? { ...prev, mutatingKey: 'translations:en', mutationError: null }
                : prev
            );
            try {
              await deleteDeferred.promise;
            } catch (err) {
              setState((prev) =>
                prev.status === 'ready'
                  ? {
                      ...prev,
                      mutatingKey: null,
                      mutationError: err instanceof Error ? err.message : 'failed',
                    }
                  : prev
              );
            }
          }}
          onCleanDeployed={vi.fn()}
          onRetry={vi.fn()}
          onDismissMutationError={vi.fn()}
        />
      );
    }

    render(<Harness />);
    const deleteEn = screen.getByTestId('addon-item-delete-translations-en');
    deleteEn.focus();
    fireEvent.click(deleteEn);
    fireEvent.click(screen.getByTestId('addon-items-confirm-submit-btn'));

    await act(async () => {
      deleteDeferred.reject(new Error('Permission denied'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByTestId('addon-items-mutation-error')).toHaveTextContent('Permission denied');
    expect(document.activeElement).toBe(deleteEn);
    expect(document.activeElement).not.toBe(document.body);
  });

  it('uses aria-disabled (focusable) on delete buttons and ignores clicks while game is running', () => {
    const onDeleteItem = vi.fn();
    render(
      <AddonItemsTab
        state={{
          status: 'ready',
          snapshot: makeSnapshot(),
          mutatingKey: null,
          mutationError: null,
        }}
        isGameRunning={true}
        strings={strings}
        onDeleteItem={onDeleteItem}
        onCleanDeployed={vi.fn()}
        onRetry={vi.fn()}
        onDismissMutationError={vi.fn()}
      />
    );

    const deleteEn = screen.getByTestId('addon-item-delete-translations-en') as HTMLButtonElement;
    expect(deleteEn).toHaveAttribute('aria-disabled', 'true');
    expect(deleteEn.disabled).toBe(false);
    deleteEn.focus();
    expect(document.activeElement).toBe(deleteEn);

    fireEvent.click(deleteEn);
    expect(screen.queryByTestId('addon-items-confirm-submit-btn')).toBeNull();
    expect(onDeleteItem).not.toHaveBeenCalled();
  });

  it('clears pending focus intent without stealing focus if user switches category while delete is in flight', async () => {
    const deleteDeferred = createDeferred<GameAddonItemsSnapshot>();

    function Harness() {
      const [state, setState] = useState<GameAddonItemsState>({
        status: 'ready',
        snapshot: makeSnapshot({ extraCategory: true }),
        mutatingKey: null,
        mutationError: null,
      });
      return (
        <AddonItemsTab
          state={state}
          isGameRunning={false}
          strings={strings}
          onDeleteItem={async () => {
            setState((prev) =>
              prev.status === 'ready'
                ? { ...prev, mutatingKey: 'translations:en', mutationError: null }
                : prev
            );
            const nextSnap = await deleteDeferred.promise;
            setState({
              status: 'ready',
              snapshot: nextSnap,
              mutatingKey: null,
              mutationError: null,
            });
          }}
          onCleanDeployed={vi.fn()}
          onRetry={vi.fn()}
          onDismissMutationError={vi.fn()}
        />
      );
    }

    render(<Harness />);
    fireEvent.click(screen.getByTestId('addon-item-delete-translations-en'));
    fireEvent.click(screen.getByTestId('addon-items-confirm-submit-btn'));

    const cacheTab = screen.getByTestId('addon-items-category-tab-cache');
    cacheTab.focus();
    fireEvent.click(cacheTab);

    await act(async () => {
      deleteDeferred.resolve(
        makeSnapshot({
          extraCategory: true,
          items: [{ id: 'vi', label: 'Vietnamese' }],
        })
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(document.activeElement).toBe(cacheTab);
  });

  it('renders activeCategory.description above item list and inside item-delete confirmation modal, and omits when absent', () => {
    const { rerender } = render(
      <AddonItemsTab
        state={{
          status: 'ready',
          snapshot: makeSnapshot(),
          mutatingKey: null,
          mutationError: null,
        }}
        isGameRunning={false}
        strings={strings}
        onDeleteItem={vi.fn()}
        onCleanDeployed={vi.fn()}
        onRetry={vi.fn()}
        onDismissMutationError={vi.fn()}
      />
    );
    expect(screen.queryByTestId('addon-items-category-description-translations')).toBeNull();

    rerender(
      <AddonItemsTab
        state={{
          status: 'ready',
          snapshot: makeSnapshot({ description: 'Shared across games using this add-on.' }),
          mutatingKey: null,
          mutationError: null,
        }}
        isGameRunning={false}
        strings={strings}
        onDeleteItem={vi.fn()}
        onCleanDeployed={vi.fn()}
        onRetry={vi.fn()}
        onDismissMutationError={vi.fn()}
      />
    );
    expect(
      screen.getByTestId('addon-items-category-description-translations')
    ).toHaveTextContent('Shared across games using this add-on.');

    fireEvent.click(screen.getByTestId('addon-item-delete-translations-en'));
    const allNotices = screen.getAllByText('Shared across games using this add-on.');
    expect(allNotices).toHaveLength(2);
  });
});
