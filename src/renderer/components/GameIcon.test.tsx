import React from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElectronAPI, IpcIconPayload } from '../../shared/types/ipc';
import { GameIcon, MAX_ICON_CACHE_ENTRIES, clearIconUrlCache } from './GameIcon';

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('GameIcon LRU cache and generation guard', () => {
  const originalApi = window.electronAPI;

  beforeEach(() => {
    clearIconUrlCache();
  });

  afterEach(() => {
    clearIconUrlCache();
    window.electronAPI = originalApi;
    vi.restoreAllMocks();
  });

  it('evicts least-recently-used entries past MAX_ICON_CACHE_ENTRIES across direct-URL and async getIcon writes', async () => {
    const getIcon = vi.fn().mockImplementation(async (exePath: string): Promise<IpcIconPayload> => ({
      dataUrl: `data:image/png;base64,async-${encodeURIComponent(exePath)}`,
      fit: 'contain',
      source: 'ipc',
      debug: null,
    }));
    window.electronAPI = { ...originalApi, getIcon } as typeof window.electronAPI;

    // Seed 249 direct-URL entries (idx 0..248) and 1 async entry (idx 249) => capacity 250
    for (let i = 0; i < MAX_ICON_CACHE_ENTRIES - 1; i += 1) {
      const { unmount } = render(
        <GameIcon
          game={{
            name: `Game ${i}`,
            exePath: `C:/Games/g${i}.exe`,
            iconUrl: `data:image/png;base64,direct-${i}`,
          }}
        />
      );
      unmount();
    }

    const async249 = render(
      <GameIcon
        game={{
          name: 'Game 249',
          exePath: 'C:/Games/g249.exe',
        }}
      />
    );
    await waitFor(() => {
      expect(getIcon).toHaveBeenCalledWith('C:/Games/g249.exe');
      expect(async249.container.querySelector('img')?.getAttribute('src')).toBe(
        `data:image/png;base64,async-${encodeURIComponent('C:/Games/g249.exe')}`
      );
    });
    async249.unmount();
    getIcon.mockClear();

    // Touch g0 via cache-hit inside useEffect so g0 becomes most-recently-used and g1 becomes oldest
    const touch0 = render(<GameIcon game={{ name: 'Game 0', exePath: 'C:/Games/g0.exe' }} />);
    expect(touch0.container.querySelector('img')?.getAttribute('src')).toBe(
      'data:image/png;base64,direct-0'
    );
    touch0.unmount();
    expect(getIcon).not.toHaveBeenCalled();

    // Insert entry 250 via direct URL -> should evict g1, NOT g0
    const extra = render(
      <GameIcon
        game={{
          name: 'Game 250',
          exePath: 'C:/Games/g250.exe',
          iconUrl: 'data:image/png;base64,direct-250',
        }}
      />
    );
    extra.unmount();

    // g0 should still be cached (no IPC fetch)
    const check0 = render(<GameIcon game={{ name: 'Game 0', exePath: 'C:/Games/g0.exe' }} />);
    expect(check0.container.querySelector('img')?.getAttribute('src')).toBe(
      'data:image/png;base64,direct-0'
    );
    expect(getIcon).not.toHaveBeenCalled();
    check0.unmount();

    // g1 should have been evicted -> triggers async getIcon fetch
    const check1 = render(<GameIcon game={{ name: 'Game 1', exePath: 'C:/Games/g1.exe' }} />);
    await waitFor(() => {
      expect(getIcon).toHaveBeenCalledWith('C:/Games/g1.exe');
    });
    check1.unmount();
  });

  it('clears cached entries via clearIconUrlCache()', async () => {
    const getIcon = vi.fn().mockResolvedValue({
      dataUrl: 'data:image/png;base64,fresh',
      fit: 'contain',
      source: 'ipc',
    });
    window.electronAPI = { ...originalApi, getIcon } as typeof window.electronAPI;

    const first = render(
      <GameIcon
        game={{
          name: 'Cached',
          exePath: 'C:/Games/cached.exe',
          iconUrl: 'data:image/png;base64,initial',
        }}
      />
    );
    first.unmount();

    clearIconUrlCache();

    const second = render(<GameIcon game={{ name: 'Cached', exePath: 'C:/Games/cached.exe' }} />);
    await waitFor(() => {
      expect(getIcon).toHaveBeenCalledWith('C:/Games/cached.exe');
      expect(second.container.querySelector('img')?.getAttribute('src')).toBe(
        'data:image/png;base64,fresh'
      );
    });
    second.unmount();
  });

  it('emits sanitized console.warn on active api.getIcon rejection and renders fallback', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const err = new Error('ENOENT reading C:\\Users\\alice\\AppData\\icon.png');
    err.stack = 'Error: ENOENT reading C:\\Users\\alice\\AppData\\icon.png\n  at load';
    const getIcon = vi.fn().mockRejectedValue(err);
    window.electronAPI = { ...originalApi, getIcon } as typeof window.electronAPI;

    const { container } = render(
      <GameIcon game={{ name: 'Broken', exePath: 'C:\\Users\\alice\\Games\\broken.exe' }} />
    );

    await waitFor(() => {
      expect(container.querySelector('.game-icon-fallback')).toBeTruthy();
    });

    expect(warnSpy).toHaveBeenCalledWith(
      '[GameIcon] Failed to load game icon:',
      expect.objectContaining({
        exePath: expect.stringContaining('<USER_DIR>'),
        error: expect.stringContaining('<USER_DIR>'),
        stack: expect.stringContaining('<USER_DIR>'),
      })
    );
    const meta = warnSpy.mock.calls[0][1] as { exePath: string; error: string; stack?: string };
    expect(meta.exePath).not.toContain('alice');
    expect(meta.error).not.toContain('alice');
    expect(meta.stack).not.toContain('alice');
  });

  it('ignores stale in-flight api.getIcon resolution and rejection after clearIconUrlCache()', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const resolveDeferred = createDeferred<IpcIconPayload | null>();
    const rejectDeferred = createDeferred<IpcIconPayload | null>();

    const getIcon = vi
      .fn()
      .mockReturnValueOnce(resolveDeferred.promise)
      .mockReturnValueOnce(rejectDeferred.promise)
      .mockResolvedValue({
        dataUrl: 'data:image/png;base64,after-clear',
        fit: 'contain',
        source: 'ipc',
      });
    window.electronAPI = { ...originalApi, getIcon } as typeof window.electronAPI;

    const view1 = render(<GameIcon game={{ name: 'Stale Res', exePath: 'C:/Games/stale-res.exe' }} />);
    const view2 = render(<GameIcon game={{ name: 'Stale Rej', exePath: 'C:/Games/stale-rej.exe' }} />);

    clearIconUrlCache();

    await act(async () => {
      resolveDeferred.resolve({
        dataUrl: 'data:image/png;base64,stale-payload',
        fit: 'contain',
        source: 'ipc',
        debug: null,
      });
      rejectDeferred.reject(new Error('Stale error for C:\\Users\\alice\\stale.exe'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(view1.container.querySelector('img')).toBeNull();
    expect(view2.container.querySelector('.game-icon-fallback')).toBeTruthy();
    expect(warnSpy).not.toHaveBeenCalled();

    // Confirm stale resolution did NOT repopulate iconUrlCache
    view1.unmount();
    view2.unmount();
    const view3 = render(<GameIcon game={{ name: 'Stale Res', exePath: 'C:/Games/stale-res.exe' }} />);
    await waitFor(() => {
      expect(getIcon).toHaveBeenCalledTimes(3);
      expect(view3.container.querySelector('img')?.getAttribute('src')).toBe(
        'data:image/png;base64,after-clear'
      );
    });
    view3.unmount();
  });

  it('uses injected electronAPI prop without reading or mutating window.electronAPI', async () => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: undefined,
    });
    const getIcon = vi.fn().mockResolvedValue({
      dataUrl: 'data:image/png;base64,injected-icon',
      fit: 'cover',
      source: 'injected',
    });
    const mockApi = { getIcon } as unknown as ElectronAPI;

    const { container } = render(
      <GameIcon
        game={{ name: 'Injected', exePath: 'C:/Games/injected.exe' }}
        electronAPI={mockApi}
      />
    );

    await waitFor(() => {
      expect(getIcon).toHaveBeenCalledWith('C:/Games/injected.exe');
      expect(container.querySelector('img')?.getAttribute('src')).toBe(
        'data:image/png;base64,injected-icon'
      );
    });
  });
});
