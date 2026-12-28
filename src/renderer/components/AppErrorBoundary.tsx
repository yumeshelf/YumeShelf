import React, { Component, type ErrorInfo, type ReactNode } from 'react';
import { sanitizeUserPaths, extractSanitizedCauseChain } from '../../shared/path-sanitizer';
import type { ElectronAPI } from '../../shared/types/ipc';

export interface AppErrorBoundaryProps {
  children: ReactNode;
  appVersion?: string;
  electronAPI?: ElectronAPI;
  fallback?: (error: Error, reset: () => void) => ReactNode;
  onReset?: () => void;
}

export type AppErrorBoundaryCopyStatus = 'idle' | 'copied' | 'failed';

export type AppErrorBoundaryStatus =
  | { readonly kind: 'healthy' }
  | {
      readonly kind: 'error';
      readonly error: Error;
      readonly errorInfo: ErrorInfo | null;
      readonly copyStatus: AppErrorBoundaryCopyStatus;
    };

export interface AppErrorBoundaryState {
  readonly status: AppErrorBoundaryStatus;
  readonly appVersion: string | null;
}

export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = {
    status: { kind: 'healthy' },
    appVersion: this.props.appVersion ?? null,
  };
  private isComponentMounted = false;
  private copyTimeoutId: ReturnType<typeof setTimeout> | null = null;

  static getDerivedStateFromError(error: unknown): Partial<AppErrorBoundaryState> {
    const normalizedError =
      error instanceof Error ? error : new Error(String(error || 'Unknown render error'));
    return {
      status: {
        kind: 'error',
        error: normalizedError,
        errorInfo: null,
        copyStatus: 'idle',
      },
    };
  }

  componentDidMount(): void {
    this.isComponentMounted = true;
    const api = this.props.electronAPI ?? (typeof window !== 'undefined' ? window.electronAPI : undefined);
    if (!this.state.appVersion && api?.getAppVersion) {
      api.getAppVersion().then((version) => {
        if (this.isComponentMounted && typeof version === 'string') {
          this.setState({ appVersion: version });
        }
      }).catch((err) => {
        console.warn(
          '[AppErrorBoundary] Failed to resolve app version:',
          sanitizeUserPaths(err instanceof Error ? err.message : String(err))
        );
      });
    }
  }

  componentWillUnmount(): void {
    this.isComponentMounted = false;
    if (this.copyTimeoutId) {
      clearTimeout(this.copyTimeoutId);
      this.copyTimeoutId = null;
    }
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    this.setState((prev) => ({
      status: {
        kind: 'error',
        error: prev.status.kind === 'error' ? prev.status.error : error,
        errorInfo,
        copyStatus: prev.status.kind === 'error' ? prev.status.copyStatus : 'idle',
      },
    }));
    console.error('[AppErrorBoundary] Uncaught renderer error:', {
      message: sanitizeUserPaths(error.message),
      stack: sanitizeUserPaths(error.stack || ''),
      causeChain: error.cause ? extractSanitizedCauseChain(error.cause) : undefined,
      componentStack: sanitizeUserPaths(errorInfo.componentStack || ''),
    });
  }

  private setCopyStatus(copyStatus: AppErrorBoundaryCopyStatus): void {
    this.setState((prev) =>
      prev.status.kind === 'error' ? { status: { ...prev.status, copyStatus } } : null
    );
  }

  handleReset = (): void => {
    if (this.copyTimeoutId) {
      clearTimeout(this.copyTimeoutId);
      this.copyTimeoutId = null;
    }
    if (this.isComponentMounted) {
      this.setState({ status: { kind: 'healthy' } });
    }
    this.props.onReset?.();
    if (typeof document !== 'undefined') {
      const rootEl =
        document.getElementById('react-root') ??
        document.getElementById('save-editor-root');
      if (rootEl && typeof rootEl.focus === 'function') {
        rootEl.focus();
      }
      if (document.activeElement === document.body) {
        const fallbackInteractive = rootEl?.querySelector<HTMLElement>(
          'button, [tabindex="0"], [role="button"], input, select, textarea'
        );
        fallbackInteractive?.focus();
      }
    }
  };

  handleCopyDiagnostic = async (): Promise<void> => {
    try {
      const report = this.formatDiagnosticReport();
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(report);
        if (!this.isComponentMounted) return;
        if (this.copyTimeoutId) {
          clearTimeout(this.copyTimeoutId);
        }
        this.setCopyStatus('copied');
        this.copyTimeoutId = setTimeout(() => {
          if (!this.isComponentMounted) return;
          this.setCopyStatus('idle');
          this.copyTimeoutId = null;
        }, 2000);
      }
    } catch (err) {
      console.warn(
        '[AppErrorBoundary] Failed to copy diagnostic report to clipboard:',
        sanitizeUserPaths(err instanceof Error ? err.message : String(err))
      );
      if (this.isComponentMounted) {
        if (this.copyTimeoutId) {
          clearTimeout(this.copyTimeoutId);
        }
        this.setCopyStatus('failed');
        this.copyTimeoutId = setTimeout(() => {
          if (!this.isComponentMounted) return;
          this.setCopyStatus('idle');
          this.copyTimeoutId = null;
        }, 3000);
      }
    }
  };

  formatDiagnosticReport(): string {
    const { status, appVersion } = this.state;
    const error = status.kind === 'error' ? status.error : null;
    const errorInfo = status.kind === 'error' ? status.errorInfo : null;
    const causeChain = error?.cause ? extractSanitizedCauseChain(error.cause) : [];
    const raw = JSON.stringify({
      timestamp: new Date().toISOString(),
      appVersion: appVersion ?? this.props.appVersion ?? null,
      message: error?.message || 'Unknown error',
      stack: error?.stack || null,
      causeChain: causeChain.length > 0 ? causeChain : undefined,
      componentStack: errorInfo?.componentStack || null,
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
    }, null, 2);
    return sanitizeUserPaths(raw);
  }

  render(): ReactNode {
    if (this.state.status.kind === 'error') {
      const { error: activeError, copyStatus } = this.state.status;
      if (this.props.fallback) {
        return this.props.fallback(activeError, this.handleReset);
      }
      const displayMessage = sanitizeUserPaths(activeError.message);
      const displayDetails = sanitizeUserPaths(activeError.stack || activeError.message);
      return (
        <div className="app-error-boundary-fallback" role="alert">
          <div className="app-error-boundary-content">
            <h2 className="app-error-boundary-title">Something went wrong</h2>
            <p className="app-error-boundary-desc">{displayMessage}</p>
            <pre className="app-error-boundary-details" tabIndex={0} aria-label="Diagnostic error details">
              {displayDetails}
            </pre>
            <div className="app-error-boundary-actions">
              <button
                type="button"
                className="app-error-boundary-btn"
                onClick={this.handleCopyDiagnostic}
                aria-live="polite"
              >
                {copyStatus === 'copied'
                  ? 'Copied to Clipboard!'
                  : copyStatus === 'failed'
                    ? 'Clipboard Access Denied (Select Text Below)'
                    : 'Copy Error'}
              </button>
              <button
                type="button"
                className="app-error-boundary-btn"
                onClick={this.handleReset}
              >
                Retry
              </button>
              <button
                type="button"
                className="app-error-boundary-btn"
                onClick={() => window.location.reload()}
              >
                Reload Application
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
