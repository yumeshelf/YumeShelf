import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { NormalizedSaveDto } from '@yumeshelf/engine/types';
import { IpcDomainError } from '../../../shared/ipc-error';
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
    expect(result.current.jobState).toEqual({
      status: 'error',
      message: expect.stringMatching(/translation timed out/i),
    });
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

  it('covers exhaustive TranslationJobState lifecycle transitions (idle, translating, rate-limited, notice, error, cancel, retry, file-switch)', async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = createSaveEditorStore('game-1');
    store.setFileLoaded(createDto('slot1.rpgsave'));

    let capturedJobId = '';
    let resolveBatch!: (val: Record<string, string>) => void;
    let rejectBatch!: (err: unknown) => void;
    const translateBatch = vi.fn((_texts: string[], _lang: string, opts?: { jobId?: string }) => {
      capturedJobId = opts?.jobId ?? '';
      return new Promise<Record<string, string>>((res, rej) => {
        resolveBatch = res;
        rejectBatch = rej;
      });
    });

    const { api, emitProgress } = createApi({ translateBatch });

    const { result, rerender } = renderHook(
      ({ activeFileName }) =>
        useSaveTranslationJob({
          gameKey: 'game-1',
          activeFileName,
          store,
          dispatch: store,
          isTranslating: store.getSnapshot().isTranslating,
          translations: store.getSnapshot().translations,
          strings: EMPTY_STRINGS,
          currentLang: 'en',
          api,
        }),
      { initialProps: { activeFileName: 'slot1.rpgsave' } }
    );

    // 1. Initial idle
    expect(result.current.jobState).toEqual({ status: 'idle' });

    // 2. idle -> translating -> rate-limited -> translating -> notice -> idle (after 2500ms)
    act(() => {
      void result.current.handleTranslate();
    });
    expect(result.current.jobState).toEqual({ status: 'translating', current: 0, total: 1 });
    expect(store.getSnapshot().isTranslating).toBe(true);

    act(() => {
      emitProgress({
        jobId: capturedJobId,
        completed: 0,
        total: 1,
        status: 'rate-limited',
        retryAfterMs: 1000,
      });
    });
    expect(result.current.jobState).toEqual({ status: 'rate-limited', current: 0, total: 1 });

    act(() => {
      emitProgress({
        jobId: capturedJobId,
        completed: 1,
        total: 1,
        status: 'translating',
      });
    });
    expect(result.current.jobState).toEqual({ status: 'translating', current: 1, total: 1 });

    await act(async () => {
      resolveBatch({ Gold: 'ゴールド' });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(store.getSnapshot().isTranslating).toBe(false);
    expect(result.current.jobState).toEqual({
      status: 'notice',
      message: 'All labels translated',
    });

    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(result.current.jobState).toEqual({ status: 'idle' });

    // 3. Already translated -> immediate notice -> idle after 2500ms
    await act(async () => {
      await result.current.handleTranslate();
    });
    expect(result.current.jobState).toEqual({
      status: 'notice',
      message: 'All labels translated',
    });
    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(result.current.jobState).toEqual({ status: 'idle' });

    // 4. Error settlement keeps error payload mounted; retry clears to translating; cancel resets to idle
    act(() => {
      store.setFileLoaded({
        ...createDto('slot2.rpgsave'),
        fields: [
          { id: 'v:2', tabId: 'variables', key: '2', label: 'Silver', value: 50, type: 'number' },
        ],
      });
    });
    rerender({ activeFileName: 'slot2.rpgsave' });

    act(() => {
      void result.current.handleTranslate();
    });
    expect(result.current.jobState).toEqual({ status: 'translating', current: 0, total: 1 });

    await act(async () => {
      rejectBatch(
        new IpcDomainError({
          code: 'MODEL_MISSING',
          domain: 'translator',
          name: 'TranslationError',
          message: 'Missing models',
          meta: { missingPairs: ['ja-en'] },
        })
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(store.getSnapshot().isTranslating).toBe(false);
    expect(result.current.jobState.status).toBe('error');
    if (result.current.jobState.status === 'error') {
      expect(result.current.jobState.message).toContain('ja-en');
    }

    // Retry from error transitions cleanly to translating, then user cancel returns to idle
    act(() => {
      void result.current.handleTranslate();
    });
    expect(result.current.jobState).toEqual({ status: 'translating', current: 0, total: 1 });

    act(() => {
      result.current.handleCancel();
    });
    expect(store.getSnapshot().isTranslating).toBe(false);
    expect(result.current.jobState).toEqual({ status: 'idle' });

    // 5. AbortError rejection settles silently to idle without error payload
    act(() => {
      void result.current.handleTranslate();
    });
    await act(async () => {
      const abortErr = new Error('Cancelled');
      abortErr.name = 'AbortError';
      rejectBatch(abortErr);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.jobState).toEqual({ status: 'idle' });

    // 6. Active translating/rate-limited resets to idle on file switch
    act(() => {
      void result.current.handleTranslate();
      emitProgress({
        jobId: capturedJobId,
        completed: 0,
        total: 1,
        status: 'rate-limited',
      });
    });
    expect(result.current.jobState.status).toBe('rate-limited');
    rerender({ activeFileName: 'slot3.rpgsave' });
    expect(result.current.jobState).toEqual({ status: 'idle' });

    errorSpy.mockRestore();
  });

  it('progressively loads unloaded tabs before translating labels across all tabs', async () => {
    const store = createSaveEditorStore('game-lazy');
    store.setFileLoaded({
      gameKey: 'game-lazy',
      fileName: 'multi.json',
      strategy: 'json',
      lazyTabs: true,
      tabs: [
        { id: 'slot_0', label: 'Slot 1', count: 1, loaded: true },
        { id: 'slot_1', label: 'Slot 2', count: undefined, loaded: false },
      ],
      fields: [
        { id: 'slot_0:gold', tabId: 'slot_0', key: 'gold', label: 'Gold', value: 100, type: 'number' },
      ],
    });

    const loadSaveTab = vi.fn().mockResolvedValue({
      gameKey: 'game-lazy',
      fileName: 'multi.json',
      tabId: 'slot_1',
      fields: [
        { id: 'slot_1:hp', tabId: 'slot_1', key: 'hp', label: 'Health', value: 50, type: 'number' },
      ],
      count: 1,
    });
    const { api } = createApi({
      loadSaveTab,
      translateBatch: vi.fn().mockResolvedValue({ Gold: 'Or', Health: 'Sante' }),
    });

    const { result } = renderHook(() =>
      useSaveTranslationJob({
        gameKey: 'game-lazy',
        activeFileName: 'multi.json',
        store,
        dispatch: store,
        isTranslating: false,
        translations: {},
        strings: EMPTY_STRINGS,
        currentLang: 'fr',
        targetLang: 'fr',
        api,
      })
    );

    await act(async () => {
      await result.current.handleTranslate();
    });

    expect(loadSaveTab).toHaveBeenCalledTimes(1);
    expect(api.translateBatch).toHaveBeenCalledWith(
      ['Gold', 'Health'],
      'fr',
      expect.objectContaining({ jobId: expect.any(String) })
    );
    expect(store.getSnapshot().translations).toEqual({ Gold: 'Or', Health: 'Sante' });
  });

  it('deduplicates and sends only contextLabel to translateBatch when fields carry contextLabel', async () => {
    const store = createSaveEditorStore('game-ctx');
    store.setFileLoaded({
      gameKey: 'game-ctx',
      fileName: 'save.json',
      strategy: 'pure-json',
      tabs: [{ id: 'cg', label: 'cg', count: 2 }],
      fields: [
        {
          id: 'cg:[0].id',
          tabId: 'cg',
          key: '[0].id',
          label: '羅慕希亞調教 · id',
          contextLabel: '羅慕希亞調教',
          value: 1,
          type: 'number',
        },
        {
          id: 'cg:[0].unlock',
          tabId: 'cg',
          key: '[0].unlock',
          label: '羅慕希亞調教 · unlock',
          contextLabel: '羅慕希亞調教',
          value: true,
          type: 'boolean',
        },
      ],
    });
    const { api } = createApi({
      translateBatch: vi.fn().mockResolvedValue({ '羅慕希亞調教': 'Romuxia Training' }),
    });

    const { result } = renderHook(() =>
      useSaveTranslationJob({
        gameKey: 'game-ctx',
        activeFileName: 'save.json',
        store,
        dispatch: store,
        isTranslating: false,
        translations: {},
        strings: EMPTY_STRINGS,
        currentLang: 'en',
        targetLang: 'en',
        api,
      })
    );

    await act(async () => {
      await result.current.handleTranslate();
    });

    expect(api.translateBatch).toHaveBeenCalledWith(
      ['羅慕希亞調教'],
      'en',
      expect.objectContaining({ jobId: expect.any(String) })
    );
  });
});
