import React, { useEffect, useRef, useState } from 'react';
import {
  getTranslation,
  useActiveSaveTabId,
  useIsTranslating,
  useSaveBulkLoadState,
  useSaveEditorDispatch,
  useSaveEditorStore,
  useSaveElectronAPI,
  useSaveFileStatus,
  useSaveGameKey,
  useSaveSearchQuery,
  useSaveTranslations,
  type SaveEditorStoreSnapshot,
} from '../store/save-editor-store';
import { useProgressiveTabLoader } from '../hooks/useProgressiveTabLoader';
import type { UiStorageAdapter } from '../../state/ui-runtime-state';
import type { ElectronAPI } from '../../../shared/types/ipc';
import { sanitizeUserPaths } from '../../../shared/path-sanitizer';
import { isIpcDomainError } from '../../../shared/ipc-error';
import { isCancellationError } from '../../utils/errors';
import type { SaveFieldDto, SaveUpdatesPayload } from '@yumeshelf/engine';
import { useLocaleStrings } from '../../i18n/locale-strings';
import { buildSaveFieldsExportJson } from '../domain/save-view-model';
import { useSaveTranslationJob } from '../hooks/useSaveTranslationJob';
import { SaveEditorAiDialog } from './SaveEditorAiDialog';
import type { SavePatchUpdate } from '@yumeshelf/engine/save-patch';

const EMPTY_PRISTINE_MAP: ReadonlyMap<string, SaveFieldDto> = new Map();
const EMPTY_MODIFIED_FIELDS: Readonly<SaveUpdatesPayload> = Object.freeze({});

export interface SaveEditorSearchBarProps {
  watchdogTimeoutMs?: number;
  jobTimeoutMs?: number;
  retryAfterMaxMs?: number;
  targetLang?: string;
  storage?: UiStorageAdapter;
  electronAPI?: ElectronAPI;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  onRetryLoad?: (
    fileName: string,
    options?: { allowLargeSaves?: boolean; password?: string }
  ) => void;
}

export const SaveEditorSearchBar: React.FC<SaveEditorSearchBarProps> = ({
  watchdogTimeoutMs = 30000,
  jobTimeoutMs,
  retryAfterMaxMs,
  targetLang,
  storage,
  electronAPI,
  searchInputRef,
  onRetryLoad,
}) => {
  const gameKey = useSaveGameKey();
  const store = useSaveEditorStore();
  const fileStatus = useSaveFileStatus();
  const activeTabId = useActiveSaveTabId();
  const storeSearchQuery = useSaveSearchQuery();
  const translations = useSaveTranslations();
  const isTranslating = useIsTranslating();
  const bulkLoadState = useSaveBulkLoadState();
  const isBulkLoading = bulkLoadState.status === 'loading';
  const dispatch = useSaveEditorDispatch();
  const contextElectronAPI = useSaveElectronAPI();

  const api =
    electronAPI ??
    contextElectronAPI ??
    (typeof window !== 'undefined' ? window.electronAPI : undefined);
  const apiRef = useRef(api);
  apiRef.current = api;

  const { ensureAllTabsLoaded } = useProgressiveTabLoader({
    store,
    dispatch,
    api,
  });

  const resolvedStorage =
    storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  const strings = useLocaleStrings(resolvedStorage, api ?? null);
  const rawLang = targetLang || resolvedStorage?.getItem('yumeshelf_lang') || 'en';
  const currentLang = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(rawLang)
    ? rawLang
    : 'en';

  const [draftQuery, setDraftQuery] = useState(storeSearchQuery);
  const searchDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastDispatchedQueryRef = useRef(storeSearchQuery);

  const activeFileName =
    fileStatus.state === 'loaded' ? fileStatus.dto.fileName : null;

  const {
    jobState,
    translateBtnRef,
    cancelBtnRef,
    handleTranslate,
    handleCancel,
  } = useSaveTranslationJob({
    gameKey,
    activeFileName,
    store,
    dispatch,
    isTranslating,
    translations,
    strings,
    currentLang,
    targetLang,
    storage: resolvedStorage,
    api,
    watchdogTimeoutMs,
    jobTimeoutMs,
    retryAfterMaxMs,
  });

  useEffect(() => {
    let cancelled = false;
    if (api?.loadTranslations) {
      api
        .loadTranslations(currentLang)
        .then((loaded) => {
          if (!cancelled && loaded && Object.keys(loaded).length > 0) {
            dispatch.hydrateTranslations(loaded);
          }
        })
        .catch((err) => {
          if (!cancelled) {
            console.error('[SaveEditorSearchBar] Failed to load translations:', {
              lang: currentLang,
              error: sanitizeUserPaths(
                err instanceof Error ? err.message : String(err)
              ),
              stack:
                err instanceof Error && err.stack
                  ? sanitizeUserPaths(err.stack)
                  : undefined,
            });
          }
        });
    }
    return () => {
      cancelled = true;
    };
  }, [currentLang, api, dispatch]);

  const triggerBulkLoadForSearch = (query: string) => {
    if (query.trim().length === 0) return;
    const live = store.getSnapshot().fileStatus;
    if (live.state === 'loaded' && live.dto.tabs.some((t) => t.loaded === false)) {
      void ensureAllTabsLoaded().catch(() => {});
    }
  };

  const flushSearchQuery = (query: string) => {
    if (searchDebounceTimerRef.current) {
      clearTimeout(searchDebounceTimerRef.current);
      searchDebounceTimerRef.current = null;
    }
    lastDispatchedQueryRef.current = query;
    dispatch.setSearchQuery(query);
    triggerBulkLoadForSearch(query);
  };

  // 1. Synchronize ONLY when storeSearchQuery was modified externally
  useEffect(() => {
    if (storeSearchQuery !== lastDispatchedQueryRef.current) {
      lastDispatchedQueryRef.current = storeSearchQuery;
      if (searchDebounceTimerRef.current) {
        clearTimeout(searchDebounceTimerRef.current);
        searchDebounceTimerRef.current = null;
      }
      setDraftQuery(storeSearchQuery);
    }
  }, [storeSearchQuery]);

  // 2. Dedicated session boundary reset: clears draftQuery when active file session unloads, switches, or errors
  const prevActiveFileNameRef = useRef<string | null>(activeFileName);
  useEffect(() => {
    const fileChanged = prevActiveFileNameRef.current !== activeFileName;
    prevActiveFileNameRef.current = activeFileName;

    if (
      fileStatus.state === 'loading' ||
      fileStatus.state === 'idle' ||
      fileStatus.state === 'error' ||
      (fileChanged && storeSearchQuery === '')
    ) {
      if (searchDebounceTimerRef.current) {
        clearTimeout(searchDebounceTimerRef.current);
        searchDebounceTimerRef.current = null;
      }
      lastDispatchedQueryRef.current = '';
      setDraftQuery('');
    }
  }, [
    fileStatus.state,
    fileStatus.state === 'loading' || fileStatus.state === 'error'
      ? fileStatus.fileName
      : activeFileName,
    activeFileName,
    storeSearchQuery,
  ]);

  // 3. Search debounce teardown: fires on file switch (or unmount)
  useEffect(() => {
    return () => {
      if (searchDebounceTimerRef.current) {
        clearTimeout(searchDebounceTimerRef.current);
        searchDebounceTimerRef.current = null;
      }
    };
  }, [activeFileName]);

  // 4. Category tab switch reconciliation: synchronously flushes in-flight draft query to destination tab
  const prevTabIdRef = useRef(activeTabId);
  const prevTabFileNameRef = useRef(activeFileName);
  useEffect(() => {
    const sameFile = prevTabFileNameRef.current === activeFileName;
    prevTabFileNameRef.current = activeFileName;
    if (prevTabIdRef.current !== activeTabId) {
      prevTabIdRef.current = activeTabId;
      if (sameFile && searchDebounceTimerRef.current) {
        flushSearchQuery(draftQuery);
      }
    }
  }, [activeTabId, activeFileName, draftQuery]);

  // Unmount search debounce teardown
  useEffect(
    () => () => {
      if (searchDebounceTimerRef.current) {
        clearTimeout(searchDebounceTimerRef.current);
        searchDebounceTimerRef.current = null;
      }
    },
    []
  );

  const handleSearchChange = (value: string) => {
    setDraftQuery(value);
    if (searchDebounceTimerRef.current) {
      clearTimeout(searchDebounceTimerRef.current);
    }
    searchDebounceTimerRef.current = setTimeout(() => {
      searchDebounceTimerRef.current = null;
      lastDispatchedQueryRef.current = value;
      dispatch.setSearchQuery(value);
      triggerBulkLoadForSearch(value);
    }, 150);
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      flushSearchQuery(draftQuery);
    }
  };

  const isTranslateDisabled = isTranslating || fileStatus.state !== 'loaded';
  const isReloadDisabled = isTranslating || fileStatus.state !== 'loaded';

  const handleReload = async () => {
    if (isReloadDisabled || fileStatus.state !== 'loaded') return;
    const targetFileName = fileStatus.dto.fileName;
    if (onRetryLoad) {
      onRetryLoad(
        targetFileName,
        fileStatus.allowLargeSaves ? { allowLargeSaves: true } : undefined
      );
      return;
    }
    const currentApi = apiRef.current ?? api;
    if (typeof currentApi?.loadSaveData !== 'function') return;
    const targetGameKey = gameKey || fileStatus.dto.gameKey;
    const allowLargeSaves = fileStatus.allowLargeSaves === true;
    dispatch.setFileLoading(targetFileName);
    try {
      const reloaded = await currentApi.loadSaveData({
        gameKey: targetGameKey,
        fileName: targetFileName,
        ...(allowLargeSaves ? { options: { allowLargeSaves: true } } : {}),
      });
      dispatch.setFileLoaded(
        reloaded,
        allowLargeSaves ? { allowLargeSaves: true } : undefined
      );
    } catch (err) {
      if (isCancellationError(err)) {
        dispatch.setFileIdle();
      } else {
        const rawMsg = err instanceof Error ? err.message : String(err);
        dispatch.setFileError(
          targetFileName,
          sanitizeUserPaths(rawMsg),
          isIpcDomainError(err) ? { code: err.code, meta: err.meta } : undefined
        );
      }
    }
  };

  const [copiedJson, setCopiedJson] = useState(false);
  const [isCopyingJson, setIsCopyingJson] = useState(false);
  const [isExportingJson, setIsExportingJson] = useState(false);
  const [jsonActionError, setJsonActionError] = useState<string | null>(null);
  const [isAiDialogOpen, setIsAiDialogOpen] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aiPatchBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setCopiedJson(false);
    setIsCopyingJson(false);
    setIsExportingJson(false);
    setJsonActionError(null);
    setIsAiDialogOpen(false);
    if (copiedTimerRef.current !== null) {
      clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
  }, [fileStatus.state === 'loaded' ? fileStatus.dto.fileName : null]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  const isJsonActionDisabled = fileStatus.state !== 'loaded';

  const buildCurrentExportPayload = (
    snapshot: SaveEditorStoreSnapshot = store.getSnapshot()
  ): string | null => {
    if (snapshot.fileStatus.state !== 'loaded') return null;
    return buildSaveFieldsExportJson({
      dto: snapshot.fileStatus.dto,
      filters: snapshot.filters,
      translations: snapshot.translations,
      modifiedFields: snapshot.modifiedFields,
      getTranslationFn: getTranslation,
    });
  };

  const handleCopyJson = async () => {
    if (fileStatus.state !== 'loaded' || isCopyingJson || isBulkLoading) return;
    const targetFileName = fileStatus.dto.fileName;
    setIsCopyingJson(true);
    setJsonActionError(null);
    try {
      const preSnap = store.getSnapshot();
      if (
        preSnap.fileStatus.state === 'loaded' &&
        preSnap.fileStatus.dto.tabs.some((t) => t.loaded === false)
      ) {
        await ensureAllTabsLoaded();
      }
      const freshSnap = store.getSnapshot();
      if (
        freshSnap.fileStatus.state !== 'loaded' ||
        freshSnap.fileStatus.dto.fileName !== targetFileName
      ) {
        return;
      }
      const content = buildCurrentExportPayload(freshSnap);
      if (!content || !navigator.clipboard?.writeText) return;
      await navigator.clipboard.writeText(content);
      const postCopySnap = store.getSnapshot();
      if (
        postCopySnap.fileStatus.state !== 'loaded' ||
        postCopySnap.fileStatus.dto.fileName !== targetFileName
      ) {
        return;
      }
      setCopiedJson(true);
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedJson(false);
      }, 1500);
    } catch (err) {
      if (isCancellationError(err)) return;
      const sanitized = sanitizeUserPaths(err instanceof Error ? err.message : String(err));
      console.warn('[SaveEditorSearchBar] Clipboard copy failed:', sanitized);
      const live = store.getSnapshot().fileStatus;
      if (live.state === 'loaded' && live.dto.fileName === targetFileName) {
        setJsonActionError(
          strings.save_editor_json_action_error || 'Failed to load all tabs for JSON export.'
        );
      }
    } finally {
      setIsCopyingJson(false);
    }
  };

  const handleExportJson = async () => {
    if (fileStatus.state !== 'loaded' || isExportingJson || isBulkLoading) return;
    const targetFileName = fileStatus.dto.fileName;
    setIsExportingJson(true);
    setJsonActionError(null);
    try {
      const preSnap = store.getSnapshot();
      if (
        preSnap.fileStatus.state === 'loaded' &&
        preSnap.fileStatus.dto.tabs.some((t) => t.loaded === false)
      ) {
        await ensureAllTabsLoaded();
      }
      const freshSnap = store.getSnapshot();
      if (
        freshSnap.fileStatus.state !== 'loaded' ||
        freshSnap.fileStatus.dto.fileName !== targetFileName
      ) {
        return;
      }
      const content = buildCurrentExportPayload(freshSnap);
      if (!content) return;
      const exportFn = apiRef.current?.exportSaveJson;
      if (!exportFn) return;
      await exportFn({
        gameKey: gameKey || freshSnap.fileStatus.dto.gameKey,
        defaultFileName: `${freshSnap.fileStatus.dto.fileName}.fields.json`,
        content,
      });
    } catch (err) {
      if (isCancellationError(err)) return;
      const sanitized = sanitizeUserPaths(err instanceof Error ? err.message : String(err));
      console.warn('[SaveEditorSearchBar] Export JSON failed:', sanitized);
      const live = store.getSnapshot().fileStatus;
      if (live.state === 'loaded' && live.dto.fileName === targetFileName) {
        setJsonActionError(
          strings.save_editor_json_action_error || 'Failed to load all tabs for JSON export.'
        );
      }
    } finally {
      setIsExportingJson(false);
    }
  };

  const handleApplyAiUpdates = (updates: SavePatchUpdate[]) => {
    for (const update of updates) {
      dispatch.updateField(update.id, update.value);
    }
  };

  const aiDialogSnapshot = isAiDialogOpen && fileStatus.state === 'loaded'
    ? store.getSnapshot()
    : null;

  return (
    <>
      <input
        ref={searchInputRef}
        type="search"
        className="save-editor-search"
        placeholder={strings.save_editor_search_placeholder || 'Search variables, switches, items...'}
        value={draftQuery}
        onChange={(e) => handleSearchChange(e.target.value)}
        onKeyDown={handleSearchKeyDown}
        aria-label={strings.save_editor_search_aria || 'Search variables'}
      />
      <div className="save-editor-search-actions">
        <button
          type="button"
          className={copiedJson ? 'copy-save-json-btn copied' : 'copy-save-json-btn'}
          aria-label={
            copiedJson
              ? strings.save_editor_copied_json_tooltip || 'Copied fields JSON'
              : strings.save_editor_copy_json_tooltip || 'Copy fields JSON'
          }
          data-tooltip={
            copiedJson
              ? strings.save_editor_copied_json_tooltip || 'Copied fields JSON'
              : strings.save_editor_copy_json_tooltip || 'Copy fields JSON'
          }
          data-tooltip-compact="true"
          aria-disabled={isJsonActionDisabled || isCopyingJson || isBulkLoading}
          style={{
            pointerEvents: isJsonActionDisabled || isCopyingJson || isBulkLoading ? 'none' : undefined,
          }}
          onClick={handleCopyJson}
        >
          {copiedJson ? (
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <polyline points="20 6 9 17 4 12" />
            </svg>
          ) : (
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
            </svg>
          )}
        </button>
        <button
          type="button"
          className="export-save-json-btn"
          aria-label={strings.save_editor_export_json_tooltip || 'Export fields JSON'}
          data-tooltip={strings.save_editor_export_json_tooltip || 'Export fields JSON'}
          data-tooltip-compact="true"
          aria-disabled={isJsonActionDisabled || isExportingJson || isBulkLoading}
          style={{
            pointerEvents: isJsonActionDisabled || isExportingJson || isBulkLoading ? 'none' : undefined,
          }}
          onClick={handleExportJson}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="15" x2="12" y2="3" />
          </svg>
        </button>
        <button
          ref={aiPatchBtnRef}
          type="button"
          className="ai-patch-btn"
          aria-label={strings.save_editor_ai_patch_tooltip || 'AI patch helper'}
          data-tooltip={strings.save_editor_ai_patch_tooltip || 'AI patch helper'}
          data-tooltip-compact="true"
          aria-disabled={isJsonActionDisabled}
          style={{
            pointerEvents: isJsonActionDisabled ? 'none' : undefined,
          }}
          onClick={() => {
            if (!isJsonActionDisabled) {
              setIsAiDialogOpen(true);
            }
          }}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="currentColor"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M10 5.5 Q10.8 13.2 18.5 14 Q10.8 14.8 10 22.5 Q9.2 14.8 1.5 14 Q9.2 13.2 10 5.5 Z" />
            <path d="M18 2 Q18.5 6 22.5 6.5 Q18.5 7 18 11 Q17.5 7 13.5 6.5 Q17.5 6 18 2 Z" />
          </svg>
        </button>
        <button
          type="button"
          className="refresh-save-btn"
          aria-label={strings.save_editor_reload_aria || 'Reload from disk'}
          title={strings.save_editor_reload_title || 'Reload from disk'}
          aria-disabled={isReloadDisabled}
          style={{
            pointerEvents: isReloadDisabled ? 'none' : undefined,
          }}
          onClick={handleReload}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M23 4v6h-6M1 20v-6h6M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
          </svg>
        </button>
        <button
          ref={translateBtnRef}
          type="button"
          className={isTranslating ? 'translate-btn loading' : 'translate-btn'}
          aria-label={strings.save_editor_translate_aria || 'Translate save fields'}
          title={strings.save_editor_translate_title || 'Translate to app language'}
          aria-disabled={isTranslateDisabled || isBulkLoading}
          style={{
            pointerEvents: isTranslateDisabled || isBulkLoading ? 'none' : undefined,
          }}
          onClick={handleTranslate}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M5 8l6 6M11 8L5 14M2 5h12M7 2v3M22 22l-5-10-5 10M14 18h6" />
          </svg>
          <span>{strings.save_editor_translate || 'Translate'}</span>
        </button>
        <div
          className="translation-progress-container"
          role="status"
          aria-live="polite"
        >
          {isTranslating &&
            (jobState.status === 'translating' || jobState.status === 'rate-limited') && (
              <>
                <span className="translation-progress-text">
                  {jobState.status === 'rate-limited'
                    ? strings.save_editor_rate_limited || 'Rate limited, retrying...'
                    : (strings.save_editor_translate_progress || '{current} / {total}')
                        .replace('{current}', String(jobState.current))
                        .replace('{total}', String(jobState.total))}
                </span>
                <button
                  ref={cancelBtnRef}
                  type="button"
                  className="translate-cancel-btn"
                  aria-label={strings.save_editor_cancel_translate_aria || 'Cancel translation'}
                  onClick={handleCancel}
                >
                  {strings.save_editor_cancel || 'Cancel'}
                </button>
              </>
            )}
          {!isTranslating && jobState.status === 'notice' && (
            <span className="translation-status-text">{jobState.message}</span>
          )}
          {!isTranslating && jobState.status === 'error' && (
            <span className="translation-error-text" role="alert">
              {jobState.message}
            </span>
          )}
          {jsonActionError && (
            <span className="translation-error-text json-action-error-text" role="alert">
              {jsonActionError}
            </span>
          )}
        </div>
      </div>
      <SaveEditorAiDialog
        isOpen={isAiDialogOpen && fileStatus.state === 'loaded'}
        onClose={() => setIsAiDialogOpen(false)}
        fallbackFocusRef={aiPatchBtnRef}
        buildExportJson={buildCurrentExportPayload}
        pristineFieldsById={aiDialogSnapshot?.pristineFieldsById ?? EMPTY_PRISTINE_MAP}
        modifiedFields={aiDialogSnapshot?.modifiedFields ?? EMPTY_MODIFIED_FIELDS}
        onApplyUpdates={handleApplyAiUpdates}
        strings={strings}
      />
    </>
  );
};
