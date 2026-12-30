import { useEffect, useRef, useState } from 'react';
import { isIpcDomainError } from '../../../shared/ipc-error';
import { sanitizeUserPaths } from '../../../shared/path-sanitizer';
import type { ElectronAPI } from '../../../shared/types/ipc';
import type { LocaleStrings } from '../../i18n/locale-strings';
import type { UiStorageAdapter } from '../../state/ui-runtime-state';
import { isCancellationError } from '../../utils/errors';
import {
  getTranslation,
  type ObservableSaveEditorStore,
  type SaveEditorActionDispatchers,
} from '../store/save-editor-store';
import { useProgressiveTabLoader } from './useProgressiveTabLoader';

export const DEFAULT_WATCHDOG_TIMEOUT_MS = 30_000;
export const DEFAULT_RETRY_AFTER_MAX_MS = 60_000;

export function normalizeTimeoutMs(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  const createAbortError = () =>
    typeof DOMException !== 'undefined'
      ? new DOMException('Aborted', 'AbortError')
      : new Error('Aborted');
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? createAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    // Late-rejection suppression on underlying IPC promise to eliminate unhandled rejections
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

function resolveLang(rawLang: string): string {
  return /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(rawLang) ? rawLang : 'en';
}

export interface UseSaveTranslationJobOptions {
  gameKey: string;
  activeFileName: string | null;
  store: ObservableSaveEditorStore;
  dispatch: SaveEditorActionDispatchers;
  isTranslating: boolean;
  translations: Readonly<Record<string, string>>;
  strings: LocaleStrings;
  currentLang: string;
  targetLang?: string;
  storage?: UiStorageAdapter;
  api: ElectronAPI | undefined;
  watchdogTimeoutMs?: number;
  jobTimeoutMs?: number;
  retryAfterMaxMs?: number;
}

export type TranslationJobState =
  | { readonly status: 'idle' }
  | { readonly status: 'translating'; readonly current: number; readonly total: number }
  | { readonly status: 'rate-limited'; readonly current: number; readonly total: number }
  | { readonly status: 'notice'; readonly message: string }
  | { readonly status: 'error'; readonly message: string };

export interface UseSaveTranslationJobResult {
  jobState: TranslationJobState;
  translateBtnRef: React.RefObject<HTMLButtonElement | null>;
  cancelBtnRef: React.RefObject<HTMLButtonElement | null>;
  handleTranslate: () => Promise<void>;
  handleCancel: () => void;
}

export function useSaveTranslationJob({
  gameKey,
  activeFileName,
  store,
  dispatch,
  isTranslating,
  translations,
  strings,
  currentLang,
  targetLang,
  storage,
  api,
  watchdogTimeoutMs,
  jobTimeoutMs,
  retryAfterMaxMs,
}: UseSaveTranslationJobOptions): UseSaveTranslationJobResult {
  const apiRef = useRef(api);
  apiRef.current = api;

  const [jobState, setJobState] = useState<TranslationJobState>({ status: 'idle' });

  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const translateAbortRef = useRef<AbortController | null>(null);
  const translateBtnRef = useRef<HTMLButtonElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const watchdogTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isWatchdogTimeoutRef = useRef(false);
  const activeJobIdRef = useRef<string | null>(null);
  const jobCounterRef = useRef<number>(0);
  const ownsBulkLoadRef = useRef(false);
  const { ensureAllTabsLoaded, cancelBulkLoad } = useProgressiveTabLoader({
    store,
    dispatch,
    api,
  });

  const cancelActiveTranslationJob = () => {
    const jobId = activeJobIdRef.current;
    activeJobIdRef.current = null;
    if (!jobId) return;
    const currentApi = apiRef.current;
    void currentApi?.cancelTranslateBatch?.({ jobId })?.catch((err: unknown) => {
      console.warn('[useSaveTranslationJob] Failed to cancel translation batch:', {
        jobId: sanitizeUserPaths(jobId),
        error: sanitizeUserPaths(err instanceof Error ? err.message : err),
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
    });
  };

  // Translation session teardown: fires ONLY on file switch (or unmount)
  useEffect(() => {
    return () => {
      if (watchdogTimerRef.current) {
        clearTimeout(watchdogTimerRef.current);
        watchdogTimerRef.current = null;
      }
      if (statusTimerRef.current) {
        clearTimeout(statusTimerRef.current);
        statusTimerRef.current = null;
      }
      isWatchdogTimeoutRef.current = false;
      cancelActiveTranslationJob();
      translateAbortRef.current?.abort();
      translateAbortRef.current = null;
      setJobState((prev) =>
        prev.status === 'translating' || prev.status === 'rate-limited'
          ? { status: 'idle' }
          : prev
      );
    };
  }, [activeFileName]);

  // Unmount Cleanup & Watchdog Teardown
  useEffect(
    () => () => {
      if (watchdogTimerRef.current) {
        clearTimeout(watchdogTimerRef.current);
        watchdogTimerRef.current = null;
      }
      if (statusTimerRef.current) {
        clearTimeout(statusTimerRef.current);
        statusTimerRef.current = null;
      }
      cancelActiveTranslationJob();
      translateAbortRef.current?.abort();
      translateAbortRef.current = null;
    },
    []
  );

  const showStatusNotice = (msg: string) => {
    if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    setJobState({ status: 'notice', message: msg });
    statusTimerRef.current = setTimeout(() => {
      setJobState((prev) => (prev.status === 'notice' ? { status: 'idle' } : prev));
      statusTimerRef.current = null;
    }, 2500);
  };

  const restoreFocusToTranslateTriggerIfOwned = () => {
    if (typeof document === 'undefined') return;
    const active = document.activeElement;
    const isOwnedByTranslateControls =
      active === translateBtnRef.current ||
      active === cancelBtnRef.current ||
      active === document.body ||
      active === document.documentElement ||
      active === null;
    if (isOwnedByTranslateControls) {
      translateBtnRef.current?.focus();
    }
  };

  const handleCancel = () => {
    if (watchdogTimerRef.current) {
      clearTimeout(watchdogTimerRef.current);
      watchdogTimerRef.current = null;
    }
    isWatchdogTimeoutRef.current = false;
    restoreFocusToTranslateTriggerIfOwned();
    cancelActiveTranslationJob();
    if (ownsBulkLoadRef.current) {
      ownsBulkLoadRef.current = false;
      cancelBulkLoad();
    }
    translateAbortRef.current?.abort();
    translateAbortRef.current = null;
    dispatch.setTranslating(false);
    setJobState({ status: 'idle' });
  };

  const handleTranslate = async () => {
    const initialStatus = store.getSnapshot().fileStatus;
    if (
      isTranslating ||
      translateAbortRef.current !== null ||
      initialStatus.state !== 'loaded'
    ) {
      return;
    }
    const controller = new AbortController();
    translateAbortRef.current = controller;
    let localTimedOut = false;
    let localWatchdogId: ReturnType<typeof setTimeout> | null = null;
    let unsubscribeProgress: (() => void) | undefined;
    const truncatedFileName = initialStatus.dto.fileName.slice(0, 80);
    const jobId = `${truncatedFileName}_${Date.now()}_${++jobCounterRef.current}`;
    activeJobIdRef.current = jobId;
    dispatch.setTranslating(true);
    setJobState({ status: 'idle' });

    const targetFileName = initialStatus.dto.fileName;
    let loadedFields = initialStatus.dto.fields;
    let liveLang = currentLang;
    const baseWatchdogMs = normalizeTimeoutMs(watchdogTimeoutMs, DEFAULT_WATCHDOG_TIMEOUT_MS);
    const maxRetryAfterMs = normalizeTimeoutMs(retryAfterMaxMs, DEFAULT_RETRY_AFTER_MAX_MS);
    let lastArmedWatchdogMs = baseWatchdogMs;

    try {
      if (initialStatus.dto.tabs.some((t) => t.loaded === false)) {
        ownsBulkLoadRef.current = true;
        try {
          await raceWithSignal(ensureAllTabsLoaded(), controller.signal);
        } finally {
          ownsBulkLoadRef.current = false;
        }
        const postTabLoadStatus = store.getSnapshot().fileStatus;
        if (
          controller.signal.aborted ||
          postTabLoadStatus.state !== 'loaded' ||
          postTabLoadStatus.dto.fileName !== targetFileName
        ) {
          return;
        }
        loadedFields = postTabLoadStatus.dto.fields;
      }

      const liveRawLang = targetLang || storage?.getItem('yumeshelf_lang') || 'en';
      liveLang = resolveLang(liveRawLang);
      const currentTranslations = store.getSnapshot().translations;
      const uniqueLabels = Array.from(
        new Set(
          loadedFields
            .map((f) =>
              (f.contextLabel || f.label || '')
                .replace(/[\r\n]+/g, ' ')
                .trim()
                .normalize('NFC')
            )
            .filter(
              (normLabel) =>
                Boolean(normLabel) &&
                !/^\d+$/.test(normLabel) &&
                !getTranslation(currentTranslations, normLabel) &&
                !getTranslation(translations, normLabel)
            )
        )
      );

      const translatableLabels = uniqueLabels
        .filter((label) => typeof label === 'string' && label.length > 0 && label.length <= 500)
        .slice(0, 10_000);

      if (translatableLabels.length === 0) {
        restoreFocusToTranslateTriggerIfOwned();
        const notice =
          uniqueLabels.length > 0
            ? strings.save_editor_no_translatable ||
              'No translatable labels (oversized fields skipped)'
            : strings.save_editor_all_translated || 'All labels translated';
        showStatusNotice(notice);
        return;
      }

      const currentApi = apiRef.current;
      if (!currentApi?.translateBatch) {
        throw new Error('translateBatch API unavailable');
      }

      setJobState({ status: 'translating', current: 0, total: translatableLabels.length });
      isWatchdogTimeoutRef.current = false;

      const armWatchdog = (timeoutWindowMs: number) => {
        if (localWatchdogId) {
          clearTimeout(localWatchdogId);
        }
        lastArmedWatchdogMs = timeoutWindowMs;
        localWatchdogId = setTimeout(() => {
          localTimedOut = true;
          isWatchdogTimeoutRef.current = true;
          cancelActiveTranslationJob();
          controller.abort(
            new Error('Translation watchdog timeout: inactivity threshold exceeded')
          );
        }, timeoutWindowMs);
        watchdogTimerRef.current = localWatchdogId;
      };

      armWatchdog(baseWatchdogMs);

      if (typeof currentApi.onTranslateProgress === 'function') {
        unsubscribeProgress = currentApi.onTranslateProgress((payload) => {
          if (payload.jobId !== activeJobIdRef.current || controller.signal.aborted) {
            return;
          }
          const liveStatusProgress = store.getSnapshot().fileStatus;
          if (
            liveStatusProgress.state !== 'loaded' ||
            liveStatusProgress.dto.fileName !== targetFileName
          ) {
            return;
          }
          if (payload.partialTranslations && Object.keys(payload.partialTranslations).length > 0) {
            dispatch.setTranslations(payload.partialTranslations);
          }
          setJobState({
            status: payload.status === 'rate-limited' ? 'rate-limited' : 'translating',
            current: payload.completed,
            total: payload.total,
          });

          const clampedRetryAfterMs =
            payload.status === 'rate-limited' && Number.isFinite(payload.retryAfterMs)
              ? Math.min(maxRetryAfterMs, Math.max(0, payload.retryAfterMs!))
              : 0;
          armWatchdog(baseWatchdogMs + clampedRetryAfterMs);
        });
      }

      const rawPromise = currentApi.translateBatch(translatableLabels, liveLang, {
        jobId,
        ...(jobTimeoutMs !== undefined ? { timeoutMs: jobTimeoutMs } : {}),
      });
      const batchResults = await raceWithSignal(rawPromise, controller.signal);

      const liveStatusPost = store.getSnapshot().fileStatus;
      if (
        !controller.signal.aborted &&
        liveStatusPost.state === 'loaded' &&
        liveStatusPost.dto.fileName === targetFileName
      ) {
        const resultKeys = batchResults ? Object.keys(batchResults) : [];
        if (resultKeys.length > 0) {
          dispatch.setTranslations(batchResults);
          restoreFocusToTranslateTriggerIfOwned();
          showStatusNotice(strings.save_editor_all_translated || 'All labels translated');
        } else if (uniqueLabels.length > 0) {
          restoreFocusToTranslateTriggerIfOwned();
          showStatusNotice(
            strings.save_editor_no_translatable ||
              'No translatable labels (oversized fields skipped)'
          );
        }
      }
    } catch (err) {
      if (translateAbortRef.current === controller) {
        if (!isCancellationError(err) || localTimedOut) {
          restoreFocusToTranslateTriggerIfOwned();
        }
        if (localTimedOut || isWatchdogTimeoutRef.current) {
          console.warn('[useSaveTranslationJob] Translation watchdog timeout:', {
            jobId: sanitizeUserPaths(jobId),
            gameKey: sanitizeUserPaths(gameKey),
            targetFileName: sanitizeUserPaths(targetFileName),
            targetLang: liveLang,
            timeoutMs: lastArmedWatchdogMs,
          });
          setJobState({
            status: 'error',
            message:
              'Translation timed out: inactivity threshold exceeded. Please check your network connection and retry.',
          });
        } else if (!isCancellationError(err)) {
          console.error('[useSaveTranslationJob] Translation batch failed:', {
            gameKey: sanitizeUserPaths(gameKey),
            targetFileName: sanitizeUserPaths(targetFileName),
            targetLang: liveLang,
            error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
            stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
          });
          if (isIpcDomainError(err)) {
            if (err.code === 'MODEL_MISSING') {
              const missingPairs = err.meta?.missingPairs;
              if (missingPairs && missingPairs.length > 0) {
                setJobState({
                  status: 'error',
                  message: (
                    strings.save_editor_bergamot_model_missing ||
                    'Offline translation models missing ({pairs}). Open Settings > Save Editor to download them.'
                  ).replace('{pairs}', missingPairs.join(', ')),
                });
              } else {
                setJobState({
                  status: 'error',
                  message:
                    strings.save_editor_bergamot_model_missing_generic ||
                    'Required offline translation model is not installed. Open Settings > Save Editor to download it.',
                });
              }
            } else if (err.code === 'WORKER_CRASHED') {
              setJobState({
                status: 'error',
                message:
                  strings.save_editor_bergamot_worker_crashed ||
                  'Offline translation worker crashed unexpectedly. Please retry.',
              });
            } else {
              setJobState({ status: 'error', message: sanitizeUserPaths(err.message) });
            }
          } else {
            setJobState({
              status: 'error',
              message: sanitizeUserPaths(
                err instanceof Error
                  ? err.message
                  : 'Batch translation failed. Please check network connection and retry.'
              ),
            });
          }
        }
      }
    } finally {
      unsubscribeProgress?.();
      if (localWatchdogId) {
        clearTimeout(localWatchdogId);
      }
      if (translateAbortRef.current === controller) {
        if (watchdogTimerRef.current === localWatchdogId) {
          watchdogTimerRef.current = null;
        }
        isWatchdogTimeoutRef.current = false;
        restoreFocusToTranslateTriggerIfOwned();
        dispatch.setTranslating(false);
        setJobState((prev) =>
          prev.status === 'translating' || prev.status === 'rate-limited'
            ? { status: 'idle' }
            : prev
        );
        translateAbortRef.current = null;
        activeJobIdRef.current = null;
      }
    }
  };

  return {
    jobState,
    translateBtnRef,
    cancelBtnRef,
    handleTranslate,
    handleCancel,
  };
}
