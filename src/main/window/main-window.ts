import * as path from 'node:path';
import * as fsSync from 'node:fs';
import { BrowserWindow, Tray, Menu, ipcMain, session, shell, dialog, type App } from 'electron';
import type { AppPathsInstance } from '../core/app-paths';
import { sanitizeUserPaths } from '../../shared/path-sanitizer';
import { assertAllowedSenderFrame, type SenderGuardOptions } from '../ipc/sender-guard';
import { attachWindowNavigationGuard } from './navigation-guard';

let tray: Tray | null = null;
let minimizeToTray = false;
let isHiddenToTray = false;
let isQuitting = false;
let mainWindow: BrowserWindow | null = null;
let pathsConfig: AppPathsInstance | null = null;
let electronApp: App | null = null;
let senderGuardOptions: SenderGuardOptions | null = null;

export function _resetMainWindowStateForTesting(): void {
    isQuitting = false;
    minimizeToTray = false;
    isHiddenToTray = false;
    tray = null;
    mainWindow = null;
    pathsConfig = null;
    electronApp = null;
    senderGuardOptions = null;
}

export function revealAndFocusWindow(win: BrowserWindow | null | undefined): boolean {
    if (!win || win.isDestroyed()) return false;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return true;
}

export function focusMainWindow(): boolean {
    isHiddenToTray = false;
    const focused = revealAndFocusWindow(mainWindow);
    updateTrayState();
    return focused;
}

export function isMainWindowFocused(): boolean {
    return Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused());
}

function createTrayIcon(): void {
    if (tray) return;
    const trayIconPath = pathsConfig?.trayIconPath || pathsConfig?.mainWindowIconPath;
    if (!trayIconPath) return;

    try {
        tray = new Tray(trayIconPath);
        const contextMenu = Menu.buildFromTemplate([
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
                    isQuitting = true;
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
        console.error('[TRAY] Failed to initialize tray:', sanitizeUserPaths(e instanceof Error ? (e.stack || e.message) : e));
    }
}

function destroyTrayIcon(): void {
    if (tray) {
        try {
            tray.destroy();
        } catch (e) {
            console.error('[TRAY] Failed to destroy tray:', sanitizeUserPaths(e instanceof Error ? (e.stack || e.message) : e));
        }
        tray = null;
    }
}

function updateTrayState(): void {
    if (minimizeToTray && isHiddenToTray && mainWindow && !mainWindow.isDestroyed()) {
        createTrayIcon();
    } else {
        destroyTrayIcon();
    }
}

ipcMain.on('set-minimize-to-tray', (event, enabled) => {
    try {
        assertAllowedSenderFrame(event, 'set-minimize-to-tray', senderGuardOptions ?? undefined);
    } catch {
        return;
    }
    minimizeToTray = !!enabled;
    updateTrayState();
});

export function startupPathSummary(app: Pick<App, 'isPackaged' | 'getAppPath'> & { getPath(name: string): string }) {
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

export function probeWritableDir(dirPath: string) {
    const stamp = `${process.pid}-${Date.now()}`;
    const src = path.join(dirPath, `codex-probe-${stamp}.tmp`);
    const dst = path.join(dirPath, `codex-probe-${stamp}.moved.tmp`);
    try {
        fsSync.mkdirSync(dirPath, { recursive: true });
        fsSync.writeFileSync(src, 'ok');
        fsSync.renameSync(src, dst);
        fsSync.unlinkSync(dst);
        return { ok: true };
    } catch (err: unknown) {
        const detail = err instanceof Error ? (err.stack || err.message) : String(err);
        return { ok: false, error: detail };
    }
}

export function logStartupDiagnostics(app: Pick<App, 'isPackaged' | 'getAppPath'> & { getPath(name: string): string }): void {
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

    for (const [label, dirPath] of dirsToProbe) {
        const exists = fsSync.existsSync(dirPath);
        const probe = probeWritableDir(dirPath);
        const sanitizedProbe = probe.ok
            ? probe
            : { ok: false, error: sanitizeUserPaths(probe.error) };
        console.log(`[MAIN][STARTUP] dir probe ${label} exists=${exists} result=${JSON.stringify(sanitizedProbe)} path=${sanitizeUserPaths(dirPath)}`);
    }
}

export interface CreateMainWindowOptions {
    app: App;
    paths: AppPathsInstance;
    launchedAfterUpdate: boolean;
    platform?: NodeJS.Platform;
    startMinimized?: boolean;
}

export function createMainWindow({
    app,
    paths,
    launchedAfterUpdate,
    platform,
    startMinimized
}: CreateMainWindowOptions): BrowserWindow {
    isQuitting = false;
    minimizeToTray = false;
    isHiddenToTray = false;
    tray = null;

    // Read initial DB config for minimizeToTray
    try {
        if (paths?.dbFile && fsSync.existsSync(paths.dbFile)) {
            const db = JSON.parse(fsSync.readFileSync(paths.dbFile, 'utf8'));
            if (typeof db?.config?.minimizeToTray === 'boolean') {
                minimizeToTray = db.config.minimizeToTray;
            }
        }
    } catch (e) {
        console.error('[TRAY] Failed to read initial minimizeToTray config:', sanitizeUserPaths(e instanceof Error ? (e.stack || e.message) : e));
    }

    const resolvedStartMinimized = startMinimized ?? process.argv.includes('--minimized');
    const shouldStartHiddenToTray = !launchedAfterUpdate && resolvedStartMinimized && minimizeToTray;
    const shouldStartMinimizedOnTaskbar = launchedAfterUpdate || (resolvedStartMinimized && !minimizeToTray);

    const win = new BrowserWindow({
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
    const scriptSrc = !app.isPackaged && devServerUrl ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'";

    // Dynamic Content Security Policy (SEC-06)
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
        callback({
            responseHeaders: {
                ...details.responseHeaders,
                'Content-Security-Policy': [
                    `default-src 'self'; ${scriptSrc}; style-src 'self' 'unsafe-inline'; img-src 'self' data: game-icon:; connect-src 'self'`
                ]
            }
        });
    });
    win.on('page-title-updated', (event) => {
        if (!app.isPackaged) {
            event.preventDefault();
            win.setTitle('YumeShelf (Develop)');
        }
    });
    win.webContents.on('console-message', (event, _level, legacyMessage) => {
        if (win.isDestroyed() || (event as any)?.sender?.isDestroyed?.()) return;
        const message = typeof (event as any)?.message === 'string' ? (event as any).message : legacyMessage;
        console.log(`[RENDERER-LOG] ${sanitizeUserPaths(message)}`);
    });

    attachWindowNavigationGuard(win.webContents, {
        devServerUrl,
        allowedHtmlPath: paths?.indexHtmlPath,
        platform,
        shell,
        logTag: '[MainWindow]',
    });

    win.webContents.on('render-process-gone', (_event, details) => {
        const reason = details?.reason ?? 'unknown';
        const exitCode = details?.exitCode ?? -1;
        console.error('[MainWindow] Render process gone:', { reason, exitCode });

        // 1. Normal shutdown suppression
        if (isQuitting) {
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
                error: sanitizeUserPaths(destroyErr instanceof Error ? destroyErr.message : destroyErr),
                stack: destroyErr instanceof Error && destroyErr.stack ? sanitizeUserPaths(destroyErr.stack) : undefined,
            });
        }

        try {
            const choice = dialog.showMessageBoxSync({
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
                error: sanitizeUserPaths(dialogErr instanceof Error ? dialogErr.message : dialogErr),
                stack: dialogErr instanceof Error && dialogErr.stack ? sanitizeUserPaths(dialogErr.stack) : undefined,
            });
            app.quit();
        }
    });

    mainWindow = win;
    pathsConfig = paths;
    electronApp = app;
    senderGuardOptions = {
        paths,
        platform,
        isPackaged: Boolean(app?.isPackaged),
        devServerUrl: !app?.isPackaged ? devServerUrl : undefined,
    };
    isHiddenToTray = shouldStartHiddenToTray;

    // Listen to visibility and close events to update tray
    win.on('show', () => {
        isHiddenToTray = false;
        updateTrayState();
    });

    win.on('restore', () => {
        isHiddenToTray = false;
        updateTrayState();
    });

    // Override close event to minimize to tray
    win.on('close', (event) => {
        if (!isQuitting && minimizeToTray) {
            event.preventDefault();
            isHiddenToTray = true;
            win.hide();
            updateTrayState();
        }
    });

    app.on('before-quit', () => {
        isQuitting = true;
        destroyTrayIcon();
    });

    if (shouldStartMinimizedOnTaskbar) {
        win.minimize();
    }

    // Initialize/Update tray state at startup
    updateTrayState();

    if (process.env.VITE_DEV_SERVER_URL) {
        win.loadURL(process.env.VITE_DEV_SERVER_URL);
    } else {
        win.loadFile(paths.indexHtmlPath);
    }

    return win;
}
