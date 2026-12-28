import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElectronAPI, HiddenGameIpcItem } from '../../../shared/types/ipc';
import { LibraryStateProvider } from '../../context/LibraryStateContext';
import { createUiRuntimeState } from '../../state/ui-runtime-state';
import { resolveStringsFromState, type LocaleStrings } from '../../i18n/locale-strings';
import { HiddenItemsModal } from './HiddenItemsModal';

const TEST_STRINGS: LocaleStrings = {
  ...resolveStringsFromState('en', null),
  hidden_items_label: 'Hidden Items',
  hidden_items_empty: 'No hidden items.',
  hidden_items_remove: 'Show in Library',
  hidden_items_auto_badge: 'Auto',
};

const SAMPLE_ITEM: HiddenGameIpcItem = {
  gameKey: 'C:\\Users\\alice\\Games\\SecretGame',
  name: 'Secret Game',
  folderPath: 'C:\\Users\\alice\\Games\\SecretGame',
  exePath: 'C:\\Users\\alice\\Games\\SecretGame\\Game.exe',
  hiddenAt: 1700000000000,
  hiddenReason: 'manual',
};

describe('HiddenItemsModal', () => {
  const originalApi = window.electronAPI;
  let portalRoot: HTMLDivElement;

  beforeEach(() => {
    portalRoot = document.createElement('div');
    portalRoot.id = 'portal-root';
    document.body.appendChild(portalRoot);
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: undefined,
    });
  });

  afterEach(() => {
    portalRoot.remove();
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: originalApi,
    });
    vi.restoreAllMocks();
  });

  it('loads and unhides items via injected electronAPI prop without window.electronAPI', async () => {
    const listHiddenGames = vi.fn().mockResolvedValue([SAMPLE_ITEM]);
    const unhideGame = vi.fn().mockResolvedValue({ ok: true });
    const getGames = vi.fn().mockResolvedValue([]);
    const onShowToast = vi.fn();
    const store = createUiRuntimeState();
    const setAllGamesSpy = vi.spyOn(store, 'setAllGames');
    const mockApi = { listHiddenGames, unhideGame, getGames } as unknown as ElectronAPI;

    render(
      <LibraryStateProvider store={store}>
        <HiddenItemsModal
          isOpen
          onClose={vi.fn()}
          strings={TEST_STRINGS}
          onShowToast={onShowToast}
          electronAPI={mockApi}
        />
      </LibraryStateProvider>
    );

    expect(await screen.findByText('Secret Game')).toBeInTheDocument();
    expect(listHiddenGames).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Show in Library' }));
    await waitFor(() => {
      expect(unhideGame).toHaveBeenCalledWith(SAMPLE_ITEM.gameKey);
      expect(setAllGamesSpy).toHaveBeenCalledWith([]);
      expect(onShowToast).toHaveBeenCalledWith('Restored "Secret Game" to library');
    });
  });

  it('sanitizes and logs loadItems catch error in both console.error and alert text', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const err = new Error('ENOENT reading C:\\Users\\alice\\hidden.json');
    err.stack = 'Error: ENOENT reading C:\\Users\\alice\\hidden.json\n  at load';
    const mockApi = {
      listHiddenGames: vi.fn().mockRejectedValue(err),
    } as unknown as ElectronAPI;

    render(
      <HiddenItemsModal isOpen onClose={vi.fn()} strings={TEST_STRINGS} electronAPI={mockApi} />
    );

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('<USER_DIR>');
    expect(alert.textContent).not.toContain('alice');
    expect(errorSpy).toHaveBeenCalledWith(
      '[HiddenItemsModal] Failed to load hidden items:',
      expect.objectContaining({
        error: expect.stringContaining('<USER_DIR>'),
        stack: expect.stringContaining('<USER_DIR>'),
      })
    );
    const meta = errorSpy.mock.calls[0][1] as { error: string; stack?: string };
    expect(meta.error).not.toContain('alice');
    expect(meta.stack).not.toContain('alice');
  });

  it('sanitizes and logs handleRemove !res?.ok failure in both console.warn and alert text', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mockApi = {
      listHiddenGames: vi.fn().mockResolvedValue([SAMPLE_ITEM]),
      unhideGame: vi.fn().mockResolvedValue({
        ok: false,
        error: 'Denied at C:\\Users\\alice\\library.json',
      }),
    } as unknown as ElectronAPI;

    render(
      <HiddenItemsModal isOpen onClose={vi.fn()} strings={TEST_STRINGS} electronAPI={mockApi} />
    );

    expect(await screen.findByText('Secret Game')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show in Library' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('<USER_DIR>');
    expect(alert.textContent).not.toContain('alice');
    expect(warnSpy).toHaveBeenCalledWith(
      '[HiddenItemsModal] Failed to remove item from hidden list:',
      expect.objectContaining({
        gameKey: expect.stringContaining('<USER_DIR>'),
        error: expect.stringContaining('<USER_DIR>'),
      })
    );
    const meta = warnSpy.mock.calls[0][1] as { gameKey: string; error: string };
    expect(meta.gameKey).not.toContain('alice');
    expect(meta.error).not.toContain('alice');
  });

  it('sanitizes and logs handleRemove catch error in both console.error and alert text', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const err = new Error('Write failed at /Users/bob/library.json');
    err.stack = 'Error: Write failed at /Users/bob/library.json\n  at unhide';
    const mockApi = {
      listHiddenGames: vi.fn().mockResolvedValue([SAMPLE_ITEM]),
      unhideGame: vi.fn().mockRejectedValue(err),
    } as unknown as ElectronAPI;

    render(
      <HiddenItemsModal isOpen onClose={vi.fn()} strings={TEST_STRINGS} electronAPI={mockApi} />
    );

    expect(await screen.findByText('Secret Game')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show in Library' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('<USER_DIR>');
    expect(alert.textContent).not.toContain('bob');
    expect(errorSpy).toHaveBeenCalledWith(
      '[HiddenItemsModal] Failed to remove item from hidden list:',
      expect.objectContaining({
        gameKey: expect.stringContaining('<USER_DIR>'),
        error: expect.stringContaining('<USER_DIR>'),
        stack: expect.stringContaining('<USER_DIR>'),
      })
    );
    const meta = errorSpy.mock.calls[0][1] as { gameKey: string; error: string; stack?: string };
    expect(meta.gameKey).not.toContain('alice');
    expect(meta.error).not.toContain('bob');
    expect(meta.stack).not.toContain('bob');
  });
});
