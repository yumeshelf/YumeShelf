import {
    BrowserWindow,
    BrowserWindow as electronBrowserWindow,
    dialog as electronDialog,
    shell as electronShell,
} from 'electron';
import {
    sanitizeAndRedactText,
} from '../ipc/error-serializer';
import { isValidGameKey } from '../ipc/ingress-guards';
import type { ControllerIpcOptions } from '../ipc/types';
import type { SaveEditorService } from '../save-editor';
import { attachWindowNavigationGuard } from './navigation-guard';

export type SaveEditorWindowManagerOptions = Pick<
    ControllerIpcOptions,
    'ipcRegistrar' | 'app' | 'browserWindow' | 'dialog' | 'shell' | 'paths' | 'platform'
> & {
    readonly saveEditorService?: Pick<SaveEditorService, 'evictCachedSave'>;
};

export interface SaveEditorWindowManager {
    registerHandlers(): void;
    getWindow(gameKey: string): BrowserWindow | undefined;
}

const MAX_CONSOLE_LOG_CHARS = 2000;

export function createSaveEditorWindowManager(
    options: SaveEditorWindowManagerOptions
): SaveEditorWindowManager {
    const openWindows = new Map<string, BrowserWindow>();
    let isQuitting = false;
    let beforeQuitBound = false;

    const evictGameCache = (gameKey: string): void => {
        try {
            options.saveEditorService?.evictCachedSave?.(gameKey);
        } catch (evictErr: unknown) {
            console.warn('[save-editor] Non-fatal error evicting cached save for window:', {
                gameKey: sanitizeAndRedactText(gameKey),
                error: sanitizeAndRedactText(evictErr instanceof Error ? evictErr.message : String(evictErr)),
                stack: evictErr instanceof Error && evictErr.stack ? sanitizeAndRedactText(evictErr.stack) : undefined,
            });
        }
    };

    const getWindow = (gameKey: string): BrowserWindow | undefined => {
        const win = openWindows.get(gameKey);
        return win && !win.isDestroyed() ? win : undefined;
    };

    const openSaveEditorWindow = (gameKey: unknown): void => {
        if (!isValidGameKey(gameKey)) {
            console.warn(
                '[IPC][save-editor:open-window] Invalid gameKey received:',
                typeof gameKey === 'string' ? sanitizeAndRedactText(gameKey) : typeof gameKey
            );
            return;
        }
        const normalizedGameKey = gameKey;

        const existingWin = getWindow(normalizedGameKey);
        if (existingWin) {
            if (existingWin.isMinimized?.()) {
                existingWin.restore?.();
            }
            existingWin.focus?.();
            return;
        }

        const BrowserWindowConstructor = options.browserWindow || electronBrowserWindow;
        if (typeof BrowserWindowConstructor !== 'function') {
            console.warn('[IPC][save-editor:open-window] BrowserWindowConstructor is not available in headless runtime');
            return;
        }

        const { paths } = options;
        const shell = options.shell || electronShell;

        const saveEditorWin = new BrowserWindowConstructor({
            width: 1000,
            height: 700,
            backgroundColor: '#121212',
            autoHideMenuBar: true,
            icon: paths ? paths.mainWindowIconPath : undefined,
            webPreferences: {
                preload: paths ? paths.preloadPath : undefined,
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
            },
        });

        openWindows.set(normalizedGameKey, saveEditorWin);

        saveEditorWin.on?.('closed', () => {
            if (openWindows.get(normalizedGameKey) === saveEditorWin) {
                openWindows.delete(normalizedGameKey);
                evictGameCache(normalizedGameKey);
            }
        });

        saveEditorWin.webContents?.on?.('render-process-gone', async (_event: Electron.Event, details: Electron.RenderProcessGoneDetails) => {
            const reason = details?.reason ?? 'unknown';
            const exitCode = details?.exitCode ?? -1;
            const sanitizedKey = sanitizeAndRedactText(normalizedGameKey);
            const message = `Render process gone for gameKey "${sanitizedKey}": reason=${reason}, exitCode=${exitCode}`;
            console.error(`[save-editor] ${message}`);
            if (openWindows.get(normalizedGameKey) === saveEditorWin) {
                openWindows.delete(normalizedGameKey);
                evictGameCache(normalizedGameKey);
            }
            try {
                if (!saveEditorWin.isDestroyed()) {
                    saveEditorWin.destroy();
                }
            } catch (destroyErr) {
                console.warn('[save-editor] Non-fatal error destroying window after render-process-gone:', {
                    gameKey: sanitizedKey,
                    error: sanitizeAndRedactText(destroyErr instanceof Error ? destroyErr.message : destroyErr),
                    stack: destroyErr instanceof Error && destroyErr.stack ? sanitizeAndRedactText(destroyErr.stack) : undefined,
                });
            }

            if (reason === 'clean-exit' || isQuitting) {
                return;
            }

            const dialog = options.dialog || electronDialog;
            if (typeof dialog?.showMessageBox === 'function') {
                try {
                    const res = await dialog.showMessageBox({
                        type: 'error',
                        title: 'Save Editor Crashed',
                        message: 'The Save Editor window terminated unexpectedly.',
                        detail: `Reason: ${reason} (Exit Code: ${exitCode})\n\nAny unsaved edits in that window could not be preserved.`,
                        buttons: ['Reopen Save Editor', 'Close'],
                        defaultId: 0,
                        cancelId: 1,
                        noLink: true,
                    });
                    if (isQuitting) {
                        return;
                    }
                    if (res?.response === 0) {
                        openSaveEditorWindow(normalizedGameKey);
                    }
                } catch (dialogErr) {
                    console.warn('[save-editor] Failed to display crash recovery dialog:', {
                        gameKey: sanitizedKey,
                        error: sanitizeAndRedactText(dialogErr instanceof Error ? dialogErr.message : dialogErr),
                        stack: dialogErr instanceof Error && dialogErr.stack ? sanitizeAndRedactText(dialogErr.stack) : undefined,
                    });
                }
            }
        });

        const devServerUrl = process.env.VITE_DEV_SERVER_URL;
        attachWindowNavigationGuard(saveEditorWin.webContents, {
            devServerUrl,
            allowedHtmlPath: paths?.saveEditorHtmlPath,
            platform: options.platform,
            shell,
            logTag: '[save-editor]',
        });

        saveEditorWin.removeMenu?.();
        saveEditorWin.setMenuBarVisibility?.(false);

        saveEditorWin.webContents?.on?.('console-message', (event, legacyLevel, legacyMessage) => {
            const eventRecord = event as unknown as {
                sender?: { isDestroyed?: () => boolean };
                level?: unknown;
                message?: unknown;
            };
            if (saveEditorWin.isDestroyed() || eventRecord?.sender?.isDestroyed?.()) return;
            const level = eventRecord?.level ?? legacyLevel;
            const message = typeof eventRecord?.message === 'string' ? eventRecord.message : legacyMessage;
            const sanitized = sanitizeAndRedactText(message).slice(0, MAX_CONSOLE_LOG_CHARS);
            const sanitizedKey = sanitizeAndRedactText(normalizedGameKey);
            const safeLevel = typeof level === 'string' || typeof level === 'number' ? String(level) : 'unknown';
            console.log(`[save-editor][RENDERER-LOG][level:${safeLevel}][${sanitizedKey}] ${sanitized}`);
        });

        if (paths) {
            if (process.env.VITE_DEV_SERVER_URL) {
                saveEditorWin.loadURL?.(`${process.env.VITE_DEV_SERVER_URL}/save-editor.html?gameKey=${encodeURIComponent(normalizedGameKey)}`);
            } else {
                saveEditorWin.loadFile?.(paths.saveEditorHtmlPath, {
                    search: `gameKey=${encodeURIComponent(normalizedGameKey)}`,
                });
            }
        }
    };

    const registerHandlers = (): void => {
        const { ipcRegistrar } = options;
        if (!ipcRegistrar) return;

        isQuitting = false;
        if (!beforeQuitBound && typeof options.app?.on === 'function') {
            options.app.on('before-quit', () => {
                isQuitting = true;
            });
            beforeQuitBound = true;
        }

        ipcRegistrar.on('save-editor:open-window', (_event, gameKey) => {
            openSaveEditorWindow(gameKey);
        });
    };

    return {
        registerHandlers,
        getWindow,
    };
}
