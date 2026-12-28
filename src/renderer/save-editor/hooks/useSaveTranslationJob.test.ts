import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { NormalizedSaveDto } from '@yumeshelf/engine/types';
import type {
  ElectronAPI,
  SaveEditorTranslateProgressPayload,
} from '../../../shared/types/ipc';
import type { LocaleStrings } from '../../i18n/locale-strings';
import { createSaveEditorStore } from '../store/save-editor-store';
import {
  DEFAULT_RETRY_AFTER_MAX_MS,
  DEFAULT_WATCHDOG_TIMEOUT_MS,
  normalizeTimeoutMs,
  useSaveTranslationJob,
} from './useSaveTranslationJob';

const EMPTY_STRINGS = {} as LocaleStrings;

function createDto(fileName = 'slot1.rpgsave'): NormalizedSaveDto {
  return {
    gameKey: 'game-1',
    fileName,
    strategy: 'rpg-maker-mv',
    tabs: [{ id: 'variables', label: 'Variables', count: 1 }],
    fields: [
      { id: 'v:1', tabId: 'variables', key: '1', label: 'Gold', value: 100, type: 'number' },
    ],
  };
}

function createApi(overrides: Partial<ElectronAPI> = {}) {
  const listeners = new Set<(payload: SaveEditorTranslateProgressPayload) => void>();
  const api = {
    translateBatch: vi.fn(() => new Promise<Record<string, string>>(() => {})),
    cancelTranslateBatch: vi.fn().mockResolvedValue({ cancelled: true }),
    onTranslateProgress: vi.fn((cb: (payload: SaveEditorTranslateProgressPayload) => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    }),
    ...overrides,
  } as unknown as ElectronAPI;

  return {
    api,
    emitProgress: (payload: SaveEditorTranslateProgressPayload) => {
      for (const cb of [...listeners]) cb(payload);
    },
  };
}

describe('useSaveTranslationJob', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('normalizes invalid timeouts (NaN, -1, Infinity) to defaults while preserving 0', () => {
    expect(normalizeTimeoutMs(undefined, DEFAULT_WATCHDOG_TIMEOUT_MS)).toBe(30_000);
    expect(normalizeTimeoutMs(NaN, DEFAULT_WATCHDOG_TIMEOUT_MS)).toBe(30_000);
    expect(normalizeTimeoutMs(-1, DEFAULT_WATCHDOG_TIMEOUT_MS)).toBe(30_000);
    expect(normalizeTimeoutMs(Infinity, DEFAULT_WATCHDOG_TIMEOUT_MS)).toBe(30_000);
    expect(normalizeTimeoutMs(-Infinity, DEFAULT_WATCHDOG_TIMEOUT_MS)).toBe(30_000);
    expect(normalizeTimeoutMs(0, DEFAULT_WATCHDOG_TIMEOUT_MS)).toBe(0);

    expect(normalizeTimeoutMs(undefined, DEFAULT_RETRY_AFTER_MAX_MS)).toBe(60_000);
    expect(normalizeTimeoutMs(NaN, DEFAULT_RETRY_AFTER_MAX_MS)).toBe(60_000);
    expect(normalizeTimeoutMs(-1, DEFAULT_RETRY_AFTER_MAX_MS)).toBe(60_000);
    expect(normalizeTimeoutMs(Infinity, DEFAULT_RETRY_AFTER_MAX_MS)).toBe(60_000);
    expect(normalizeTimeoutMs(0, DEFAULT_RETRY_AFTER_MAX_MS)).toBe(0);
  });

  it('guards against same-tick double invocation before React commits isTranslating', async () => {
    const store = createSaveEditorStore('game-1');
    store.setFileLoaded(createDto());
    const { api } = createApi();

    const { result } = renderHook(() =>
      useSaveTranslationJob({
        gameKey: 'game-1',
        activeFileName: 'slot1.rpgsave',
        store,
        dispatch: store,
        isTranslating: false,
        translations: {},
        strings: EMPTY_STRINGS,
        currentLang: 'en',
        api,
      })
    );

    await act(async () => {
      void result.current.handleTranslate();
      void result.current.handleTranslate();
    });

    expect(api.translateBatch).toHaveBeenCalledTimes(1);
  });

  it('clamps rate-limited retryAfterMs by injectable retryAfterMaxMs and warns with sanitized paths on watchdog timeout', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const rawUserPath = 'C:\\Users\\Alice\\Games\\slot1.rpgsave';
    const store = createSaveEditorStore('C:\\Users\\Alice\\Games\\MyGame');
    store.setFileLoaded(createDto(rawUserPath));

    let capturedJobId = '';
    const { api, emitProgress } = createApi({
      translateBatch: vi.fn((_texts: string[], _lang: string, opts?: { jobId?: string }) => {
        capturedJobId = opts?.jobId ?? '';
        return new Promise<Record<string, string>>(() => {});
      }),
    });

    const { result } = renderHook(() =>
      useSaveTranslationJob({
        gameKey: 'C:\\Users\\Alice\\Games\\MyGame',
        activeFileName: rawUserPath,
        store,
        dispatch: store,
        isTranslating: false,
        translations: {},
        strings: EMPTY_STRINGS,
        currentLang: 'en',
        api,
        watchdogTimeoutMs: 1_000,
        retryAfterMaxMs: 500,
      })
    );

    act(() => {
      void result.current.handleTranslate();
    });

    // Emit rate-limited heartbeat with retryAfterMs = 99999 -> clamped to 500ms -> window = 1000 + 500 = 1500ms
    act(() => {
      emitProgress({
        jobId: capturedJobId,
        completed: 0,
        total: 1,
        status: 'rate-limited',
        retryAfterMs: 99_999,
      });
    });

    // At 1499ms watchdog must NOT have fired yet
    act(() => {
      vi.advanceTimersByTime(1_499);
    });
    expect(api.cancelTranslateBatch).not.toHaveBeenCalled();

    // At 1500ms watchdog fires and logs sanitized structured warning
    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
    });

    expect(api.cancelTranslateBatch).toHaveBeenCalledTimes(1);
    expect(result.current.translationError).toMatch(/translation timed out/i);
    expect(warnSpy).toHaveBeenCalledWith(
      '[useSaveTranslationJob] Translation watchdog timeout:',
      expect.objectContaining({
        targetLang: 'en',
        timeoutMs: 1_500,
      })
    );
    const loggedJson = JSON.stringify(warnSpy.mock.calls[0]);
    expect(loggedJson).toContain('<USER_DIR>');
    expect(loggedJson).not.toContain('Alice');
  });

  it('falls back to 30_000ms watchdog and 60_000ms retryAfterMaxMs on invalid values (NaN, -1, Infinity)', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = createSaveEditorStore('game-1');
    store.setFileLoaded(createDto());

    let capturedJobId = '';
    const { api, emitProgress } = createApi({
      translateBatch: vi.fn((_texts: string[], _lang: string, opts?: { jobId?: string }) => {
        capturedJobId = opts?.jobId ?? '';
        return new Promise<Record<string, string>>(() => {});
      }),
    });

    const { result } = renderHook(() =>
      useSaveTranslationJob({
        gameKey: 'game-1',
        activeFileName: 'slot1.rpgsave',
        store,
        dispatch: store,
        isTranslating: false,
        translations: {},
        strings: EMPTY_STRINGS,
        currentLang: 'en',
        api,
        watchdogTimeoutMs: Number.NaN,
        retryAfterMaxMs: -1,
      })
    );

    act(() => {
      void result.current.handleTranslate();
    });

    act(() => {
      emitProgress({
        jobId: capturedJobId,
        completed: 0,
        total: 1,
        status: 'rate-limited',
        retryAfterMs: 120_000,
      });
    });

    // Window should be 30_000 + 60_000 = 90_000ms
    act(() => {
      vi.advanceTimersByTime(89_999);
    });
    expect(api.cancelTranslateBatch).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
    });
    expect(api.cancelTranslateBatch).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      '[useSaveTranslationJob] Translation watchdog timeout:',
      expect.objectContaining({ timeoutMs: 90_000 })
    );
  });

  it('preserves retryAfterMaxMs=0 and watchdogTimeoutMs=0 without substituting defaults', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = createSaveEditorStore('game-1');
    store.setFileLoaded(createDto());

    let capturedJobId = '';
    const { api, emitProgress } = createApi({
      translateBatch: vi.fn((_texts: string[], _lang: string, opts?: { jobId?: string }) => {
        capturedJobId = opts?.jobId ?? '';
        return new Promise<Record<string, string>>(() => {});
      }),
    });

    const { result } = renderHook(() =>
      useSaveTranslationJob({
        gameKey: 'game-1',
        activeFileName: 'slot1.rpgsave',
        store,
        dispatch: store,
        isTranslating: false,
        translations: {},
        strings: EMPTY_STRINGS,
        currentLang: 'en',
        api,
        watchdogTimeoutMs: 0,
        retryAfterMaxMs: 0,
      })
    );

    act(() => {
      void result.current.handleTranslate();
      emitProgress({
        jobId: capturedJobId,
        completed: 0,
        total: 1,
        status: 'rate-limited',
        retryAfterMs: 50_000,
      });
    });

    await act(async () => {
      vi.advanceTimersByTime(0);
      await Promise.resolve();
    });

    expect(api.cancelTranslateBatch).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      '[useSaveTranslationJob] Translation watchdog timeout:',
      expect.objectContaining({ timeoutMs: 0 })
    );
  });
});
