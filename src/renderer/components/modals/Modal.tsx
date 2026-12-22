import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import type React from 'react';
import { createPortal } from 'react-dom';
import { useOptionalOverlay, type ModalType } from '../../providers/OverlayProvider';

export interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  modalType?: ModalType;
  title?: string;
  id?: string;
  className?: string;
  panelClassName?: string;
  fallbackFocusRef?: React.RefObject<HTMLElement | null>;
  allowMaximize?: boolean;
  maximizeKey?: string;
  children: React.ReactNode;
}

export interface ModalHeaderProps {
  title?: string;
  children?: React.ReactNode;
  id?: string;
  className?: string;
  onClose?: () => void;
}

export interface ModalBodyProps {
  children: React.ReactNode;
  className?: string;
}

export interface ModalFooterProps {
  children: React.ReactNode;
  className?: string;
}

interface ModalContextValue {
  titleId: string;
  onClose: () => void;
  allowMaximize: boolean;
  isMaximized: boolean;
  toggleMaximize: () => void;
}

const MAXIMIZE_STORAGE_PREFIX = 'yumeshelf:modal-maximized:';

function readStoredMaximize(storageKey: string | null): boolean {
  if (!storageKey) return false;
  try {
    return window.localStorage.getItem(MAXIMIZE_STORAGE_PREFIX + storageKey) === '1';
  } catch {
    return false;
  }
}

function writeStoredMaximize(storageKey: string | null, value: boolean): void {
  if (!storageKey) return;
  try {
    if (value) {
      window.localStorage.setItem(MAXIMIZE_STORAGE_PREFIX + storageKey, '1');
    } else {
      window.localStorage.removeItem(MAXIMIZE_STORAGE_PREFIX + storageKey);
    }
  } catch {
    // Ignore storage quota/access errors
  }
}

const ModalContext = createContext<ModalContextValue | null>(null);

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function ModalRoot({
  isOpen,
  onClose,
  modalType,
  title,
  id,
  className,
  panelClassName,
  fallbackFocusRef,
  allowMaximize = false,
  maximizeKey,
  children,
}: ModalProps) {
  const generatedId = useId();
  const titleId = id ? `${id}-title` : `modal-title-${generatedId}`;
  const resolvedMaximizeKey = allowMaximize ? (maximizeKey ?? modalType ?? id ?? null) : null;
  const [isMaximized, setIsMaximized] = useState<boolean>(() =>
    readStoredMaximize(resolvedMaximizeKey)
  );

  useEffect(() => {
    if (!allowMaximize || !resolvedMaximizeKey) return;
    setIsMaximized(readStoredMaximize(resolvedMaximizeKey));
  }, [allowMaximize, resolvedMaximizeKey]);

  const toggleMaximize = useCallback(() => {
    setIsMaximized((prev) => {
      const next = !prev;
      writeStoredMaximize(resolvedMaximizeKey, next);
      return next;
    });
  }, [resolvedMaximizeKey]);

  const overlay = useOptionalOverlay();
  const registerDismissHandler = overlay?.registerDismissHandler;
  const isOverlayCoordinated = Boolean(overlay && modalType && overlay.isModalOpen(modalType));

  const backdropRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const pointerDownOnBackdropRef = useRef(false);
  const wasOpenRef = useRef(false);
  const triggerRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const fallbackFocusRefLatest = useRef(fallbackFocusRef);
  fallbackFocusRefLatest.current = fallbackFocusRef;

  useEffect(() => {
    if (!registerDismissHandler || !modalType || !isOpen) return;
    return registerDismissHandler(modalType, () => onCloseRef.current());
  }, [registerDismissHandler, modalType, isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    wasOpenRef.current = true;
    triggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus();

    return () => {
      if (!wasOpenRef.current) return;
      wasOpenRef.current = false;

      const active = document.activeElement;
      const focusAlreadyMovedOutside =
        active instanceof HTMLElement &&
        active.isConnected &&
        active !== document.body &&
        active !== document.documentElement &&
        (!dialogRef.current || !dialogRef.current.contains(active));

      if (focusAlreadyMovedOutside) {
        return;
      }

      if (triggerRef.current && triggerRef.current.isConnected) {
        triggerRef.current.focus();
        return;
      }

      const fallback = fallbackFocusRefLatest.current?.current;
      if (fallback && fallback.isConnected) {
        if (!fallback.hasAttribute('tabindex') && fallback.tabIndex < 0) {
          fallback.setAttribute('tabindex', '-1');
        }
        fallback.focus();
      }
    };
  }, [isOpen]);

  const contextValue = useMemo<ModalContextValue>(
    () => ({ titleId, onClose, allowMaximize, isMaximized, toggleMaximize }),
    [titleId, onClose, allowMaximize, isMaximized, toggleMaximize]
  );

  if (!isOpen) {
    return null;
  }

  const handleBackdropPointerDown = (e: React.MouseEvent<HTMLDivElement>) => {
    pointerDownOnBackdropRef.current = e.target === backdropRef.current;
  };

  const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const startedOnBackdrop = pointerDownOnBackdropRef.current;
    pointerDownOnBackdropRef.current = false;
    if (startedOnBackdrop && e.target === backdropRef.current) {
      onClose();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Tab') {
      const container = dialogRef.current;
      if (!container) return;
      const focusables = Array.from(
        container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
      ).filter((el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true');

      if (focusables.length === 0) {
        e.preventDefault();
        container.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;

      if (e.shiftKey) {
        if (active === first || active === container) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last) {
        e.preventDefault();
        first.focus();
      }
      return;
    }

    if (e.defaultPrevented) return;
    if (e.key === 'Escape') {
      if (isOverlayCoordinated) return;
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      onClose();
    }
  };

  const backdropClass = ['modal-backdrop', className].filter(Boolean).join(' ');
  const panelClass = ['modal-panel', panelClassName, allowMaximize && isMaximized ? 'is-maximized' : '']
    .filter(Boolean)
    .join(' ');

  const modalContent = (
    <div
      ref={backdropRef}
      id={id}
      className={backdropClass}
      onMouseDown={handleBackdropPointerDown}
      onClick={handleBackdropClick}
    >
      <div
        ref={dialogRef}
        className={panelClass}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-label={title ?? undefined}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <ModalContext.Provider value={contextValue}>{children}</ModalContext.Provider>
      </div>
    </div>
  );

  const portalTarget = document.getElementById('portal-root') ?? document.body;
  return createPortal(modalContent, portalTarget);
}

function ModalHeader({ title, children, id, className, onClose }: ModalHeaderProps) {
  const ctx = useContext(ModalContext);
  const resolvedId = id ?? ctx?.titleId;
  const handleClose = () => {
    (onClose ?? ctx?.onClose)?.();
  };

  return (
    <div className={['modal-header', className].filter(Boolean).join(' ')}>
      <h2 id={resolvedId} className="modal-title">
        {children ?? title}
      </h2>
      <div className="modal-header-actions">
        {ctx?.allowMaximize && (
          <button
            type="button"
            className="modal-close-btn modal-maximize-btn"
            aria-label={ctx.isMaximized ? 'Restore dialog' : 'Maximize dialog'}
            title={ctx.isMaximized ? 'Restore dialog' : 'Maximize dialog'}
            aria-pressed={ctx.isMaximized}
            onClick={ctx.toggleMaximize}
          >
            {ctx.isMaximized ? (
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="4" y="8" width="12" height="12" rx="1.5" />
                <path d="M8 8V5.5A1.5 1.5 0 0 1 9.5 4H18.5A1.5 1.5 0 0 1 20 5.5V14.5A1.5 1.5 0 0 1 18.5 16H16" />
              </svg>
            ) : (
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="4" y="4" width="16" height="16" rx="1.5" />
              </svg>
            )}
          </button>
        )}
        <button
          type="button"
          className="modal-close-btn"
          aria-label="Close dialog"
          title="Close dialog"
          onClick={handleClose}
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
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>
      </div>
    </div>
  );
}

function ModalBody({ children, className }: ModalBodyProps) {
  return (
    <div className={['modal-body', className].filter(Boolean).join(' ')}>{children}</div>
  );
}

function ModalFooter({ children, className }: ModalFooterProps) {
  return (
    <div className={['modal-footer', className].filter(Boolean).join(' ')}>{children}</div>
  );
}

export const Modal = Object.assign(ModalRoot, {
  Header: ModalHeader,
  Body: ModalBody,
  Footer: ModalFooter,
});
