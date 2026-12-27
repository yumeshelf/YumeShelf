import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import {
    BrowserWindow as ElectronBrowserWindow,
    Tray as ElectronTray,
    Menu as ElectronMenu,
    session as electronSession,
    shell as electronShell,
    dialog as electronDialog,
    type App,
    type BrowserWindow,
    type Session,
    type Tray,
} from 'electron';
import type { AppPathsInstance } from '../core/app-paths';
import { sanitizeUserPaths } from '../../shared/path-sanitizer';
import { sanitizeAndRedactText } from '../ipc/error-serializer';
import { attachWindowNavigationGuard } from './navigation-guard';

const cspInstalledSessions = new WeakSet<Session>();
let probeSequence = 0;

export function revealAndFocusWindow(win: BrowserWindow | null | undefined): boolean {
    if (!win || win.isDestroyed()) return false;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return true;
}

export function startupPathSummary(
    app: Pick<App, 'isPackaged' | 'getAppPath'> & { getPath(name: string): string }
) {
    return {
        pid: process.pid,
        cwd: process.cwd(),
        isPackaged: app.isPackaged,
        appPath: app.getAppPath(),
        exe: app.getPath('exe'),
        userData: app.getPath('userData'),
        sessionData: app.getPath('sessionData'),
        cache: app.getPath('cache'),
        temp: app.getPath('temp'),
        appData: app.getPath('appData')
    };
}

export async function probeWritableDir(
    dirPath: string
): Promise<{ ok: true } | { ok: false; error: string }> {
    const stamp = `${process.pid}-${Date.now()}-${++probeSequence}`;
    const src = path.join(dirPath, `codex-probe-${stamp}.tmp`);
    const dst = path.join(dirPath, `codex-probe-${stamp}.moved.tmp`);
    try {
        await fs.mkdir(dirPath, { recursive: true });
        await fs.writeFile(src, 'ok');
        await fs.rename(src, dst);
        await fs.unlink(dst);
        return { ok: true };
    } catch (err: unknown) {
        await fs.unlink(src).catch(() => {});
        await fs.unlink(dst).catch(() => {});
        const detail = err instanceof Error ? (err.stack || err.message) : String(err);
        return { ok: false, error: sanitizeAndRedactText(detail) };
    }
}

export async function logStartupDiagnostics(
    app: Pick<App, 'isPackaged' | 'getAppPath'> & { getPath(name: string): string }
): Promise<void> {
    const summary = startupPathSummary(app);
    const sanitizedSummary = Object.fromEntries(
        Object.entries(summary).map(([key, val]) => [key, sanitizeUserPaths(val)])
    );
    console.log(`[MAIN][STARTUP] path summary=${JSON.stringify(sanitizedSummary)}`);

    const dirsToProbe: [string, string][] = [
        ['userData', summary.userData],
        ['sessionData', summary.sessionData],
        ['cache', summary.cache]
    ];

    const probeResults = await Promise.all(
        dirsToProbe.map(async ([label, dirPath]) => {
            const exists = await fs.access(dirPath).then(
                () => true,
                () => false
            );
            const probe = await probeWritableDir(dirPath);
            return { label, dirPath, exists, probe };
        })
    );

    for (const { label, dirPath, exists, probe } of probeResults) {
        console.log(
            `[MAIN][STARTUP] dir probe ${label} exists=${exists} result=${JSON.stringify(probe)} path=${sanitizeUserPaths(dirPath)}`
        );
    }
}

export interface CreateMainWindowOptions {
    app: App;
    paths: AppPathsInstance;
    launchedAfterUpdate: boolean;
    platform?: NodeJS.Platform;
    startMinimized?: boolean;
    initialMinimizeToTray?: boolean;
}

export interface MainWindowControllerDeps {
    BrowserWindow?: typeof ElectronBrowserWindow;
    Tray?: typeof ElectronTray;
    Menu?: typeof ElectronMenu;
    session?: Pick<typeof electronSession, 'defaultSession'>;
    shell?: typeof electronShell;
    dialog?: typeof electronDialog;
}

export interface MainWindowController {
    createMainWindow(options: CreateMainWindowOptions): BrowserWindow;
    focusMainWindow(): boolean;
    isMainWindowFocused(): boolean;
    setMinimizeToTray(enabled: boolean): void;
    isHiddenToTray(): boolean;
    isQuitting(): boolean;
    getMainWindow(): BrowserWindow | null;
}

export function createMainWindowController(
    deps?: MainWindowControllerDeps
): MainWindowController {
    const BrowserWindowCtor = deps?.BrowserWindow ?? ElectronBrowserWindow;
    const TrayCtor = deps?.Tray ?? ElectronTray;
    const MenuApi = deps?.Menu ?? ElectronMenu;
    const shellApi = deps?.shell ?? electronShell;
    const dialogApi = deps?.dialog ?? electronDialog;

    let tray: Tray | null = null;
    let minimizeToTray = false;
    let hiddenToTray = false;
    let quitting = false;
    let mainWindow: BrowserWindow | null = null;
    let pathsConfig: AppPathsInstance | null = null;
    let electronApp: App | null = null;
    const boundApps = new WeakSet<App>();

    const destroyTrayIcon = (): void => {
        if (tray) {
            try {
                tray.destroy();
            } catch (e) {
                console.error(
                    '[TRAY] Failed to destroy tray:',
                    sanitizeUserPaths(e instanceof Error ? (e.stack || e.message) : e)
                );
            }
            tray = null;
        }
    };

    const updateTrayState = (): void => {
        if (minimizeToTray && hiddenToTray && mainWindow && !mainWindow.isDestroyed()) {
            createTrayIcon();
        } else {
            destroyTrayIcon();
        }
    };

    const focusMainWindow = (): boolean => {
        hiddenToTray = false;
        const focused = revealAndFocusWindow(mainWindow);
        updateTrayState();
        return focused;
    };

    const createTrayIcon = (): void => {
        if (tray) return;
        const trayIconPath = pathsConfig?.trayIconPath || pathsConfig?.mainWindowIconPath;
        if (!trayIconPath) return;

        try {
            tray = new TrayCtor(trayIconPath);
            const contextMenu = MenuApi.buildFromTemplate([
                {
                    label: 'Show YumeShelf',
                    click: () => {
                        focusMainWindow();
                    }
                },
                { type: 'separator' },
                {
                    label: 'Quit',
                    click: () => {
                        quitting = true;
                        destroyTrayIcon();
                        if (mainWindow && !mainWindow.isDestroyed()) {
                            mainWindow.close();
                        } else if (electronApp) {
                            electronApp.quit();
                        }
                    }
                }
            ]);
            tray.setToolTip('YumeShelf');
            tray.setContextMenu(contextMenu);

            tray.on('double-click', () => {
                focusMainWindow();
            });
        } catch (e) {
            console.error(
                '[TRAY] Failed to initialize tray:',
                sanitizeUserPaths(e instanceof Error ? (e.stack || e.message) : e)
            );
        }
    };

    const onBeforeQuit = (): void => {
        quitting = true;
        destroyTrayIcon();
    };

    const createMainWindow = ({
        app,
        paths,
        launchedAfterUpdate,
        platform,
        startMinimized,
        initialMinimizeToTray,
    }: CreateMainWindowOptions): BrowserWindow => {
        if (initialMinimizeToTray !== undefined) {
            minimizeToTray = Boolean(initialMinimizeToTray);
        }
        hiddenToTray = false;
        tray = null;

        const resolvedStartMinimized = startMinimized ?? process.argv.includes('--minimized');
        const shouldStartHiddenToTray = !launchedAfterUpdate && resolvedStartMinimized && minimizeToTray;
        const shouldStartMinimizedOnTaskbar =
            launchedAfterUpdate || (resolvedStartMinimized && !minimizeToTray);

        const win = new BrowserWindowCtor({
            width: 1200,
            height: 800,
            backgroundColor: '#121212',
            autoHideMenuBar: true,
            icon: paths.mainWindowIconPath,
            show: !shouldStartHiddenToTray && !shouldStartMinimizedOnTaskbar,
            webPreferences: {
                preload: paths.preloadPath,
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true
            }
        });

        win.removeMenu();
        win.setMenuBarVisibility(false);

        const devServerUrl = process.env.VITE_DEV_SERVER_URL;
        const scriptSrc =
            !app.isPackaged && devServerUrl ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'";

        // Dynamic Content Security Policy (SEC-06)
        const targetSession = (deps?.session ?? electronSession).defaultSession;
        if (!cspInstalledSessions.has(targetSession)) {
            targetSession.webRequest.onHeadersReceived((details, callback) => {
                callback({
                    responseHeaders: {
                        ...details.responseHeaders,
                        'Content-Security-Policy': [
                            `default-src 'self'; ${scriptSrc}; style-src 'self' 'unsafe-inline'; img-src 'self' data: game-icon:; connect-src 'self'`
                        ]
                    }
                });
            });
            cspInstalledSessions.add(targetSession);
        }

        win.on('page-title-updated', (event) => {
            if (!app.isPackaged) {
                event.preventDefault();
                win.setTitle('YumeShelf (Develop)');
            }
        });

        win.webContents.on('console-message', (event, _level, legacyMessage) => {
            const eventRecord = event as unknown as {
                sender?: { isDestroyed?: () => boolean };
                message?: unknown;
            };
            if (win.isDestroyed() || eventRecord?.sender?.isDestroyed?.()) return;
            const message =
                typeof eventRecord?.message === 'string' ? eventRecord.message : legacyMessage;
            console.log(`[RENDERER-LOG] ${sanitizeAndRedactText(message)}`);
        });

        attachWindowNavigationGuard(win.webContents, {
            devServerUrl,
            allowedHtmlPath: paths?.indexHtmlPath,
            platform,
            shell: shellApi,
            logTag: '[MainWindow]',
        });

        win.webContents.on('render-process-gone', (_event, details) => {
            const reason = details?.reason ?? 'unknown';
            const exitCode = details?.exitCode ?? -1;
            console.error('[MainWindow] Render process gone:', { reason, exitCode });

            // 1. Normal shutdown suppression
            if (quitting) {
                return;
            }

            // 2. Clean exit handling
            if (reason === 'clean-exit') {
                app.quit();
                return;
            }

            // 3. Unexpected crash handling
            destroyTrayIcon();
            mainWindow = null;
            try {
                if (!win.isDestroyed()) {
                    win.destroy();
                }
            } catch (destroyErr) {
                console.error('[MainWindow] Error destroying crashed window:', {
                    error: sanitizeUserPaths(
                        destroyErr instanceof Error ? destroyErr.message : destroyErr
                    ),
                    stack:
                        destroyErr instanceof Error && destroyErr.stack
                            ? sanitizeUserPaths(destroyErr.stack)
                            : undefined,
                });
            }

            try {
                const choice = dialogApi.showMessageBoxSync({
                    type: 'error',
                    title: 'YumeShelf Renderer Crash',
                    message: 'The YumeShelf display process terminated unexpectedly.',
                    detail: `Reason: ${reason} (Exit Code: ${exitCode})\n\nWould you like to relaunch the application or exit?`,
                    buttons: ['Relaunch', 'Exit'],
                    defaultId: 0,
                    cancelId: 1,
                    noLink: true
                });

                if (choice === 0) {
                    app.relaunch();
                    app.exit(0);
                } else {
                    app.quit();
                }
            } catch (dialogErr) {
                console.error('[MainWindow] Failed to display crash recovery dialog:', {
                    error: sanitizeUserPaths(
                        dialogErr instanceof Error ? dialogErr.message : dialogErr
                    ),
                    stack:
                        dialogErr instanceof Error && dialogErr.stack
                            ? sanitizeUserPaths(dialogErr.stack)
                            : undefined,
                });
                app.quit();
            }
        });

        mainWindow = win;
        pathsConfig = paths;
        electronApp = app;
        hiddenToTray = shouldStartHiddenToTray;

        win.on('show', () => {
            hiddenToTray = false;
            updateTrayState();
        });

        win.on('restore', () => {
            hiddenToTray = false;
            updateTrayState();
        });

        win.on('close', (event) => {
            if (!quitting && minimizeToTray) {
                event.preventDefault();
                hiddenToTray = true;
                win.hide();
                updateTrayState();
            }
        });

        win.once('closed', () => {
            if (mainWindow === win) {
                mainWindow = null;
                hiddenToTray = false;
            }
        });

        if (!boundApps.has(app)) {
            app.on?.('before-quit', onBeforeQuit);
            boundApps.add(app);
        }

        if (shouldStartMinimizedOnTaskbar) {
            win.minimize();
        }

        updateTrayState();

        if (process.env.VITE_DEV_SERVER_URL) {
            win.loadURL(process.env.VITE_DEV_SERVER_URL);
        } else {
            win.loadFile(paths.indexHtmlPath);
        }

        return win;
    };

    return {
        createMainWindow,
        focusMainWindow,
        isMainWindowFocused: () =>
            Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()),
        setMinimizeToTray: (enabled: boolean) => {
            minimizeToTray = Boolean(enabled);
            updateTrayState();
        },
        isHiddenToTray: () => hiddenToTray,
        isQuitting: () => quitting,
        getMainWindow: () => mainWindow,
    };
}
