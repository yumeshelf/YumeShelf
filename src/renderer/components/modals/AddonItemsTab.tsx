import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { GameAddonItemsSnapshot } from '@yumeshelf/addons';
import type { LocaleStrings } from '../../i18n/locale-strings';
import type { GameAddonItemsState } from '../../hooks/useGameAddonItems';
import { Modal } from './Modal';

export interface AddonItemsTabProps {
  readonly state: GameAddonItemsState;
  readonly isGameRunning: boolean;
  readonly strings: LocaleStrings;
  readonly onDeleteItem: (categoryId: string, itemId: string) => Promise<void> | void;
  readonly onCleanDeployed: () => Promise<void> | void;
  readonly onRetry: () => void;
  readonly onDismissMutationError: () => void;
}

type PendingFocusIntent =
  | {
      readonly kind: 'item-delete';
      readonly categoryId: string;
      readonly neighborKey: string | null;
      readonly prevSnapshot: GameAddonItemsSnapshot;
    }
  | {
      readonly kind: 'clean-deployed';
      readonly prevSnapshot: GameAddonItemsSnapshot;
    }
  | null;

type ConfirmDialogState =
  | {
      readonly kind: 'item-delete';
      readonly categoryId: string;
      readonly itemId: string;
      readonly itemLabel: string;
      readonly neighborKey: string | null;
    }
  | {
      readonly kind: 'clean-deployed';
    }
  | null;

function formatTemplate(template: string, vars: Record<string, string>): string {
  return Object.entries(vars).reduce(
    (acc, [key, value]) => acc.replaceAll(`{${key}}`, value),
    template
  );
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  if (unitIdx === 0) {
    return `${Math.round(value)} B`;
  }
  const formatted = value >= 10 ? value.toFixed(1) : value.toFixed(2);
  return `${formatted.replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1')} ${units[unitIdx]}`;
}

export function AddonItemsTab({
  state,
  isGameRunning,
  strings,
  onDeleteItem,
  onCleanDeployed,
  onRetry,
  onDismissMutationError,
}: AddonItemsTabProps): React.ReactElement {
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState>(null);

  const deleteBtnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const categoryTabRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const categoryEmptyRef = useRef<HTMLDivElement | null>(null);
  const globalEmptyRef = useRef<HTMLDivElement | null>(null);
  const pendingFocusRef = useRef<PendingFocusIntent>(null);

  const categories = state.status === 'ready' ? state.snapshot.categories : [];

  const activeCategory = useMemo(() => {
    if (categories.length === 0) return null;
    if (selectedCategoryId) {
      const found = categories.find((c) => c.categoryId === selectedCategoryId);
      if (found) return found;
    }
    return categories[0];
  }, [categories, selectedCategoryId]);

  const activeCategoryId = activeCategory?.categoryId ?? null;

  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    if (state.status !== 'ready' || state.mutatingKey !== null) return;

    if (state.mutationError !== null) {
      pendingFocusRef.current = null;
      return;
    }

    if (pending.kind === 'item-delete' && pending.categoryId !== activeCategoryId) {
      pendingFocusRef.current = null;
      return;
    }

    if (state.snapshot === pending.prevSnapshot) {
      return;
    }

    if (pending.kind === 'item-delete') {
      const neighborEl =
        pending.neighborKey !== null ? deleteBtnRefs.current.get(pending.neighborKey) : null;
      if (neighborEl && neighborEl.isConnected) {
        neighborEl.focus();
      } else {
        categoryEmptyRef.current?.focus();
      }
      pendingFocusRef.current = null;
      return;
    }

    if (pending.kind === 'clean-deployed') {
      const firstCategoryId = state.snapshot.categories[0]?.categoryId;
      const firstTabBtn = firstCategoryId
        ? categoryTabRefs.current.get(firstCategoryId)
        : undefined;
      if (firstTabBtn && firstTabBtn.isConnected) {
        firstTabBtn.focus();
      } else if (categoryEmptyRef.current && categoryEmptyRef.current.isConnected) {
        categoryEmptyRef.current.focus();
      } else {
        globalEmptyRef.current?.focus();
      }
      pendingFocusRef.current = null;
    }
  }, [state, activeCategoryId]);

  if (state.status === 'loading') {
    return (
      <div
        className="addons-skeleton-list"
        role="status"
        aria-label={strings.addons_items_loading}
        data-testid="addon-items-loading"
      >
        <div className="addons-skeleton-row" />
        <div className="addons-skeleton-row" />
      </div>
    );
  }

  if (state.status === 'error') {
    return (
      <div className="addons-banner is-error" role="alert" data-testid="addon-items-error">
        <span>{state.error || strings.addons_items_load_error}</span>
        <button type="button" className="addons-btn" onClick={onRetry}>
          {strings.addons_items_retry}
        </button>
      </div>
    );
  }

  if (state.status !== 'ready') {
    return (
      <div
        ref={globalEmptyRef}
        tabIndex={-1}
        className="addons-empty-state"
        data-testid="addon-items-empty"
      >
        {strings.addons_items_empty}
      </div>
    );
  }

  const { snapshot, mutatingKey, mutationError } = state;
  const isBusy = isGameRunning || mutatingKey !== null;

  const openDeleteConfirm = (categoryId: string, itemId: string, itemLabel: string, idx: number, items: readonly { readonly id: string }[]) => {
    if (isBusy) return;
    const neighborId = items[idx + 1]?.id ?? items[idx - 1]?.id ?? null;
    const neighborKey = neighborId !== null ? `${categoryId}:${neighborId}` : null;
    setConfirmDialog({
      kind: 'item-delete',
      categoryId,
      itemId,
      itemLabel,
      neighborKey,
    });
  };

  const openCleanConfirm = () => {
    if (isBusy) return;
    setConfirmDialog({ kind: 'clean-deployed' });
  };

  const handleConfirmSubmit = () => {
    const dialog = confirmDialog;
    if (!dialog) return;
    if (isGameRunning || mutatingKey !== null) return;

    setConfirmDialog(null);

    if (dialog.kind === 'item-delete') {
      pendingFocusRef.current = {
        kind: 'item-delete',
        categoryId: dialog.categoryId,
        neighborKey: dialog.neighborKey,
        prevSnapshot: snapshot,
      };
      void onDeleteItem(dialog.categoryId, dialog.itemId);
      return;
    }

    pendingFocusRef.current = {
      kind: 'clean-deployed',
      prevSnapshot: snapshot,
    };
    void onCleanDeployed();
  };

  return (
    <div className="addons-list" data-testid="addon-items-tab-content">
      {mutationError !== null && (
        <div
          className="addons-banner is-error"
          role="alert"
          data-testid="addon-items-mutation-error"
        >
          <span>{mutationError}</span>
          <button
            type="button"
            className="addons-btn"
            data-testid="addon-items-dismiss-error-btn"
            onClick={onDismissMutationError}
          >
            {strings.addons_items_dismiss_error}
          </button>
        </div>
      )}

      {snapshot.hasPersistedDeployment && (
        <div className="addons-banner" data-testid="addon-items-clean-banner">
          <span>
            {isGameRunning
              ? strings.addons_game_running_lock
              : strings.addons_items_clean_banner_text}
          </span>
          <button
            type="button"
            className="addons-btn is-danger"
            data-testid="addon-items-clean-btn"
            aria-disabled={isBusy}
            title={isGameRunning ? strings.addons_game_running_lock : undefined}
            onClick={openCleanConfirm}
          >
            {strings.addons_items_clean_btn}
          </button>
        </div>
      )}

      {categories.length === 0 ? (
        <div
          ref={globalEmptyRef}
          tabIndex={-1}
          className="addons-empty-state"
          data-testid="addon-items-empty"
        >
          {strings.addons_items_empty}
        </div>
      ) : (
        <>
          <div className="addons-detail-subtabs" role="tablist" data-testid="addon-items-category-tabs">
            {categories.map((cat) => {
              const isSelected = cat.categoryId === activeCategoryId;
              return (
                <button
                  key={cat.categoryId}
                  ref={(el) => {
                    if (el) {
                      categoryTabRefs.current.set(cat.categoryId, el);
                    } else {
                      categoryTabRefs.current.delete(cat.categoryId);
                    }
                  }}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className={`addons-detail-subtab ${isSelected ? 'is-active' : ''}`}
                  data-testid={`addon-items-category-tab-${cat.categoryId}`}
                  onClick={() => setSelectedCategoryId(cat.categoryId)}
                >
                  {cat.label} ({cat.items.length})
                </button>
              );
            })}
          </div>

          {activeCategory?.description && (
            <p
              className="addons-row-notice"
              data-testid={`addon-items-category-description-${activeCategory.categoryId}`}
            >
              {activeCategory.description}
            </p>
          )}

          {activeCategory && activeCategory.items.length === 0 ? (
            <div
              ref={categoryEmptyRef}
              tabIndex={-1}
              className="addons-empty-state"
              data-testid="addon-items-category-empty"
            >
              {strings.addons_items_category_empty}
            </div>
          ) : (
            activeCategory && (
              <div className="addons-list" data-testid="addon-items-list">
                {activeCategory.items.map((item, idx) => {
                  const itemRefKey = `${activeCategory.categoryId}:${item.id}`;
                  const isDeleting = mutatingKey === itemRefKey;
                  return (
                    <div
                      key={item.id}
                      className="addons-row"
                      data-testid={`addon-item-row-${activeCategory.categoryId}-${item.id}`}
                    >
                      <div className="addons-row-meta">
                        <div className="addons-row-header">
                          <span className="addons-row-title">{item.label}</span>
                          {item.isActive && (
                            <span
                              className="addons-badge is-active"
                              data-testid={`addon-item-active-${item.id}`}
                            >
                              {strings.addons_items_active_badge}
                            </span>
                          )}
                        </div>
                        <div className="addons-row-header">
                          <span className="addons-row-version">
                            {formatBytes(item.sizeBytes)}
                          </span>
                          <span className="addons-row-author">
                            {formatTemplate(strings.addons_items_file_count, {
                              count: String(item.fileCount),
                            })}
                          </span>
                        </div>
                      </div>

                      <div className="addons-row-actions">
                        <button
                          ref={(el) => {
                            if (el) {
                              deleteBtnRefs.current.set(itemRefKey, el);
                            } else {
                              deleteBtnRefs.current.delete(itemRefKey);
                            }
                          }}
                          type="button"
                          className="addons-btn is-danger"
                          data-testid={`addon-item-delete-${activeCategory.categoryId}-${item.id}`}
                          aria-disabled={isBusy}
                          title={isGameRunning ? strings.addons_game_running_lock : undefined}
                          onClick={() =>
                            openDeleteConfirm(
                              activeCategory.categoryId,
                              item.id,
                              item.label,
                              idx,
                              activeCategory.items
                            )
                          }
                        >
                          {isDeleting ? strings.addons_items_deleting : strings.addons_items_delete}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          )}
        </>
      )}

      {confirmDialog && (
        <Modal
          isOpen={true}
          onClose={() => setConfirmDialog(null)}
          fallbackFocusRef={
            categoryEmptyRef.current ? categoryEmptyRef : globalEmptyRef
          }
          title={
            confirmDialog.kind === 'item-delete'
              ? strings.addons_items_delete_confirm_title
              : strings.addons_items_clean_confirm_title
          }
        >
          <Modal.Header />
          <Modal.Body>
            <p>
              {confirmDialog.kind === 'item-delete'
                ? formatTemplate(strings.addons_items_delete_confirm_message, {
                    name: confirmDialog.itemLabel,
                  })
                : strings.addons_items_clean_confirm_message}
            </p>
            {confirmDialog.kind === 'item-delete' && activeCategory?.description && (
              <p className="addons-row-notice">{activeCategory.description}</p>
            )}
          </Modal.Body>
          <Modal.Footer>
            <button
              type="button"
              className="addons-btn"
              data-testid="addon-items-confirm-cancel-btn"
              onClick={() => setConfirmDialog(null)}
            >
              {confirmDialog.kind === 'item-delete'
                ? strings.addons_items_delete_cancel_btn
                : strings.addons_items_clean_cancel_btn}
            </button>
            <button
              type="button"
              className="addons-btn is-danger"
              data-testid="addon-items-confirm-submit-btn"
              onClick={handleConfirmSubmit}
            >
              {confirmDialog.kind === 'item-delete'
                ? strings.addons_items_delete_confirm_btn
                : strings.addons_items_clean_confirm_btn}
            </button>
          </Modal.Footer>
        </Modal>
      )}
    </div>
  );
}
