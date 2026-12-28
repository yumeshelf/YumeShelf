import React, { useCallback, useContext, useEffect, useState } from 'react';
import { sanitizeUserPaths } from '../../../shared/path-sanitizer';
import type { ElectronAPI, HiddenGameIpcItem } from '../../../shared/types/ipc';
import { LibraryStoreContext } from '../../context/LibraryStateContext';
import type { LocaleStrings } from '../../i18n/locale-strings';
import { Modal } from './Modal';

export interface HiddenItemsModalProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly strings: LocaleStrings;
  readonly onShowToast?: (message: string) => void;
  readonly electronAPI?: ElectronAPI;
}

export function HiddenItemsModal({
  isOpen,
  onClose,
  strings,
  onShowToast,
  electronAPI,
}: HiddenItemsModalProps): React.ReactElement {
  const store = useContext(LibraryStoreContext);
  const [items, setItems] = useState<HiddenGameIpcItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadItems = useCallback(async () => {
    const api = electronAPI ?? (typeof window !== 'undefined' ? window.electronAPI : undefined);
    if (!api?.listHiddenGames) {
      setItems([]);
      return;
    }
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const result = await api.listHiddenGames();
      setItems(Array.isArray(result) ? result : []);
    } catch (err) {
      const safeError = sanitizeUserPaths(err instanceof Error ? err.message : String(err));
      console.error('[HiddenItemsModal] Failed to load hidden items:', {
        error: safeError,
        stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
      });
      setErrorMessage(safeError);
    } finally {
      setIsLoading(false);
    }
  }, [electronAPI]);

  useEffect(() => {
    if (!isOpen) return;
    void loadItems();
  }, [isOpen, loadItems]);

  const handleRemove = useCallback(
    async (item: HiddenGameIpcItem) => {
      const api = electronAPI ?? (typeof window !== 'undefined' ? window.electronAPI : undefined);
      if (!api?.unhideGame || pendingKey !== null) return;
      setPendingKey(item.gameKey);
      setErrorMessage(null);
      try {
        const res = await api.unhideGame(item.gameKey);
        if (!res?.ok) {
          const safeError = sanitizeUserPaths(
            res?.error || 'Failed to remove item from hidden list'
          );
          console.warn('[HiddenItemsModal] Failed to remove item from hidden list:', {
            gameKey: sanitizeUserPaths(item.gameKey),
            error: safeError,
          });
          setErrorMessage(safeError);
          return;
        }
        setItems((prev) => prev.filter((entry) => entry.gameKey !== item.gameKey));
        if (store && typeof api.getGames === 'function') {
          const refreshed = await api.getGames();
          if (Array.isArray(refreshed)) {
            store.setAllGames(refreshed);
          }
        }
        onShowToast?.(`Restored "${item.name}" to library`);
      } catch (err) {
        const safeError = sanitizeUserPaths(err instanceof Error ? err.message : String(err));
        console.error('[HiddenItemsModal] Failed to remove item from hidden list:', {
          gameKey: sanitizeUserPaths(item.gameKey),
          error: safeError,
          stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
        });
        setErrorMessage(safeError);
      } finally {
        setPendingKey(null);
      }
    },
    [electronAPI, pendingKey, store, onShowToast]
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      id="hidden-items-modal"
      panelClassName="hidden-items-modal-panel"
    >
      <Modal.Header
        title={strings.hidden_items_label || 'Hidden Items'}
        onClose={onClose}
      />
      <Modal.Body className="hidden-items-modal-body">
        {isLoading && (
          <div className="hidden-items-status">Loading...</div>
        )}
        {!isLoading && errorMessage && (
          <div className="hidden-items-error" role="alert">
            {errorMessage}
          </div>
        )}
        {!isLoading && !errorMessage && items.length === 0 && (
          <div className="hidden-items-empty">
            {strings.hidden_items_empty || 'No hidden items.'}
          </div>
        )}
        {!isLoading && items.length > 0 && (
          <ul className="hidden-items-list" data-testid="hidden-items-list">
            {items.map((item) => (
              <li key={item.gameKey} className="hidden-items-row">
                <div className="hidden-items-meta">
                  <div className="hidden-items-title-line">
                    <span className="hidden-items-name">{item.name}</span>
                    {item.hiddenReason === 'auto' && (
                      <span className="hidden-items-badge">
                        {strings.hidden_items_auto_badge || 'Auto'}
                      </span>
                    )}
                  </div>
                  <span className="hidden-items-path" title={item.exePath || item.folderPath}>
                    {item.folderPath || item.exePath}
                  </span>
                </div>
                <button
                  type="button"
                  className="small-btn text-btn hidden-items-action-btn"
                  disabled={pendingKey !== null}
                  onClick={() => void handleRemove(item)}
                >
                  {strings.hidden_items_remove || 'Show in Library'}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Modal.Body>
    </Modal>
  );
}
