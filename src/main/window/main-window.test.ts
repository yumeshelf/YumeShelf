import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pathToFileURL } from 'node:url';
import * as path from 'node:path';

const mocks = vi.hoisted(() => {
  const webContentsListeners = new Map<string, (...args: any[]) => any>();
  const winListeners = new Map<string, (...args: any[]) => any>();
  let windowOpenHandler: ((details: { url: string }) => any) | null = null;
  let headersReceivedCb: ((details: any, cb: (res: any) => void) => void) | null = null;

  const mockWin: any = {
    isDestroyed: vi.fn(() => false),
    isMinimized: vi.fn(() => false),
    isVisible: vi.fn(() => true),
    isFocused: vi.fn(() => false),
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    hide: vi.fn(),
    close: vi.fn(),
    minimize: vi.fn(),
    destroy: vi.fn(),
    removeMenu: vi.fn(),
    setMenuBarVisibility: vi.fn(),
    setTitle: vi.fn(),
    loadURL: vi.fn(async () => {}),
    loadFile: vi.fn(async () => {}),
    on: vi.fn((event: string, cb: (...args: any[]) => void) => {
      winListeners.set(event, cb);
    }),
    once: vi.fn(),
    webContents: {
      on: vi.fn((event: string, cb: (...args: any[]) => void) => {
        webContentsListeners.set(event, cb);
      }),
      setWindowOpenHandler: vi.fn((handler: (details: { url: string }) => any) => {
        windowOpenHandler = handler;
      }),
    },
  };

  const BrowserWindowMock: any = vi.fn(function () {
    return mockWin;
  });

  const trayDestroyMock = vi.fn();
  const trayListeners = new Map<string, (...args: any[]) => any>();
  const TrayMock: any = vi.fn(function () {
    return {
      setToolTip: vi.fn(),
      setContextMenu: vi.fn(),
      on: vi.fn((event: string, cb: (...args: any[]) => any) => {
        trayListeners.set(event, cb);
      }),
      destroy: trayDestroyMock,
    };
  });

  const ipcMainListeners = new Map<string, (...args: any[]) => any>();
  const ipcMainOn = vi.fn((channel: string, cb: (...args: any[]) => void) => {
    ipcMainListeners.set(channel, cb);
  });
  return {
    webContentsListeners,
    winListeners,
    trayListeners,
    trayDestroyMock,
    ipcMainListeners,
    getWindowOpenHandler: () => windowOpenHandler,
    setWindowOpenHandler: (h: any) => {
      windowOpenHandler = h;
    },
    getHeadersReceivedCb: () => headersReceivedCb,
    setHeadersReceivedCb: (cb: any) => {
      headersReceivedCb = cb;
    },
    mockWin,
    BrowserWindowMock,
    TrayMock,
    dialogShowMessageBoxSync: vi.fn(() => 1),
    shellOpenExternal: vi.fn(async () => {}),
    ipcMainOn,
    existsSyncOverride: null as null | ((p: string) => boolean),
    readFileSyncOverride: null as null | ((p: string) => string),
    writeFileSyncShouldThrow: false,
  };
});

vi.mock('electron', () => ({
  BrowserWindow: mocks.BrowserWindowMock,
  Tray: mocks.TrayMock,
  Menu: { buildFromTemplate: vi.fn(() => ({})) },
  ipcMain: { on: mocks.ipcMainOn },
  session: {
    defaultSession: {
      webRequest: {
        onHeadersReceived: vi.fn((cb: any) => {
          mocks.setHeadersReceivedCb(cb);
        }),
      },
    },
  },
  shell: { openExternal: mocks.shellOpenExternal },
  dialog: { showMessageBoxSync: mocks.dialogShowMessageBoxSync },
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    existsSync: vi.fn((p: any) => {
      if (mocks.existsSyncOverride) return mocks.existsSyncOverride(String(p));
      return actual.existsSync(p);
    }),
    readFileSync: vi.fn((p: any, enc?: any) => {
      if (mocks.readFileSyncOverride) return mocks.readFileSyncOverride(String(p));
      return actual.readFileSync(p, enc);
    }),
    mkdirSync: vi.fn(),
    writeFileSync: vi.fn(() => {
      if (mocks.writeFileSyncShouldThrow) {
        throw new Error('EACCES: C:\\Users\\alice\\AppData\\probe.tmp');
      }
    }),
    renameSync: vi.fn(),
    unlinkSync: vi.fn(),
  };
});

import {
  _resetMainWindowStateForTesting,
  createMainWindow,
  focusMainWindow,
  isMainWindowFocused,
  logStartupDiagnostics,
  revealAndFocusWindow,
} from './main-window';

describe('main-window hardening and crash recovery', () => {
  function createMockApp() {
    const appListeners = new Map<string, (...args: any[]) => void>();
    return {
      isPackaged: true,
      getAppPath: vi.fn(() => 'C:\\Users\\alice\\App\\app.asar'),
      getPath: vi.fn((name: string) => `C:\\Users\\alice\\AppData\\${name}`),
      relaunch: vi.fn(),
      exit: vi.fn(),
      quit: vi.fn(),
      on: vi.fn((event: string, cb: (...args: any[]) => void) => {
        appListeners.set(event, cb);
      }),
      emit(event: string) {
        appListeners.get(event)?.();
      },
    };
  }

  const basePaths = {
    mainWindowIconPath: path.join('D:', 'Projects', 'YumeShelf', 'assets', 'icon.png'),
    trayIconPath: path.join('D:', 'Projects', 'YumeShelf', 'assets', 'yumeshelf_tray.ico'),
    preloadPath: path.join('D:', 'Projects', 'YumeShelf', 'dist', 'preload.js'),
    indexHtmlPath: path.join('D:', 'Projects', 'YumeShelf', 'dist', 'renderer', 'index.html'),
  };

  beforeEach(() => {
    _resetMainWindowStateForTesting();
    mocks.webContentsListeners.clear();
    mocks.winListeners.clear();
    mocks.trayListeners.clear();
    mocks.trayDestroyMock.mockClear();
    mocks.setWindowOpenHandler(null);
    mocks.setHeadersReceivedCb(null);
    mocks.BrowserWindowMock.mockClear();
    mocks.TrayMock.mockClear();
    mocks.mockWin.isDestroyed.mockReturnValue(false);
    mocks.mockWin.isMinimized.mockReturnValue(false);
    mocks.mockWin.isVisible.mockReturnValue(true);
    mocks.mockWin.isFocused.mockReturnValue(false);
    mocks.mockWin.restore.mockClear();
    mocks.mockWin.show.mockClear();
    mocks.mockWin.focus.mockClear();
    mocks.mockWin.hide.mockClear();
    mocks.mockWin.minimize.mockClear();
    mocks.mockWin.destroy.mockClear();
    mocks.dialogShowMessageBoxSync.mockReset().mockReturnValue(1);
    mocks.shellOpenExternal.mockClear();
    mocks.existsSyncOverride = null;
    mocks.readFileSyncOverride = null;
    mocks.writeFileSyncShouldThrow = false;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('sanitizes startup path diagnostics and probe errors via sanitizeUserPaths', () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    mocks.existsSyncOverride = () => true;
    mocks.writeFileSyncShouldThrow = true;

    const mockApp = createMockApp();
    logStartupDiagnostics(mockApp);

    const output = JSON.stringify(logSpy.mock.calls);
    expect(output).not.toContain('alice');
    expect(output).toContain('<USER_DIR>');
  });

  it('configures sandbox: true, scrubs telemetry from CSP, and sanitizes console-message logs', () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const mockApp = createMockApp();

    createMainWindow({
      app: mockApp as any,
      paths: basePaths as any,
      launchedAfterUpdate: false,
    });

    expect(mocks.BrowserWindowMock).toHaveBeenCalledWith(
      expect.objectContaining({
        webPreferences: expect.objectContaining({
          preload: basePaths.preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        }),
      })
    );

    const headersCb = mocks.getHeadersReceivedCb()!;
    expect(headersCb).toBeTypeOf('function');
    const cspCallback = vi.fn();
    headersCb({ responseHeaders: {} }, cspCallback);
    const cspHeader = cspCallback.mock.calls[0][0].responseHeaders['Content-Security-Policy'][0];
    expect(cspHeader).not.toContain('yumeshelf-telemetry.sayusumat.workers.dev');
    expect(cspHeader).not.toContain('https://translate.googleapis.com');
    expect(cspHeader).toContain("script-src 'self';");
    expect(cspHeader).toContain("img-src 'self' data: game-icon:;");
    expect(cspHeader).toContain("connect-src 'self'");

    const consoleHandler = mocks.webContentsListeners.get('console-message')!;
    consoleHandler({
      sender: { isDestroyed: () => false },
      level: 'info',
      message: 'Error in C:\\Users\\alice\\save.dat',
    });
    expect(logSpy).toHaveBeenCalledWith('[RENDERER-LOG] Error in <USER_DIR>\\save.dat');
  });

  it('allows inline React Refresh preamble script in CSP only when unpackaged dev server is active', () => {
    const prevDevUrl = process.env.VITE_DEV_SERVER_URL;
    process.env.VITE_DEV_SERVER_URL = 'http://localhost:5173';
    try {
      const devApp = { ...createMockApp(), isPackaged: false };
      createMainWindow({
        app: devApp as any,
        paths: basePaths as any,
        launchedAfterUpdate: false,
      });
      const devCb = mocks.getHeadersReceivedCb()!;
      const devCspCallback = vi.fn();
      devCb({ responseHeaders: {} }, devCspCallback);
      const devCspHeader = devCspCallback.mock.calls[0][0].responseHeaders['Content-Security-Policy'][0];
      expect(devCspHeader).toContain("script-src 'self' 'unsafe-inline';");

      const prodApp = { ...createMockApp(), isPackaged: true };
      createMainWindow({
        app: prodApp as any,
        paths: basePaths as any,
        launchedAfterUpdate: false,
      });
      const prodCb = mocks.getHeadersReceivedCb()!;
      const prodCspCallback = vi.fn();
      prodCb({ responseHeaders: {} }, prodCspCallback);
      const prodCspHeader = prodCspCallback.mock.calls[0][0].responseHeaders['Content-Security-Policy'][0];
      expect(prodCspHeader).toContain("script-src 'self';");
    } finally {
      if (prevDevUrl === undefined) {
        delete process.env.VITE_DEV_SERVER_URL;
      } else {
        process.env.VITE_DEV_SERVER_URL = prevDevUrl;
      }
    }
  });

  it('enforces setWindowOpenHandler and will-navigate containment with platform-aware case comparison', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mockApp = createMockApp();

    createMainWindow({
      app: mockApp as any,
      paths: basePaths as any,
      launchedAfterUpdate: false,
      platform: 'win32',
    });

    const openHandler = mocks.getWindowOpenHandler()!;
    expect(openHandler({ url: 'https://example.com/docs' })).toEqual({ action: 'deny' });
    expect(mocks.shellOpenExternal).toHaveBeenCalledWith('https://example.com/docs');

    const willNavigate = mocks.winListeners.get('will-navigate') || mocks.webContentsListeners.get('will-navigate')!;
    const allowedEvent = { preventDefault: vi.fn() };
    const winIndexUrl = 'file:///' + basePaths.indexHtmlPath.replace(/\\/g, '/').toUpperCase();
    willNavigate(allowedEvent, winIndexUrl);
    expect(allowedEvent.preventDefault).not.toHaveBeenCalled();

    const siblingBypassEvent = { preventDefault: vi.fn() };
    willNavigate(siblingBypassEvent, 'file:///D:/Projects/YumeShelf/dist/renderer-evil/index.html');
    expect(siblingBypassEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalled();
  });

  it('handles render-process-gone for unexpected crash (relaunch/exit/dialog-error), clean-exit, and isQuitting', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const mockApp = createMockApp();

    createMainWindow({
      app: mockApp as any,
      paths: basePaths as any,
      launchedAfterUpdate: false,
    });

    const goneHandler = mocks.webContentsListeners.get('render-process-gone')!;

    // 1. Clean exit
    goneHandler({}, { reason: 'clean-exit', exitCode: 0 });
    expect(mockApp.quit).toHaveBeenCalledTimes(1);
    expect(mocks.dialogShowMessageBoxSync).not.toHaveBeenCalled();

    // 2. Unexpected crash -> Relaunch (choice 0)
    mockApp.quit.mockClear();
    mocks.dialogShowMessageBoxSync.mockReturnValueOnce(0);
    goneHandler({}, { reason: 'crashed', exitCode: 1 });
    expect(mocks.mockWin.destroy).toHaveBeenCalledTimes(1);
    expect(mockApp.relaunch).toHaveBeenCalledTimes(1);
    expect(mockApp.exit).toHaveBeenCalledWith(0);

    // 3. Unexpected crash -> Dialog throws -> fallback quit
    mocks.dialogShowMessageBoxSync.mockImplementationOnce(() => {
      throw new Error('Dialog failure C:\\Users\\alice\\ui');
    });
    goneHandler({}, undefined);
    expect(mockApp.quit).toHaveBeenCalledTimes(1);

    // 4. Normal shutdown (isQuitting = true) suppresses dialog
    mocks.dialogShowMessageBoxSync.mockClear();
    mockApp.quit.mockClear();
    mockApp.emit('before-quit');
    goneHandler({}, { reason: 'killed', exitCode: -1 });
    expect(mocks.dialogShowMessageBoxSync).not.toHaveBeenCalled();
    expect(mockApp.quit).not.toHaveBeenCalled();
  });

  it('starts minimized on taskbar without focus steal or tray on post-update relaunch even when minimizeToTray and startMinimized are true', () => {
    vi.useFakeTimers();
    const dbPath = path.join('D:', 'Projects', 'YumeShelf', 'library_db.json');
    mocks.existsSyncOverride = (p) => p === dbPath;
    mocks.readFileSyncOverride = () => JSON.stringify({ config: { minimizeToTray: true } });

    createMainWindow({
      app: createMockApp() as any,
      paths: { ...basePaths, dbFile: dbPath } as any,
      launchedAfterUpdate: true,
      startMinimized: true,
    });

    expect(mocks.BrowserWindowMock).toHaveBeenCalledWith(
      expect.objectContaining({ show: false })
    );
    expect(mocks.mockWin.minimize).toHaveBeenCalledTimes(1);
    expect(mocks.mockWin.show).not.toHaveBeenCalled();
    expect(mocks.mockWin.focus).not.toHaveBeenCalled();
    expect(mocks.TrayMock).not.toHaveBeenCalled();

    // Advance well past legacy 1200ms timer and emit ready-to-show
    mocks.winListeners.get('ready-to-show')?.();
    vi.advanceTimersByTime(5000);
    expect(mocks.mockWin.show).not.toHaveBeenCalled();
    expect(mocks.mockWin.focus).not.toHaveBeenCalled();
    expect(mocks.TrayMock).not.toHaveBeenCalled();
  });

  it('preserves explicit isHiddenToTray semantics across close-to-tray, non-tray hide, and normal startMinimized', () => {
    const dbPath = path.join('D:', 'Projects', 'YumeShelf', 'library_db.json');
    mocks.existsSyncOverride = (p) => p === dbPath;
    mocks.readFileSyncOverride = () => JSON.stringify({ config: { minimizeToTray: true } });

    // Normal startMinimized + minimizeToTray starts hidden in tray without calling minimize()
    createMainWindow({
      app: createMockApp() as any,
      paths: { ...basePaths, dbFile: dbPath } as any,
      launchedAfterUpdate: false,
      startMinimized: true,
    });
    expect(mocks.BrowserWindowMock).toHaveBeenCalledWith(
      expect.objectContaining({ show: false })
    );
    expect(mocks.mockWin.minimize).not.toHaveBeenCalled();
    expect(mocks.TrayMock).toHaveBeenCalledTimes(1);
    expect(mocks.TrayMock).toHaveBeenCalledWith(basePaths.trayIconPath);

    // Double-click tray restores window and destroys tray
    mocks.mockWin.isMinimized.mockReturnValue(true);
    mocks.trayListeners.get('double-click')?.();
    expect(mocks.mockWin.restore).toHaveBeenCalledTimes(1);
    expect(mocks.mockWin.show).toHaveBeenCalledTimes(1);
    expect(mocks.mockWin.focus).toHaveBeenCalledTimes(1);
    expect(mocks.trayDestroyMock).toHaveBeenCalledTimes(1);

    // Non-tray hide does not instantiate Tray
    mocks.TrayMock.mockClear();
    mocks.mockWin.isVisible.mockReturnValue(false);
    mocks.winListeners.get('hide')?.();
    expect(mocks.TrayMock).not.toHaveBeenCalled();

    // Closing the window while !isQuitting && minimizeToTray sets isHiddenToTray and spawns Tray
    const closeEvent = { preventDefault: vi.fn() };
    mocks.winListeners.get('close')?.(closeEvent);
    expect(closeEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(mocks.mockWin.hide).toHaveBeenCalledTimes(1);
    expect(mocks.TrayMock).toHaveBeenCalledTimes(1);

    // Emitting restore clears isHiddenToTray and destroys Tray
    mocks.trayDestroyMock.mockClear();
    mocks.winListeners.get('restore')?.();
    expect(mocks.trayDestroyMock).toHaveBeenCalledTimes(1);
  });

  it('reveals and focuses windows via revealAndFocusWindow, focusMainWindow, and reports focus via isMainWindowFocused', () => {
    expect(revealAndFocusWindow(null)).toBe(false);
    expect(revealAndFocusWindow(undefined)).toBe(false);
    expect(focusMainWindow()).toBe(false);
    expect(isMainWindowFocused()).toBe(false);

    const destroyedWin = {
      isDestroyed: () => true,
      isMinimized: vi.fn(),
      restore: vi.fn(),
      show: vi.fn(),
      focus: vi.fn(),
    } as any;
    expect(revealAndFocusWindow(destroyedWin)).toBe(false);
    expect(destroyedWin.show).not.toHaveBeenCalled();

    createMainWindow({
      app: createMockApp() as any,
      paths: basePaths as any,
      launchedAfterUpdate: false,
      startMinimized: false,
    });

    mocks.mockWin.isFocused.mockReturnValue(true);
    expect(isMainWindowFocused()).toBe(true);
    mocks.mockWin.isFocused.mockReturnValue(false);
    expect(isMainWindowFocused()).toBe(false);

    mocks.mockWin.isMinimized.mockReturnValue(true);
    expect(focusMainWindow()).toBe(true);
    expect(mocks.mockWin.restore).toHaveBeenCalledTimes(1);
    expect(mocks.mockWin.show).toHaveBeenCalledTimes(1);
    expect(mocks.mockWin.focus).toHaveBeenCalledTimes(1);
  });

  it('guards set-minimize-to-tray fail-closed before createMainWindow and on untrusted frames', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const handler = mocks.ipcMainListeners.get('set-minimize-to-tray');
    expect(handler).toBeTypeOf('function');

    // Before createMainWindow (senderGuardOptions === null): must fail closed
    const guardPaths = {
      ...basePaths,
      indexHtmlPath: path.resolve('/Projects/YumeShelf/dist/renderer/index.html'),
    };
    const allowedUrl = pathToFileURL(guardPaths.indexHtmlPath).href;
    handler!({ senderFrame: { url: allowedUrl } }, true);
    expect(warnSpy).toHaveBeenCalled();

    createMainWindow({
      app: createMockApp() as any,
      paths: guardPaths as any,
      launchedAfterUpdate: false,
      startMinimized: false,
    });

    const closeEvent = { preventDefault: vi.fn() };
    mocks.winListeners.get('close')!(closeEvent);
    expect(closeEvent.preventDefault).not.toHaveBeenCalled();

    // Missing senderFrame or foreign origin: must fail closed and leave minimizeToTray false
    warnSpy.mockClear();
    handler!(undefined, true);
    handler!({ senderFrame: { url: 'https://evil.example/index.html' } }, true);
    expect(warnSpy).toHaveBeenCalledTimes(2);
    const closeAfterRejected = { preventDefault: vi.fn() };
    mocks.winListeners.get('close')!(closeAfterRejected);
    expect(closeAfterRejected.preventDefault).not.toHaveBeenCalled();

    // Allowed senderFrame: must enable minimizeToTray
    handler!({ senderFrame: { url: allowedUrl } }, true);
    const closeAfterAllowed = { preventDefault: vi.fn() };
    mocks.winListeners.get('close')!(closeAfterAllowed);
    expect(closeAfterAllowed.preventDefault).toHaveBeenCalledTimes(1);
  });
});
