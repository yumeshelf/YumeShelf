import { afterEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { pathToFileURL } from 'node:url';

vi.mock('electron', () => ({
    app: undefined,
    BrowserWindow: undefined,
    dialog: undefined,
    shell: undefined,
}));

import { createIpcRegistrar } from '../ipc/router';
import { createSaveEditorWindowManager } from './save-editor-window-manager';

describe('createSaveEditorWindowManager', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    function createWindowManagerHarness(customOverrides: Record<string, unknown> = {}) {
        const listeners = new Map<string, (...args: unknown[]) => unknown>();
        const appListeners = new Map<string, (...args: unknown[]) => unknown>();
        const defaultSaveEditorHtml =
            customOverrides.platform === 'win32'
                ? path.win32.join('D:', 'Projects', 'YumeShelf', 'dist', 'renderer', 'save-editor.html')
                : path.resolve('/Projects/YumeShelf/dist/renderer/save-editor.html');
        const resolvedPaths = (customOverrides.paths as {
            preloadPath: string;
            mainWindowIconPath: string;
            indexHtmlPath: string;
            saveEditorHtmlPath: string;
        } | undefined) ?? {
            preloadPath: 'preload.js',
            mainWindowIconPath: 'icon.png',
            indexHtmlPath: path.resolve('/Projects/YumeShelf/dist/renderer/index.html'),
            saveEditorHtmlPath: defaultSaveEditorHtml,
        };
        const rawAllowedPath = resolvedPaths.saveEditorHtmlPath;
        const allowedUrl =
            customOverrides.platform === 'win32' && /^[A-Za-z]:[\\/]/.test(rawAllowedPath)
                ? 'file:///' + rawAllowedPath.replace(/\\/g, '/')
                : pathToFileURL(rawAllowedPath).href;

        const mockIpcMain = {
            handle: vi.fn(),
            on: vi.fn((channel: string, listener: (...args: unknown[]) => unknown) => {
                listeners.set(channel, (event: unknown, ...args: unknown[]) => {
                    const effectiveEvent =
                        event && typeof event === 'object' && !('senderFrame' in event)
                            ? { ...(event as Record<string, unknown>), senderFrame: { url: allowedUrl } }
                            : event;
                    return listener(effectiveEvent, ...args);
                });
            }),
        };

        const mockApp = {
            on: vi.fn((event: string, listener: (...args: unknown[]) => unknown) => {
                appListeners.set(event, listener);
            }),
            emit: (event: string, ...args: unknown[]) => {
                appListeners.get(event)?.(...args);
            },
        };

        const mockShell = {
            openExternal: vi.fn(async (_url: string) => {}),
        };

        const mockDialog = {
            showMessageBox: vi.fn(async () => ({ response: 1 })),
        };

        const winListeners = new Map<string, (...args: unknown[]) => unknown>();
        const webContentsListeners = new Map<string, (...args: unknown[]) => unknown>();
        let windowOpenHandler: ((details: { url: string }) => unknown) | null = null;

        const mockWindowInstance = {
            id: 1,
            isDestroyed: vi.fn(() => false),
            isMinimized: vi.fn(() => false),
            restore: vi.fn(),
            focus: vi.fn(),
            destroy: vi.fn(),
            removeMenu: vi.fn(),
            setMenuBarVisibility: vi.fn(),
            loadFile: vi.fn(async () => {}),
            loadURL: vi.fn(async () => {}),
            on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
                winListeners.set(event, cb);
            }),
            emit: (event: string, ...args: unknown[]) => {
                winListeners.get(event)?.(...args);
            },
            webContents: {
                on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
                    webContentsListeners.set(event, cb);
                }),
                emit: (event: string, ...args: unknown[]) => {
                    return webContentsListeners.get(event)?.(...args);
                },
                setWindowOpenHandler: vi.fn((cb: (details: { url: string }) => unknown) => {
                    windowOpenHandler = cb;
                }),
                getWindowOpenHandler: () => windowOpenHandler,
            },
        };

        const mockBrowserWindow = vi.fn(function () {
            return mockWindowInstance;
        });

        const platform = (customOverrides.platform as NodeJS.Platform | undefined) ?? process.platform;
        const ipcRegistrar = createIpcRegistrar(
            mockIpcMain as unknown as Electron.IpcMain,
            {
                paths: resolvedPaths,
                platform,
                isPackaged: true,
            }
        );

        const manager = createSaveEditorWindowManager({
            app: mockApp as unknown as Electron.App,
            ipcRegistrar,
            paths: resolvedPaths as never,
            shell: mockShell as unknown as Electron.Shell,
            dialog: mockDialog as unknown as Electron.Dialog,
            browserWindow: (
                'browserWindow' in customOverrides ? customOverrides.browserWindow : mockBrowserWindow
            ) as unknown as typeof Electron.BrowserWindow,
            saveEditorService: customOverrides.saveEditorService as
                | { evictCachedSave?: (gameKey?: string) => void }
                | undefined,
            platform,
        });
        manager.registerHandlers();

        return {
            manager,
            listeners,
            mockApp,
            mockShell,
            mockDialog,
            mockBrowserWindow,
            mockWindowInstance,
        };
    }

    it('logs warning and does not crash when BrowserWindowConstructor is not available', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { listeners } = createWindowManagerHarness({ browserWindow: null });
        const listener = listeners.get('save-editor:open-window');
        expect(listener).toBeDefined();
        expect(() => listener!({}, 'valid-game')).not.toThrow();
        expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining('BrowserWindowConstructor is not available')
        );
    });

    it('validates gameKey ingress, configures sandbox: true, reuses/restores existing window, exposes live getWindow, and cleans up on closed', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { manager, listeners, mockBrowserWindow, mockWindowInstance } = createWindowManagerHarness();
        const listener = listeners.get('save-editor:open-window')!;

        listener({}, '');
        listener({}, '   ');
        listener({}, null);
        listener({}, '../evil');
        listener({}, 'a\\b');
        listener({}, 'a/__proto__');
        expect(mockBrowserWindow).not.toHaveBeenCalled();
        expect(manager.getWindow('valid-game')).toBeUndefined();

        listener({}, 'valid-game');
        expect(mockBrowserWindow).toHaveBeenCalledTimes(1);
        expect(mockBrowserWindow).toHaveBeenCalledWith(
            expect.objectContaining({
                webPreferences: expect.objectContaining({
                    sandbox: true,
                    contextIsolation: true,
                    nodeIntegration: false,
                }),
            })
        );
        expect(manager.getWindow('valid-game')).toBe(mockWindowInstance);

        mockWindowInstance.isDestroyed.mockReturnValueOnce(true);
        expect(manager.getWindow('valid-game')).toBeUndefined();

        mockWindowInstance.isMinimized.mockReturnValueOnce(true);
        listener({}, 'valid-game');
        expect(mockBrowserWindow).toHaveBeenCalledTimes(1);
        expect(mockWindowInstance.restore).toHaveBeenCalledTimes(1);
        expect(mockWindowInstance.focus).toHaveBeenCalledTimes(1);

        mockWindowInstance.emit('closed');
        expect(manager.getWindow('valid-game')).toBeUndefined();
        listener({}, 'valid-game');
        expect(mockBrowserWindow).toHaveBeenCalledTimes(2);
        expect(warnSpy).toHaveBeenCalled();
    });

    it('forwards sanitized, redacted, and truncated console-message logs, suppresses destroyed windows/senders, and supports legacy positional arguments', () => {
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        const { listeners, mockWindowInstance } = createWindowManagerHarness();
        const listener = listeners.get('save-editor:open-window')!;
        const secret = 'sk-console-secret-1234567890abcdef';

        listener({}, 'C:/Users/alice/game-1');

        // Object-form console-message event with user path and secret
        mockWindowInstance.webContents.emit('console-message', {
            sender: { isDestroyed: () => false },
            level: 'warning',
            message: `Loaded C:\\Users\\alice\\save.dat apiKey=${secret}`,
        });
        expect(logSpy).toHaveBeenCalledTimes(1);
        const logged = String(logSpy.mock.calls[0][0]);
        expect(logged).toContain('[save-editor][RENDERER-LOG][level:warning][<USER_DIR>/game-1]');
        expect(logged).toContain('<USER_DIR>\\save.dat');
        expect(logged).toContain('[REDACTED]');
        expect(logged).not.toContain('alice');
        expect(logged).not.toContain(secret);

        // Legacy positional fallback (event, legacyLevel, legacyMessage)
        logSpy.mockClear();
        mockWindowInstance.webContents.emit(
            'console-message',
            { sender: { isDestroyed: () => false } },
            2,
            `Legacy C:\\Users\\alice\\legacy.dat apiKey=${secret}`
        );
        expect(logSpy).toHaveBeenCalledTimes(1);
        const legacyLogged = String(logSpy.mock.calls[0][0]);
        expect(legacyLogged).toContain('[save-editor][RENDERER-LOG][level:2][<USER_DIR>/game-1]');
        expect(legacyLogged).toContain('<USER_DIR>\\legacy.dat');
        expect(legacyLogged).toContain('[REDACTED]');
        expect(legacyLogged).not.toContain('alice');
        expect(legacyLogged).not.toContain(secret);

        // Truncates emitted messages at 2,000 characters
        logSpy.mockClear();
        mockWindowInstance.webContents.emit('console-message', {
            sender: { isDestroyed: () => false },
            level: 'info',
            message: 'x'.repeat(2500),
        });
        const prefix = '[save-editor][RENDERER-LOG][level:info][<USER_DIR>/game-1] ';
        expect(String(logSpy.mock.calls[0][0])).toBe(prefix + 'x'.repeat(2000));

        // Suppressed when sender is destroyed
        logSpy.mockClear();
        mockWindowInstance.webContents.emit('console-message', {
            sender: { isDestroyed: () => true },
            level: 'warning',
            message: 'Should be suppressed',
        });
        expect(logSpy).not.toHaveBeenCalled();

        // Suppressed when saveEditorWin is destroyed
        mockWindowInstance.isDestroyed.mockReturnValue(true);
        mockWindowInstance.webContents.emit('console-message', {
            sender: { isDestroyed: () => false },
            level: 'warning',
            message: 'Should also be suppressed',
        });
        expect(logSpy).not.toHaveBeenCalled();
    });

    it('handles render-process-gone crash recovery dialog (reopen on 0, close on 1, suppress on clean-exit / isQuitting) and sanitizes/redacts crash logs', async () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { listeners, mockApp, mockBrowserWindow, mockDialog, mockWindowInstance } =
            createWindowManagerHarness();
        const listener = listeners.get('save-editor:open-window')!;
        const secret = 'sk-crash-secret-9876543210abcdef';

        listener({}, `C:/Users/alice/apiKey=${secret}`);
        expect(mockBrowserWindow).toHaveBeenCalledTimes(1);

        // Reopen when user chooses 0
        mockDialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
        await mockWindowInstance.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
        expect(mockDialog.showMessageBox).toHaveBeenCalledTimes(1);
        expect(mockBrowserWindow).toHaveBeenCalledTimes(2);
        const loggedErr = JSON.stringify(errSpy.mock.calls);
        expect(loggedErr).toContain('<USER_DIR>');
        expect(loggedErr).toContain('[REDACTED]');
        expect(loggedErr).not.toContain('alice');
        expect(loggedErr).not.toContain(secret);

        // Clean exit suppresses dialog
        mockDialog.showMessageBox.mockClear();
        await mockWindowInstance.webContents.emit('render-process-gone', {}, { reason: 'clean-exit', exitCode: 0 });
        expect(mockDialog.showMessageBox).not.toHaveBeenCalled();

        // isQuitting suppresses dialog
        listener({}, 'valid-game');
        mockApp.emit('before-quit');
        await mockWindowInstance.webContents.emit('render-process-gone', {}, { reason: 'killed', exitCode: 1 });
        expect(mockDialog.showMessageBox).not.toHaveBeenCalled();
    });

    it('enforces setWindowOpenHandler and will-navigate containment in dev and Windows case-insensitive prod', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.stubEnv('VITE_DEV_SERVER_URL', 'http://localhost:5173');
        const { listeners, mockShell, mockWindowInstance } = createWindowManagerHarness({
            platform: 'win32',
        });
        const listener = listeners.get('save-editor:open-window')!;

        listener({}, 'valid-game');
        expect(mockWindowInstance.loadURL).toHaveBeenCalledWith(
            'http://localhost:5173/save-editor.html?gameKey=valid-game'
        );

        const openHandler = mockWindowInstance.webContents.getWindowOpenHandler()!;
        expect(openHandler({ url: 'https://example.com' })).toEqual({ action: 'deny' });
        expect(mockShell.openExternal).toHaveBeenCalledWith('https://example.com/');

        // Dev origin allowed
        const devEvt = { preventDefault: vi.fn() };
        mockWindowInstance.webContents.emit('will-navigate', devEvt, 'http://localhost:5173/other');
        expect(devEvt.preventDefault).not.toHaveBeenCalled();

        // Case-insensitive Windows file path allowed
        const winFileEvt = { preventDefault: vi.fn() };
        mockWindowInstance.webContents.emit(
            'will-navigate',
            winFileEvt,
            'file:///d:/projects/yumeshelf/dist/renderer/save-editor.html?gameKey=valid-game'
        );
        expect(winFileEvt.preventDefault).not.toHaveBeenCalled();

        // Sibling directory traversal blocked
        const siblingEvt = { preventDefault: vi.fn() };
        mockWindowInstance.webContents.emit(
            'will-navigate',
            siblingEvt,
            'file:///D:/Projects/YumeShelf/dist/renderer-evil/save-editor.html'
        );
        expect(siblingEvt.preventDefault).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalled();
    });

    it('evicts single game cache on closed and render-process-gone, guards stale windows, and isolates evictCachedSave throws', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const evictCachedSave = vi.fn();

        const createdWindows: Array<{
            winListeners: Map<string, (...args: unknown[]) => unknown>;
            webContentsListeners: Map<string, (...args: unknown[]) => unknown>;
            instance: Record<string, unknown>;
        }> = [];

        const mockBrowserWindow = vi.fn(function () {
            const winListeners = new Map<string, (...args: unknown[]) => unknown>();
            const webContentsListeners = new Map<string, (...args: unknown[]) => unknown>();
            const instance = {
                isDestroyed: vi.fn(() => false),
                isMinimized: vi.fn(() => false),
                restore: vi.fn(),
                focus: vi.fn(),
                destroy: vi.fn(),
                removeMenu: vi.fn(),
                setMenuBarVisibility: vi.fn(),
                loadFile: vi.fn(async () => {}),
                loadURL: vi.fn(async () => {}),
                on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
                    winListeners.set(event, cb);
                }),
                webContents: {
                    on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
                        webContentsListeners.set(event, cb);
                    }),
                    setWindowOpenHandler: vi.fn(),
                },
            };
            createdWindows.push({ winListeners, webContentsListeners, instance });
            return instance;
        });

        const { listeners } = createWindowManagerHarness({
            browserWindow: mockBrowserWindow,
            saveEditorService: { evictCachedSave },
        });
        const open = listeners.get('save-editor:open-window')!;

        // 1. closed evicts single gameKey
        open({}, 'game-a');
        const firstWin = createdWindows[0];
        firstWin.winListeners.get('closed')!();
        expect(evictCachedSave).toHaveBeenCalledTimes(1);
        expect(evictCachedSave).toHaveBeenCalledWith('game-a');

        // 2. render-process-gone evicts single gameKey BEFORE destroy()
        evictCachedSave.mockClear();
        open({}, 'game-b');
        const secondWin = createdWindows[1];
        const callOrder: string[] = [];
        evictCachedSave.mockImplementationOnce(() => callOrder.push('evict'));
        (secondWin.instance.destroy as ReturnType<typeof vi.fn>).mockImplementationOnce(() => callOrder.push('destroy'));
        await secondWin.webContentsListeners.get('render-process-gone')!({}, { reason: 'clean-exit', exitCode: 0 });
        expect(evictCachedSave).toHaveBeenCalledWith('game-b');
        expect(callOrder).toEqual(['evict', 'destroy']);

        // 3. Stale window firing closed or render-process-gone does NOT evict replacement window
        evictCachedSave.mockClear();
        open({}, 'game-b');
        const replacementWin = createdWindows[2];
        expect(replacementWin).not.toBe(secondWin);
        secondWin.winListeners.get('closed')!();
        await secondWin.webContentsListeners.get('render-process-gone')!({}, { reason: 'clean-exit', exitCode: 0 });
        expect(evictCachedSave).not.toHaveBeenCalled();

        // 4. Throwing evictCachedSave is caught and logged sanitized without breaking cleanup
        evictCachedSave.mockImplementationOnce(() => {
            throw new Error('evict boom C:\\Users\\alice\\secret.json');
        });
        expect(() => replacementWin.winListeners.get('closed')!()).not.toThrow();
        expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining('Non-fatal error evicting cached save'),
            expect.objectContaining({
                error: expect.not.stringContaining('alice'),
            })
        );
        errSpy.mockRestore();
    });
});
