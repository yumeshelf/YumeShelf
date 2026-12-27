import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as path from 'node:path';
import type { App, BrowserWindow, Session } from 'electron';
import type { AppPathsInstance } from '../core/app-paths';

const fsMocks = vi.hoisted(() => ({
  access: vi.fn<(p: string) => Promise<void>>(async () => undefined),
  mkdir: vi.fn<(p: string, opts?: unknown) => Promise<void>>(async () => undefined),
  writeFile: vi.fn<(p: string, data: string) => Promise<void>>(async () => undefined),
  rename: vi.fn<(src: string, dst: string) => Promise<void>>(async () => undefined),
  unlink: vi.fn<(p: string) => Promise<void>>(async () => undefined),
}));

vi.mock('electron', () => ({
  BrowserWindow: vi.fn(),
  Tray: vi.fn(),
  Menu: { buildFromTemplate: vi.fn(() => ({})) },
  session: { defaultSession: { webRequest: { onHeadersReceived: vi.fn() } } },
  shell: { openExternal: vi.fn(async () => {}) },
  dialog: { showMessageBoxSync: vi.fn(() => 1) },
}));

vi.mock('node:fs/promises', () => ({
  access: fsMocks.access,
  mkdir: fsMocks.mkdir,
  writeFile: fsMocks.writeFile,
  rename: fsMocks.rename,
  unlink: fsMocks.unlink,
}));

import {
  createMainWindowController,
  logStartupDiagnostics,
  revealAndFocusWindow,
  type MainWindowControllerDeps,
} from './main-window';

interface MockWindowHarness {
  win: {
    isDestroyed: ReturnType<typeof vi.fn>;
    isMinimized: ReturnType<typeof vi.fn>;
    isVisible: ReturnType<typeof vi.fn>;
    isFocused: ReturnType<typeof vi.fn>;
    restore: ReturnType<typeof vi.fn>;
    show: ReturnType<typeof vi.fn>;
    focus: ReturnType<typeof vi.fn>;
    hide: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    minimize: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    removeMenu: ReturnType<typeof vi.fn>;
    setMenuBarVisibility: ReturnType<typeof vi.fn>;
    setTitle: ReturnType<typeof vi.fn>;
    loadURL: ReturnType<typeof vi.fn>;
    loadFile: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
    once: ReturnType<typeof vi.fn>;
    webContents: {
      on: ReturnType<typeof vi.fn>;
      setWindowOpenHandler: ReturnType<typeof vi.fn>;
    };
  };
  winListeners: Map<string, Array<(...args: unknown[]) => void>>;
  webContentsListeners: Map<string, Array<(...args: unknown[]) => void>>;
  getWindowOpenHandler: () => ((details: { url: string }) => unknown) | null;
  emitWin: (event: string, ...args: unknown[]) => void;
  emitWebContents: (event: string, ...args: unknown[]) => void;
}

function createMockWindowHarness(): MockWindowHarness {
  const winListeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const onceListeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const webContentsListeners = new Map<string, Array<(...args: unknown[]) => void>>();
  let windowOpenHandler: ((details: { url: string }) => unknown) | null = null;

  const pushListener = (
    map: Map<string, Array<(...args: unknown[]) => void>>,
    event: string,
    cb: (...args: unknown[]) => void
  ) => {
    const list = map.get(event) ?? [];
    list.push(cb);
    map.set(event, list);
  };

  const win = {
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
    on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      pushListener(winListeners, event, cb);
    }),
    once: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      pushListener(onceListeners, event, cb);
    }),
    webContents: {
      on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
        pushListener(webContentsListeners, event, cb);
      }),
      setWindowOpenHandler: vi.fn((handler: (details: { url: string }) => unknown) => {
        windowOpenHandler = handler;
      }),
    },
  };

  return {
    win,
    winListeners,
    webContentsListeners,
    getWindowOpenHandler: () => windowOpenHandler,
    emitWin(event: string, ...args: unknown[]) {
      for (const cb of [...(winListeners.get(event) ?? [])]) {
        cb(...args);
      }
      const oneShots = onceListeners.get(event);
      if (oneShots) {
        onceListeners.delete(event);
        for (const cb of oneShots) {
          cb(...args);
        }
      }
    },
    emitWebContents(event: string, ...args: unknown[]) {
      for (const cb of [...(webContentsListeners.get(event) ?? [])]) {
        cb(...args);
      }
    },
  };
}

function createMockSession() {
  let headersReceivedCb:
    | ((details: { responseHeaders: Record<string, string[]> }, cb: (res: { responseHeaders: Record<string, string[]> }) => void) => void)
    | null = null;
  const onHeadersReceived = vi.fn(
    (
      cb: (
        details: { responseHeaders: Record<string, string[]> },
        resCb: (res: { responseHeaders: Record<string, string[]> }) => void
      ) => void
    ) => {
      headersReceivedCb = cb;
    }
  );
  return {
    session: {
      webRequest: { onHeadersReceived },
    } as unknown as Session,
    onHeadersReceived,
    getHeadersReceivedCb: () => headersReceivedCb,
  };
}

function createControllerHarness(options: { sharedSession?: Session } = {}) {
  const createdWindows: MockWindowHarness[] = [];
  const trayListeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const trayDestroyMock = vi.fn();

  const BrowserWindowMock = vi.fn(function () {
    const harness = createMockWindowHarness();
    createdWindows.push(harness);
    return harness.win;
  });

  const TrayMock = vi.fn(function () {
    return {
      setToolTip: vi.fn(),
      setContextMenu: vi.fn(),
      on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
        const list = trayListeners.get(event) ?? [];
        list.push(cb);
        trayListeners.set(event, list);
      }),
      destroy: trayDestroyMock,
    };
  });

  const MenuMock = { buildFromTemplate: vi.fn(() => ({})) };
  const sessionHarness = options.sharedSession
    ? { session: options.sharedSession, onHeadersReceived: null, getHeadersReceivedCb: () => null }
    : createMockSession();
  const shellMock = { openExternal: vi.fn(async () => {}) };
  const dialogMock = { showMessageBoxSync: vi.fn(() => 1) };

  const deps = {
    BrowserWindow: BrowserWindowMock,
    Tray: TrayMock,
    Menu: MenuMock,
    session: { defaultSession: sessionHarness.session },
    shell: shellMock,
    dialog: dialogMock,
  } as unknown as MainWindowControllerDeps;

  const controller = createMainWindowController(deps);

  return {
    controller,
    BrowserWindowMock,
    TrayMock,
    MenuMock,
    sessionHarness,
    shellMock,
    dialogMock,
    createdWindows,
    trayDestroyMock,
    emitTray(event: string, ...args: unknown[]) {
      for (const cb of [...(trayListeners.get(event) ?? [])]) {
        cb(...args);
      }
    },
  };
}

function createMockApp(overrides: {
  isPackaged?: boolean;
  getPath?: (name: string) => string;
} = {}) {
  const appListeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const app = {
    isPackaged: overrides.isPackaged ?? true,
    getAppPath: vi.fn(() => 'C:\\Users\\alice\\App\\app.asar'),
    getPath: vi.fn(overrides.getPath ?? ((name: string) => `C:\\Users\\alice\\AppData\\${name}`)),
    relaunch: vi.fn(),
    exit: vi.fn(),
    quit: vi.fn(),
    on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      const list = appListeners.get(event) ?? [];
      list.push(cb);
      appListeners.set(event, list);
    }),
    emit(event: string, ...args: unknown[]) {
      for (const cb of [...(appListeners.get(event) ?? [])]) {
        cb(...args);
      }
    },
  };
  return app;
}

const basePaths = {
  mainWindowIconPath: path.join('D:', 'Projects', 'YumeShelf', 'assets', 'icon.png'),
  trayIconPath: path.join('D:', 'Projects', 'YumeShelf', 'assets', 'yumeshelf_tray.ico'),
  preloadPath: path.join('D:', 'Projects', 'YumeShelf', 'dist', 'preload.js'),
  indexHtmlPath: path.join('D:', 'Projects', 'YumeShelf', 'dist', 'renderer', 'index.html'),
} as unknown as AppPathsInstance;

describe('main-window controller, diagnostics, and lifecycle', () => {
  beforeEach(() => {
    fsMocks.access.mockReset().mockResolvedValue(undefined);
    fsMocks.mkdir.mockReset().mockResolvedValue(undefined);
    fsMocks.writeFile.mockReset().mockResolvedValue(undefined);
    fsMocks.rename.mockReset().mockResolvedValue(undefined);
    fsMocks.unlink.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('sanitizes startup path diagnostics and async probe results for ok, EACCES, and exists=true/false', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    fsMocks.access
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('ENOENT'))
      .mockResolvedValueOnce(undefined);
    fsMocks.writeFile
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('EACCES: C:\\Users\\alice\\AppData\\probe.tmp api_key=leak99'))
      .mockResolvedValueOnce(undefined);

    await logStartupDiagnostics(createMockApp());

    const probeLines = logSpy.mock.calls
      .map((args) => String(args[0]))
      .filter((line) => line.includes('[MAIN][STARTUP] dir probe'));
    expect(probeLines).toHaveLength(3);

    const userDataLine = probeLines.find((line) => line.includes('dir probe userData'))!;
    const sessionDataLine = probeLines.find((line) => line.includes('dir probe sessionData'))!;
    const cacheLine = probeLines.find((line) => line.includes('dir probe cache'))!;

    expect(userDataLine).toContain('exists=true');
    expect(userDataLine).toContain('"ok":true');

    expect(sessionDataLine).toContain('exists=false');
    expect(sessionDataLine).toContain('"ok":false');
    expect(sessionDataLine).toContain('EACCES');
    expect(sessionDataLine).toContain('<USER_DIR>');
    expect(sessionDataLine).toContain('[REDACTED]');
    expect(sessionDataLine).not.toContain('alice');
    expect(sessionDataLine).not.toContain('leak99');

    expect(cacheLine).toContain('exists=true');
    expect(cacheLine).toContain('"ok":true');
    expect(fsMocks.unlink).toHaveBeenCalled();
  });

  it('generates pairwise-unique probe filenames for aliased directories in the same tick and pairs rename(src,dst) to unlink(dst)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(Date, 'now').mockReturnValue(1700000000000);

    const sharedDir = path.join('tmp', 'aliased-user-data');
    const mockApp = createMockApp({
      getPath: (name: string) =>
        name === 'userData' || name === 'sessionData' ? sharedDir : path.join('tmp', name),
    });

    await logStartupDiagnostics(mockApp);

    const srcPaths = fsMocks.writeFile.mock.calls.map(([src]) => src);
    const renamePairs = fsMocks.rename.mock.calls.map(([src, dst]) => ({ src, dst }));
    const dstPaths = renamePairs.map((pair) => pair.dst);
    const unlinkedPaths = fsMocks.unlink.mock.calls.map(([p]) => p);

    expect(srcPaths).toHaveLength(3);
    expect(new Set(srcPaths).size).toBe(3);
    expect(dstPaths).toHaveLength(3);
    expect(new Set(dstPaths).size).toBe(3);
    for (const pair of renamePairs) {
      expect(srcPaths).toContain(pair.src);
      expect(unlinkedPaths).toContain(pair.dst);
    }
  });

  it('configures sandbox: true, scrubs telemetry from CSP, and sanitizes/redacts console-message logs', () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const h = createControllerHarness();
    const mockApp = createMockApp();

    h.controller.createMainWindow({
      app: mockApp as unknown as App,
      paths: basePaths,
      launchedAfterUpdate: false,
    });

    expect(h.BrowserWindowMock).toHaveBeenCalledWith(
      expect.objectContaining({
        webPreferences: expect.objectContaining({
          preload: basePaths.preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        }),
      })
    );

    const headersCb = h.sessionHarness.getHeadersReceivedCb()!;
    expect(headersCb).toBeTypeOf('function');
    const cspCallback = vi.fn();
    headersCb({ responseHeaders: {} }, cspCallback);
    const cspHeader = cspCallback.mock.calls[0][0].responseHeaders['Content-Security-Policy'][0] as string;
    expect(cspHeader).not.toContain('yumeshelf-telemetry.sayusumat.workers.dev');
    expect(cspHeader).not.toContain('https://translate.googleapis.com');
    expect(cspHeader).toContain("script-src 'self';");
    expect(cspHeader).toContain("img-src 'self' data: game-icon:;");
    expect(cspHeader).toContain("connect-src 'self'");

    h.createdWindows[0].emitWebContents('console-message', {
      sender: { isDestroyed: () => false },
      level: 'info',
      message: 'Error in C:\\Users\\alice\\save.dat api_key=consoleSecret',
    });
    expect(logSpy).toHaveBeenCalledWith(
      '[RENDERER-LOG] Error in <USER_DIR>\\save.dat api_key=[REDACTED]'
    );
  });

  it('allows inline React Refresh preamble script in CSP only for unpackaged dev server using isolated sessions', () => {
    vi.stubEnv('VITE_DEV_SERVER_URL', 'http://localhost:5173');

    const devHarness = createControllerHarness();
    devHarness.controller.createMainWindow({
      app: createMockApp({ isPackaged: false }) as unknown as App,
      paths: basePaths,
      launchedAfterUpdate: false,
    });
    const devCspCallback = vi.fn();
    devHarness.sessionHarness.getHeadersReceivedCb()!({ responseHeaders: {} }, devCspCallback);
    const devCspHeader = devCspCallback.mock.calls[0][0].responseHeaders['Content-Security-Policy'][0] as string;
    expect(devCspHeader).toContain("script-src 'self' 'unsafe-inline';");

    const prodHarness = createControllerHarness();
    prodHarness.controller.createMainWindow({
      app: createMockApp({ isPackaged: true }) as unknown as App,
      paths: basePaths,
      launchedAfterUpdate: false,
    });
    const prodCspCallback = vi.fn();
    prodHarness.sessionHarness.getHeadersReceivedCb()!({ responseHeaders: {} }, prodCspCallback);
    const prodCspHeader = prodCspCallback.mock.calls[0][0].responseHeaders['Content-Security-Policy'][0] as string;
    expect(prodCspHeader).toContain("script-src 'self';");
    expect(prodCspHeader).not.toContain("script-src 'self' 'unsafe-inline'");
  });

  it('attaches onHeadersReceived at most once per Session instance across multiple controllers', () => {
    const shared = createMockSession();
    const first = createControllerHarness({ sharedSession: shared.session });
    const second = createControllerHarness({ sharedSession: shared.session });
    const mockApp = createMockApp();

    first.controller.createMainWindow({
      app: mockApp as unknown as App,
      paths: basePaths,
      launchedAfterUpdate: false,
    });
    first.controller.createMainWindow({
      app: mockApp as unknown as App,
      paths: basePaths,
      launchedAfterUpdate: false,
    });
    second.controller.createMainWindow({
      app: mockApp as unknown as App,
      paths: basePaths,
      launchedAfterUpdate: false,
    });

    expect(shared.onHeadersReceived).toHaveBeenCalledTimes(1);
  });

  it('enforces setWindowOpenHandler and will-navigate containment with platform-aware case comparison', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = createControllerHarness();

    h.controller.createMainWindow({
      app: createMockApp() as unknown as App,
      paths: basePaths,
      launchedAfterUpdate: false,
      platform: 'win32',
    });

    const openHandler = h.createdWindows[0].getWindowOpenHandler()!;
    expect(openHandler({ url: 'https://example.com/docs' })).toEqual({ action: 'deny' });
    expect(h.shellMock.openExternal).toHaveBeenCalledWith('https://example.com/docs');

    const allowedEvent = { preventDefault: vi.fn() };
    const winIndexUrl = 'file:///' + basePaths.indexHtmlPath.replace(/\\/g, '/').toUpperCase();
    h.createdWindows[0].emitWebContents('will-navigate', allowedEvent, winIndexUrl);
    expect(allowedEvent.preventDefault).not.toHaveBeenCalled();

    const siblingBypassEvent = { preventDefault: vi.fn() };
    h.createdWindows[0].emitWebContents(
      'will-navigate',
      siblingBypassEvent,
      'file:///D:/Projects/YumeShelf/dist/renderer-evil/index.html'
    );
    expect(siblingBypassEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalled();
  });

  it('handles render-process-gone for unexpected crash, clean-exit, and isQuitting', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = createControllerHarness();
    const mockApp = createMockApp();

    h.controller.createMainWindow({
      app: mockApp as unknown as App,
      paths: basePaths,
      launchedAfterUpdate: false,
    });

    const winHarness = h.createdWindows[0];

    // 1. Clean exit
    winHarness.emitWebContents('render-process-gone', {}, { reason: 'clean-exit', exitCode: 0 });
    expect(mockApp.quit).toHaveBeenCalledTimes(1);
    expect(h.dialogMock.showMessageBoxSync).not.toHaveBeenCalled();

    // 2. Unexpected crash -> Relaunch (choice 0)
    mockApp.quit.mockClear();
    h.dialogMock.showMessageBoxSync.mockReturnValueOnce(0);
    winHarness.emitWebContents('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
    expect(winHarness.win.destroy).toHaveBeenCalledTimes(1);
    expect(mockApp.relaunch).toHaveBeenCalledTimes(1);
    expect(mockApp.exit).toHaveBeenCalledWith(0);

    // 3. Unexpected crash -> Dialog throws -> fallback quit
    h.dialogMock.showMessageBoxSync.mockImplementationOnce(() => {
      throw new Error('Dialog failure C:\\Users\\alice\\ui');
    });
    winHarness.emitWebContents('render-process-gone', {}, undefined);
    expect(mockApp.quit).toHaveBeenCalledTimes(1);

    // 4. Normal shutdown (isQuitting = true) suppresses dialog
    h.dialogMock.showMessageBoxSync.mockClear();
    mockApp.quit.mockClear();
    mockApp.emit('before-quit');
    winHarness.emitWebContents('render-process-gone', {}, { reason: 'killed', exitCode: -1 });
    expect(h.dialogMock.showMessageBoxSync).not.toHaveBeenCalled();
    expect(mockApp.quit).not.toHaveBeenCalled();
  });

  it('starts minimized on taskbar without focus steal or tray on post-update relaunch even when minimizeToTray and startMinimized are true', () => {
    vi.useFakeTimers();
    const h = createControllerHarness();

    h.controller.createMainWindow({
      app: createMockApp() as unknown as App,
      paths: basePaths,
      launchedAfterUpdate: true,
      startMinimized: true,
      initialMinimizeToTray: true,
    });

    const winHarness = h.createdWindows[0];
    expect(h.BrowserWindowMock).toHaveBeenCalledWith(expect.objectContaining({ show: false }));
    expect(winHarness.win.minimize).toHaveBeenCalledTimes(1);
    expect(winHarness.win.show).not.toHaveBeenCalled();
    expect(winHarness.win.focus).not.toHaveBeenCalled();
    expect(h.TrayMock).not.toHaveBeenCalled();
    expect(h.controller.isHiddenToTray()).toBe(false);

    winHarness.emitWin('ready-to-show');
    vi.advanceTimersByTime(5000);
    expect(winHarness.win.show).not.toHaveBeenCalled();
    expect(winHarness.win.focus).not.toHaveBeenCalled();
    expect(h.TrayMock).not.toHaveBeenCalled();
  });

  it('preserves explicit isHiddenToTray semantics and trayIconPath across close-to-tray, non-tray hide, and normal startMinimized', () => {
    const h = createControllerHarness();

    h.controller.createMainWindow({
      app: createMockApp() as unknown as App,
      paths: basePaths,
      launchedAfterUpdate: false,
      startMinimized: true,
      initialMinimizeToTray: true,
    });

    const winHarness = h.createdWindows[0];
    expect(h.BrowserWindowMock).toHaveBeenCalledWith(expect.objectContaining({ show: false }));
    expect(winHarness.win.minimize).not.toHaveBeenCalled();
    expect(h.controller.isHiddenToTray()).toBe(true);
    expect(h.TrayMock).toHaveBeenCalledTimes(1);
    expect(h.TrayMock).toHaveBeenCalledWith(basePaths.trayIconPath);

    // Double-click tray restores window and destroys tray
    winHarness.win.isMinimized.mockReturnValue(true);
    h.emitTray('double-click');
    expect(h.controller.isHiddenToTray()).toBe(false);
    expect(winHarness.win.restore).toHaveBeenCalledTimes(1);
    expect(winHarness.win.show).toHaveBeenCalledTimes(1);
    expect(winHarness.win.focus).toHaveBeenCalledTimes(1);
    expect(h.trayDestroyMock).toHaveBeenCalledTimes(1);

    // Non-tray hide does not instantiate Tray
    h.TrayMock.mockClear();
    winHarness.win.isVisible.mockReturnValue(false);
    winHarness.emitWin('hide');
    expect(h.TrayMock).not.toHaveBeenCalled();
    expect(h.controller.isHiddenToTray()).toBe(false);

    // Closing the window while !isQuitting && minimizeToTray sets isHiddenToTray and spawns Tray
    const closeEvent = { preventDefault: vi.fn() };
    winHarness.emitWin('close', closeEvent);
    expect(closeEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(winHarness.win.hide).toHaveBeenCalledTimes(1);
    expect(h.controller.isHiddenToTray()).toBe(true);
    expect(h.TrayMock).toHaveBeenCalledTimes(1);

    // Emitting restore clears isHiddenToTray and destroys Tray
    h.trayDestroyMock.mockClear();
    winHarness.emitWin('restore');
    expect(h.controller.isHiddenToTray()).toBe(false);
    expect(h.trayDestroyMock).toHaveBeenCalledTimes(1);
  });

  it('reveals and focuses windows via revealAndFocusWindow, focusMainWindow, and reports focus via isMainWindowFocused', () => {
    const h = createControllerHarness();
    expect(revealAndFocusWindow(null)).toBe(false);
    expect(revealAndFocusWindow(undefined)).toBe(false);
    expect(h.controller.focusMainWindow()).toBe(false);
    expect(h.controller.isMainWindowFocused()).toBe(false);
    expect(h.controller.getMainWindow()).toBeNull();

    const destroyedWin = {
      isDestroyed: () => true,
      isMinimized: vi.fn(),
      restore: vi.fn(),
      show: vi.fn(),
      focus: vi.fn(),
    } as unknown as BrowserWindow;
    expect(revealAndFocusWindow(destroyedWin)).toBe(false);
    expect(destroyedWin.show).not.toHaveBeenCalled();

    const created = h.controller.createMainWindow({
      app: createMockApp() as unknown as App,
      paths: basePaths,
      launchedAfterUpdate: false,
      startMinimized: false,
    });
    const winHarness = h.createdWindows[0];
    expect(h.controller.getMainWindow()).toBe(created);

    winHarness.win.isFocused.mockReturnValue(true);
    expect(h.controller.isMainWindowFocused()).toBe(true);
    winHarness.win.isFocused.mockReturnValue(false);
    expect(h.controller.isMainWindowFocused()).toBe(false);

    winHarness.win.isMinimized.mockReturnValue(true);
    expect(h.controller.focusMainWindow()).toBe(true);
    expect(winHarness.win.restore).toHaveBeenCalledTimes(1);
    expect(winHarness.win.show).toHaveBeenCalledTimes(1);
    expect(winHarness.win.focus).toHaveBeenCalledTimes(1);
  });

  it('binds before-quit once per controller per app, isolates controller state, and tracks quitting after closed -> before-quit', () => {
    const sharedApp = createMockApp();
    const first = createControllerHarness();
    const second = createControllerHarness();

    first.controller.createMainWindow({
      app: sharedApp as unknown as App,
      paths: basePaths,
      launchedAfterUpdate: false,
      startMinimized: false,
    });
    first.controller.createMainWindow({
      app: sharedApp as unknown as App,
      paths: basePaths,
      launchedAfterUpdate: false,
      startMinimized: false,
    });
    expect(
      sharedApp.on.mock.calls.filter(([event]) => event === 'before-quit')
    ).toHaveLength(1);

    // State isolation: mutating first controller does not affect second
    first.controller.setMinimizeToTray(true);
    second.controller.createMainWindow({
      app: sharedApp as unknown as App,
      paths: basePaths,
      launchedAfterUpdate: false,
      startMinimized: false,
    });
    expect(
      sharedApp.on.mock.calls.filter(([event]) => event === 'before-quit')
    ).toHaveLength(2);

    const secondCloseEvent = { preventDefault: vi.fn() };
    second.createdWindows[0].emitWin('close', secondCloseEvent);
    expect(secondCloseEvent.preventDefault).not.toHaveBeenCalled();

    // Hide first window to tray so we can verify sync tray destruction on before-quit
    const firstCloseEvent = { preventDefault: vi.fn() };
    first.createdWindows[1].emitWin('close', firstCloseEvent);
    expect(firstCloseEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(first.TrayMock).toHaveBeenCalledTimes(1);

    // Close second window completely (0 windows open on second): isQuitting stays false
    second.createdWindows[0].emitWin('closed');
    expect(second.controller.getMainWindow()).toBeNull();
    expect(second.controller.isHiddenToTray()).toBe(false);
    expect(second.controller.isQuitting()).toBe(false);

    // Emitting before-quit transitions BOTH controllers synchronously and destroys tray
    sharedApp.emit('before-quit');
    expect(first.controller.isQuitting()).toBe(true);
    expect(second.controller.isQuitting()).toBe(true);
    expect(first.trayDestroyMock).toHaveBeenCalledTimes(1);
  });

  it('persists live setMinimizeToTray(true) across window close and recreation when initialMinimizeToTray is omitted, and respects explicit false override', () => {
    const h = createControllerHarness();
    const mockApp = createMockApp();

    h.controller.createMainWindow({
      app: mockApp as unknown as App,
      paths: basePaths,
      launchedAfterUpdate: false,
      startMinimized: false,
      initialMinimizeToTray: false,
    });
    h.controller.setMinimizeToTray(true);
    h.createdWindows[0].emitWin('closed');

    // Recreate omitting initialMinimizeToTray: live true state must persist
    h.controller.createMainWindow({
      app: mockApp as unknown as App,
      paths: basePaths,
      launchedAfterUpdate: false,
      startMinimized: false,
    });
    const recreatedClose = { preventDefault: vi.fn() };
    h.createdWindows[1].emitWin('close', recreatedClose);
    expect(recreatedClose.preventDefault).toHaveBeenCalledTimes(1);
    expect(h.createdWindows[1].win.hide).toHaveBeenCalledTimes(1);
    expect(h.TrayMock).toHaveBeenCalledTimes(1);

    // Recreate with explicit initialMinimizeToTray: false override
    h.controller.createMainWindow({
      app: mockApp as unknown as App,
      paths: basePaths,
      launchedAfterUpdate: false,
      startMinimized: false,
      initialMinimizeToTray: false,
    });
    const overriddenClose = { preventDefault: vi.fn() };
    h.createdWindows[2].emitWin('close', overriddenClose);
    expect(overriddenClose.preventDefault).not.toHaveBeenCalled();
  });
});
