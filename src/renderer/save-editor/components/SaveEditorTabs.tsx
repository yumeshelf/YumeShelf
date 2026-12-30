import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { SaveTabDto } from '@yumeshelf/engine/types';
import {
  SaveEditorElectronApiContext,
  useSaveBulkLoadState,
  useSaveFileStatus,
  useActiveSaveTabId,
  useSaveEditorDispatch,
  useSaveElectronAPI,
  useSavePinnedIds,
  type SaveBulkLoadState,
} from '../store/save-editor-store';
import { useLocaleStrings } from '../../i18n/locale-strings';
import {
  buildVisibleTabs,
  findUnloadedTabsForPinnedIds,
} from '../domain/save-view-model';
import { useProgressiveTabLoader } from '../hooks/useProgressiveTabLoader';

export interface SaveEditorTabsViewProps {
  tabs?: readonly SaveTabDto[];
  activeTabId?: string;
  onSelectTab?: (tabId: string) => void;
  bulkLoadState?: SaveBulkLoadState;
  onCancelBulkLoad?: () => void;
  onRetryBulkLoad?: () => void;
  onDismissBulkLoadError?: () => void;
}

export const SaveEditorTabsView: React.FC<SaveEditorTabsViewProps> = ({
  tabs = [],
  activeTabId = '',
  onSelectTab,
  bulkLoadState,
  onCancelBulkLoad,
  onRetryBulkLoad,
  onDismissBulkLoadError,
}) => {
  const contextApi = useContext(SaveEditorElectronApiContext) ?? null;
  const strings = useLocaleStrings(undefined, contextApi);
  const safeTabs = tabs ?? [];
  const containerClassName =
    safeTabs.length === 0
      ? 'save-editor-tabs save-editor-tabs--empty'
      : 'save-editor-tabs';

  const tabsRef = useRef<HTMLElement | null>(null);
  const [shadows, setShadows] = useState({ left: false, right: false });

  const updateShadows = useCallback(() => {
    const el = tabsRef.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setShadows((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right }
    );
  }, []);

  useEffect(() => {
    updateShadows();
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', updateShadows);
      return () => window.removeEventListener('resize', updateShadows);
    }
    return undefined;
  }, [safeTabs, updateShadows]);

  const isBulkLoading = bulkLoadState?.status === 'loading';

  return (
    <>
      <div className="save-editor-tabs-container">
        <nav
          ref={tabsRef}
          className={containerClassName}
          aria-label={strings.save_editor_categories_aria || 'Save categories'}
          onScroll={updateShadows}
        >
          {safeTabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            const isPendingAll = tab.id === 'all' && isBulkLoading;
            return (
              <button
                key={tab.id}
                type="button"
                className={isActive ? 'save-tab active' : 'save-tab'}
                onClick={() => {
                  if (!isPendingAll) {
                    onSelectTab?.(tab.id);
                  }
                }}
                aria-current={isActive ? 'page' : undefined}
                aria-disabled={isPendingAll || undefined}
              >
                <span className="save-tab-label">{tab.label}</span>
                {typeof tab.count === 'number' && (
                  <span className="save-tab-count">({tab.count})</span>
                )}
              </button>
            );
          })}
        </nav>
        <div
          className={`tabs-shadow tabs-shadow-left${shadows.left ? ' visible' : ''}`}
          aria-hidden="true"
        />
        <div
          className={`tabs-shadow tabs-shadow-right${shadows.right ? ' visible' : ''}`}
          aria-hidden="true"
        />
      </div>
      {bulkLoadState?.status === 'loading' && (
        <div className="save-bulk-load-banner" role="status" aria-live="polite">
          <span className="save-bulk-load-text">
            {(strings.save_editor_bulk_load_progress || 'Loading tabs ({loaded}/{total})...')
              .replace('{loaded}', String(bulkLoadState.loadedCount))
              .replace('{total}', String(bulkLoadState.totalCount))}
          </span>
          <button
            type="button"
            className="secondary-btn save-bulk-load-cancel-btn"
            aria-label={strings.save_editor_cancel_bulk_load_aria || 'Cancel loading tabs'}
            onClick={onCancelBulkLoad}
          >
            {strings.save_editor_cancel || 'Cancel'}
          </button>
        </div>
      )}
      {bulkLoadState?.status === 'error' && (
        <div className="save-bulk-load-banner save-bulk-load-banner--error" role="alert">
          <span className="save-bulk-load-text">
            {(
              strings.save_editor_bulk_load_error ||
              'Failed to load remaining tabs ({loaded}/{total}): {error}'
            )
              .replace('{loaded}', String(bulkLoadState.loadedCount))
              .replace('{total}', String(bulkLoadState.totalCount))
              .replace('{error}', bulkLoadState.errorMessage)}
          </span>
          <div className="save-bulk-load-actions">
            {onRetryBulkLoad && (
              <button
                type="button"
                className="secondary-btn"
                onClick={onRetryBulkLoad}
              >
                {strings.save_editor_retry || 'Retry'}
              </button>
            )}
            {onDismissBulkLoadError && (
              <button
                type="button"
                className="secondary-btn"
                onClick={onDismissBulkLoadError}
              >
                {strings.save_editor_dismiss || 'Dismiss'}
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
};

export interface SaveEditorTabsProps {
  tabs?: readonly SaveTabDto[];
  activeTabId?: string;
  onSelectTab?: (tabId: string) => void;
}

export const SaveEditorTabs: React.FC<SaveEditorTabsProps> = ({
  tabs: propTabs,
  activeTabId: propActiveTabId,
  onSelectTab: propOnSelectTab,
}) => {
  const fileStatus = useSaveFileStatus();
  const storeActiveTabId = useActiveSaveTabId();
  const pinnedIds = useSavePinnedIds();
  const bulkLoadState = useSaveBulkLoadState();
  const dispatch = useSaveEditorDispatch();
  const contextApi = useSaveElectronAPI();
  const strings = useLocaleStrings(undefined, contextApi ?? null);
  const {
    loadTab,
    ensureAllTabsLoaded,
    cancelBulkLoad,
    dismissBulkLoadError,
  } = useProgressiveTabLoader();
  const prefetchedPinnedFileRef = useRef<string | null>(null);
  const pinnedIdsRef = useRef(pinnedIds);
  pinnedIdsRef.current = pinnedIds;
  const loadedFileName = fileStatus.state === 'loaded' ? fileStatus.dto.fileName : null;

  // Prioritize loading unloaded tabs that own pinned field IDs immediately on file open.
  useEffect(() => {
    if (propTabs || fileStatus.state !== 'loaded') {
      if (fileStatus.state !== 'loaded') {
        prefetchedPinnedFileRef.current = null;
      }
      return;
    }
    const targetFileName = fileStatus.dto.fileName;
    if (prefetchedPinnedFileRef.current === targetFileName) {
      return;
    }
    prefetchedPinnedFileRef.current = targetFileName;
    const unloadedPinnedTabs = findUnloadedTabsForPinnedIds(
      fileStatus.dto.tabs ?? [],
      pinnedIdsRef.current
    );
    if (unloadedPinnedTabs.length === 0) {
      return;
    }
    let cancelled = false;
    void (async () => {
      for (const tabId of unloadedPinnedTabs) {
        if (cancelled) break;
        await loadTab(tabId);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [propTabs, loadedFileName, loadTab]); // eslint-disable-line react-hooks/exhaustive-deps

  const tabs = propTabs
    ? propTabs.map((tab) => {
        const localized = strings[`save_editor_${tab.id}`];
        return typeof localized === 'string' && localized
          ? { ...tab, label: localized }
          : tab;
      })
    : fileStatus.state === 'loaded'
      ? buildVisibleTabs(
          fileStatus.dto.tabs ?? [],
          fileStatus.dto.fields ?? [],
          pinnedIds,
          strings
        )
      : [];
  const activeTabId = propActiveTabId ?? storeActiveTabId;
  const handleSelectTab = (tabId: string) => {
    if (propOnSelectTab) {
      propOnSelectTab(tabId);
      return;
    }
    dispatch.setActiveTab(tabId);
    if (fileStatus.state !== 'loaded') return;
    if (tabId === 'all') {
      if (fileStatus.dto.tabs.some((t) => t.loaded === false)) {
        void ensureAllTabsLoaded().catch(() => {});
      }
      return;
    }
    if (tabId === 'pinned') {
      const unloadedPinnedTabs = findUnloadedTabsForPinnedIds(fileStatus.dto.tabs ?? [], pinnedIds);
      if (unloadedPinnedTabs.length > 0) {
        void (async () => {
          for (const pinnedTabId of unloadedPinnedTabs) {
            await loadTab(pinnedTabId);
          }
        })();
      }
      return;
    }
    const targetTab = fileStatus.dto.tabs.find((t) => t.id === tabId);
    if (targetTab && targetTab.loaded === false) {
      void loadTab(tabId);
    }
  };

  return (
    <SaveEditorTabsView
      tabs={tabs}
      activeTabId={activeTabId}
      onSelectTab={handleSelectTab}
      bulkLoadState={bulkLoadState}
      onCancelBulkLoad={cancelBulkLoad}
      onRetryBulkLoad={() => void ensureAllTabsLoaded().catch(() => {})}
      onDismissBulkLoadError={dismissBulkLoadError}
    />
  );
};
