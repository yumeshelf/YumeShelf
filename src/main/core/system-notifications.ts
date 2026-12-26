import type { ActivationArguments, NativeImage, NotificationConstructorOptions } from 'electron';
import { extractSanitizedCauseChain, sanitizeUserPaths } from '../../shared/path-sanitizer';

export const DEFAULT_NOTIFICATION_ICON_SIZE = 128;
export const DEFAULT_ACTIVATION_DEDUP_WINDOW_MS = 1500;

export interface SystemNotificationRequest {
  readonly title: string;
  readonly body: string;
  readonly iconPath?: string;
  readonly silent?: boolean;
  readonly suppressIfFocused?: boolean;
  readonly onClick?: () => void;
}

export type SystemNotificationOutcome =
  | { readonly shown: true }
  | {
      readonly shown: false;
      readonly reason:
        | 'unsupported'
        | 'suppressed-focused'
        | 'empty-content'
        | 'show-failed'
        | 'disposed';
    };

export interface SystemNotificationService {
  show(request: SystemNotificationRequest): SystemNotificationOutcome;
  getActiveCount(): number;
  dispose(): void;
}

export interface SystemNotificationInstanceLike {
  on(event: 'click' | 'close' | 'failed', listener: (...args: unknown[]) => void): unknown;
  show(): void;
  close(): void;
}

export interface SystemNotificationConstructorLike {
  new (options?: NotificationConstructorOptions): SystemNotificationInstanceLike;
  isSupported(): boolean;
  handleActivation?: (callback: (details: ActivationArguments) => void) => void;
}

export interface NativeImageLike {
  isEmpty(): boolean;
  resize(options: { width: number; height: number }): NativeImage;
}

export interface SystemNotificationNativeImageModule {
  createFromPath(filePath: string): NativeImageLike;
}

export interface CreateSystemNotificationServiceOptions {
  readonly Notification?: SystemNotificationConstructorLike;
  readonly nativeImage?: SystemNotificationNativeImageModule;
  readonly platform?: NodeJS.Platform;
  readonly isWindowFocused?: () => boolean;
  readonly resolveIcon?: (iconPath: string) => NativeImage | string | undefined;
  readonly onActivateFallback?: (details: ActivationArguments) => void;
  readonly now?: () => number;
  readonly activationDedupWindowMs?: number;
  readonly logger?: (message: string, details?: Record<string, unknown>) => void;
}

function loadElectronModule(): {
  Notification?: SystemNotificationConstructorLike;
  nativeImage?: SystemNotificationNativeImageModule;
} {
  // Lazy load so Node/Vitest callers using pure DI seams never require the Electron runtime.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('electron') as {
    Notification?: SystemNotificationConstructorLike;
    nativeImage?: SystemNotificationNativeImageModule;
  };
}

export function resolveDefaultNotificationIcon(
  iconPath: string,
  options: {
    readonly platform?: NodeJS.Platform;
    readonly nativeImage?: SystemNotificationNativeImageModule;
    readonly logger?: (message: string, details?: Record<string, unknown>) => void;
  } = {}
): NativeImage | undefined {
  const platform = options.platform ?? process.platform;
  if (platform === 'darwin') {
    return undefined;
  }
  const logger = options.logger ?? console.warn;
  try {
    const nativeImageImpl = options.nativeImage ?? loadElectronModule().nativeImage;
    if (!nativeImageImpl || typeof nativeImageImpl.createFromPath !== 'function') {
      return undefined;
    }
    const img = nativeImageImpl.createFromPath(iconPath);
    if (!img || img.isEmpty()) {
      return undefined;
    }
    return img.resize({
      width: DEFAULT_NOTIFICATION_ICON_SIZE,
      height: DEFAULT_NOTIFICATION_ICON_SIZE,
    });
  } catch (err: unknown) {
    logger('[MAIN][NOTIFICATIONS] Failed to resolve notification icon:', {
      iconPath: sanitizeUserPaths(iconPath),
      errorChain: extractSanitizedCauseChain(err),
    });
    return undefined;
  }
}

export function createSystemNotificationService(
  options: CreateSystemNotificationServiceOptions = {}
): SystemNotificationService {
  const platform = options.platform ?? process.platform;
  const logger = options.logger ?? console.warn;
  const now = options.now ?? (() => performance.now());
  const dedupWindowMs =
    options.activationDedupWindowMs ?? DEFAULT_ACTIVATION_DEDUP_WINDOW_MS;
  const NotificationImpl = options.Notification ?? loadElectronModule().Notification;
  const resolveIconFn =
    options.resolveIcon ??
    ((iconPath: string) =>
      resolveDefaultNotificationIcon(iconPath, {
        platform,
        nativeImage: options.nativeImage,
        logger,
      }));

  const activeNotifications = new Set<SystemNotificationInstanceLike>();
  let disposed = false;
  let lastActivationAt: number | null = null;

  function claimActivationSlot(): boolean {
    const timestamp = now();
    if (
      lastActivationAt !== null &&
      timestamp >= lastActivationAt &&
      timestamp - lastActivationAt < dedupWindowMs
    ) {
      return false;
    }
    lastActivationAt = timestamp;
    return true;
  }

  function invokeCallbackSafely(label: string, callback: () => void): void {
    try {
      callback();
    } catch (err: unknown) {
      logger(`[MAIN][NOTIFICATIONS] ${label} failed:`, {
        errorChain: extractSanitizedCauseChain(err),
      });
    }
  }

  if (
    platform === 'win32' &&
    NotificationImpl &&
    typeof NotificationImpl.handleActivation === 'function' &&
    options.onActivateFallback
  ) {
    const fallbackHandler = options.onActivateFallback;
    try {
      NotificationImpl.handleActivation((details: ActivationArguments) => {
        if (disposed || details?.type !== 'click') {
          return;
        }
        if (!claimActivationSlot()) {
          return;
        }
        invokeCallbackSafely('Notification activation fallback', () => {
          fallbackHandler(details);
        });
      });
    } catch (err: unknown) {
      logger('[MAIN][NOTIFICATIONS] Failed to register Notification.handleActivation:', {
        errorChain: extractSanitizedCauseChain(err),
      });
    }
  }

  function show(request: SystemNotificationRequest): SystemNotificationOutcome {
    if (disposed) {
      return { shown: false, reason: 'disposed' };
    }

    if (!NotificationImpl || typeof NotificationImpl.isSupported !== 'function') {
      return { shown: false, reason: 'unsupported' };
    }

    let supported = false;
    try {
      supported = NotificationImpl.isSupported();
    } catch (err: unknown) {
      logger('[MAIN][NOTIFICATIONS] Notification.isSupported() threw:', {
        errorChain: extractSanitizedCauseChain(err),
      });
      return { shown: false, reason: 'unsupported' };
    }
    if (!supported) {
      return { shown: false, reason: 'unsupported' };
    }

    if (request.suppressIfFocused !== false && options.isWindowFocused?.()) {
      return { shown: false, reason: 'suppressed-focused' };
    }

    const title = typeof request.title === 'string' ? request.title.trim() : '';
    const body = typeof request.body === 'string' ? request.body.trim() : '';
    if (!title || !body) {
      return { shown: false, reason: 'empty-content' };
    }

    const constructorOptions: NotificationConstructorOptions = {
      title,
      body,
      ...(request.silent !== undefined ? { silent: request.silent } : {}),
    };

    if (typeof request.iconPath === 'string' && request.iconPath.trim().length > 0) {
      try {
        const resolvedIcon = resolveIconFn(request.iconPath);
        if (resolvedIcon !== undefined) {
          constructorOptions.icon = resolvedIcon;
        }
      } catch (err: unknown) {
        logger('[MAIN][NOTIFICATIONS] resolveIcon threw:', {
          iconPath: sanitizeUserPaths(request.iconPath),
          errorChain: extractSanitizedCauseChain(err),
        });
      }
    }

    let instance: SystemNotificationInstanceLike | null = null;
    try {
      const created = new NotificationImpl(constructorOptions);
      instance = created;
      activeNotifications.add(created);

      const cleanup = (): void => {
        activeNotifications.delete(created);
      };

      created.on('click', () => {
        cleanup();
        if (disposed || !request.onClick) {
          return;
        }
        if (!claimActivationSlot()) {
          return;
        }
        invokeCallbackSafely('Notification click handler', request.onClick);
      });
      created.on('close', cleanup);
      created.on('failed', cleanup);

      created.show();
      return { shown: true };
    } catch (err: unknown) {
      if (instance !== null) {
        activeNotifications.delete(instance);
      }
      logger('[MAIN][NOTIFICATIONS] Failed to show system notification:', {
        errorChain: extractSanitizedCauseChain(err),
      });
      return { shown: false, reason: 'show-failed' };
    }
  }

  function getActiveCount(): number {
    return activeNotifications.size;
  }

  function dispose(): void {
    disposed = true;
    activeNotifications.clear();
  }

  return {
    show,
    getActiveCount,
    dispose,
  };
}
