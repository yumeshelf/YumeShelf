import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

const startupConfigMocks = vi.hoisted(() => ({
  readInitialStartupConfig: vi.fn(async (_dbFilePath?: string) => ({
    minimizeToTray: false,
    autoLaunch: 'off' as 'off' | 'on' | 'minimized',
  })),
}));

vi.mock('../core/startup-config', () => ({
  readInitialStartupConfig: startupConfigMocks.readInitialStartupConfig,
}));

import {
  attachMacActivateHandler,
  createBeforeQuitFlushHandler,
  isPostUpdateRelaunch,
  startMainRuntime,
} from './app-lifecycle';
import type { AddonHostService } from '../addons/addon-host-service';
import type { SaveEditorTranslationOrchestrator } from '@yumeshelf/translator';

describe('startMainRuntime', () => {
  beforeEach(() => {
    startupConfigMocks.readInitialStartupConfig
      .mockReset()
      .mockResolvedValue({ minimizeToTray: false, autoLaunch: 'off' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('forwards saveEditorTranslationOrchestrator, startup config, onSetMinimizeToTray, and uses createIpcRegistrar for get-icon', async () => {
    startupConfigMocks.readInitialStartupConfig.mockResolvedValueOnce({
      minimizeToTray: true,
      autoLaunch: 'minimized',
    });
    const registerMainIpc = vi.fn();
    const createMainWindow = vi.fn();
    const logStartupDiagnostics = vi.fn(async () => undefined);
    const onSetMinimizeToTray = vi.fn();
    const iconHandleListeners = new Map<string, (...args: unknown[]) => unknown>();
    const ipcMain = {
      handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
        iconHandleListeners.set(channel, handler);
      }),
      on: vi.fn(),
    };
    const iconPipeline = {
      registerProtocolHandler: vi.fn(),
      registerIpcHandler: vi.fn(),
    };
    const saveEditorTranslationOrchestrator = {
      translateBatch: vi.fn(),
      getConfigStatus: vi.fn(),
      updateConfig: vi.fn(),
      testProvider: vi.fn(),
      getCacheStats: vi.fn(),
      clearCache: vi.fn(),
      flushCache: vi.fn(),
    } as unknown as SaveEditorTranslationOrchestrator;

    const app = { isPackaged: false };
    const paths = {
      defaultGamesDir: '/games',
      dbFile: '/userData/library_db.json',
      indexHtmlPath: '/app/dist/index.html',
      saveEditorHtmlPath: '/app/dist/save-editor.html',
    };

    await startMainRuntime({
      app: app as any,
      appUpdateServices: {} as any,
      categoryState: {} as any,
      iconPipeline: iconPipeline as any,
      ipcMain: ipcMain as any,
      languagePackServices: {} as any,
      libraryState: {} as any,
      logStartupDiagnostics,
      paths: paths as any,
      playtimeSessionManager: {} as any,
      registerMainIpc,
      saveFolderResolver: {} as any,
      saveEditorService: {} as any,
      saveEditorTranslationOrchestrator,
      shell: {} as any,
      startupServices: {} as any,
      createMainWindow,
      onSetMinimizeToTray,
    });

    expect(iconPipeline.registerProtocolHandler).toHaveBeenCalledTimes(1);
    expect(logStartupDiagnostics).toHaveBeenCalledWith(app);
    expect(startupConfigMocks.readInitialStartupConfig).toHaveBeenCalledTimes(1);
    expect(startupConfigMocks.readInitialStartupConfig).toHaveBeenCalledWith(paths.dbFile);
    expect(registerMainIpc).toHaveBeenCalledWith(
      expect.objectContaining({
        saveEditorTranslationOrchestrator,
        initialAutoLaunch: 'minimized',
        onSetMinimizeToTray,
      })
    );
    expect(registerMainIpc.mock.calls[0][0].onSetMinimizeToTray).toBe(onSetMinimizeToTray);

    expect(iconPipeline.registerIpcHandler).toHaveBeenCalledTimes(1);
    const iconOpts = iconPipeline.registerIpcHandler.mock.calls[0][0] as Record<string, unknown>;
    expect(Object.hasOwn(iconOpts, 'senderGuardOptions')).toBe(false);
    expect(iconOpts.registerInvoke).toBeTypeOf('function');

    const registerInvoke = iconOpts.registerInvoke as (
      channel: string,
      handler: () => Promise<null>
    ) => void;
    registerInvoke('get-icon', async () => null);
    const getIconHandler = iconHandleListeners.get('get-icon')!;
    const rejected = await getIconHandler({
      senderFrame: { url: 'https://untrusted.example/index.html' },
    });
    expect(rejected).toEqual({
      __yumeshelfIpc: 'err',
      error: expect.objectContaining({ code: 'IPC_DISALLOWED_SENDER_FRAME' }),
    });

    expect(createMainWindow).toHaveBeenCalledTimes(1);
    expect(createMainWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        initialMinimizeToTray: true,
      })
    );
  });

  it('awaits async logStartupDiagnostics before readInitialStartupConfig, registerMainIpc, and createMainWindow', async () => {
    const order: string[] = [];
    let resolveDiagnostics!: () => void;
    const diagnosticsGate = new Promise<void>((resolve) => {
      resolveDiagnostics = resolve;
    });

    const logStartupDiagnostics = vi.fn(async () => {
      order.push('logStartupDiagnostics:start');
      await diagnosticsGate;
      order.push('logStartupDiagnostics:done');
    });
    startupConfigMocks.readInitialStartupConfig.mockImplementationOnce(async () => {
      order.push('readInitialStartupConfig');
      return { minimizeToTray: false, autoLaunch: 'off' };
    });
    const registerMainIpc = vi.fn(() => {
      order.push('registerMainIpc');
    });
    const createMainWindow = vi.fn(() => {
      order.push('createMainWindow');
    });

    const runtimePromise = startMainRuntime({
      app: { isPackaged: false } as any,
      appUpdateServices: {} as any,
      categoryState: {} as any,
      iconPipeline: { registerProtocolHandler: vi.fn(), registerIpcHandler: vi.fn() } as any,
      ipcMain: { handle: vi.fn(), on: vi.fn() } as any,
      languagePackServices: {} as any,
      libraryState: {} as any,
      logStartupDiagnostics,
      paths: { defaultGamesDir: '/games', dbFile: '/db.json' } as any,
      playtimeSessionManager: {} as any,
      registerMainIpc,
      saveFolderResolver: {} as any,
      saveEditorService: {} as any,
      shell: {} as any,
      startupServices: {} as any,
      createMainWindow,
    });

    await Promise.resolve();
    expect(startupConfigMocks.readInitialStartupConfig).not.toHaveBeenCalled();
    expect(registerMainIpc).not.toHaveBeenCalled();
    expect(createMainWindow).not.toHaveBeenCalled();

    resolveDiagnostics();
    await runtimePromise;

    expect(order).toEqual([
      'logStartupDiagnostics:start',
      'logStartupDiagnostics:done',
      'readInitialStartupConfig',
      'registerMainIpc',
      'createMainWindow',
    ]);
  });

  it('awaits addonHostService.recoverOnStartup() before registerMainIpc and forwards addonHostService', async () => {
    const order: string[] = [];
    let resolveRecovery!: () => void;
    const recoveryGate = new Promise<void>((resolve) => {
      resolveRecovery = resolve;
    });

    const addonHostService = {
      recoverOnStartup: vi.fn(async () => {
        order.push('recoverOnStartup:start');
        await recoveryGate;
        order.push('recoverOnStartup:done');
      }),
      dispose: vi.fn(async () => undefined),
    } as unknown as AddonHostService;

    const registerMainIpc = vi.fn(() => {
      order.push('registerMainIpc');
    });
    const createMainWindow = vi.fn(() => {
      order.push('createMainWindow');
    });

    const runtimePromise = startMainRuntime({
      app: { isPackaged: false } as any,
      appUpdateServices: {} as any,
      categoryState: {} as any,
      iconPipeline: {
        registerProtocolHandler: vi.fn(),
        registerIpcHandler: vi.fn(),
      } as any,
      ipcMain: { handle: vi.fn(), on: vi.fn() } as any,
      languagePackServices: {} as any,
      libraryState: {} as any,
      logStartupDiagnostics: vi.fn(),
      paths: { defaultGamesDir: '/games' } as any,
      playtimeSessionManager: {} as any,
      registerMainIpc,
      saveFolderResolver: {} as any,
      saveEditorService: {} as any,
      addonHostService,
      shell: {} as any,
      startupServices: {} as any,
      createMainWindow,
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(registerMainIpc).not.toHaveBeenCalled();

    resolveRecovery();
    await runtimePromise;

    expect(order).toEqual([
      'recoverOnStartup:start',
      'recoverOnStartup:done',
      'registerMainIpc',
      'createMainWindow',
    ]);
    expect(registerMainIpc).toHaveBeenCalledWith(
      expect.objectContaining({
        addonHostService,
      })
    );
  });

  it('isolates recoverOnStartup() failures non-fatally with sanitized warning and continues startup', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const registerMainIpc = vi.fn();
    const createMainWindow = vi.fn();

    const addonHostService = {
      recoverOnStartup: vi.fn(async () => {
        throw new Error('Crash recovery exploded at C:\\Users\\alice\\Games\\Demo');
      }),
      dispose: vi.fn(async () => undefined),
    } as unknown as AddonHostService;

    await expect(
      startMainRuntime({
        app: { isPackaged: false } as any,
        appUpdateServices: {} as any,
        categoryState: {} as any,
        iconPipeline: {
          registerProtocolHandler: vi.fn(),
          registerIpcHandler: vi.fn(),
        } as any,
        ipcMain: { handle: vi.fn(), on: vi.fn() } as any,
        languagePackServices: {} as any,
        libraryState: {} as any,
        logStartupDiagnostics: vi.fn(),
        paths: { defaultGamesDir: '/games' } as any,
        playtimeSessionManager: {} as any,
        registerMainIpc,
        saveFolderResolver: {} as any,
        saveEditorService: {} as any,
        addonHostService,
        shell: {} as any,
        startupServices: {} as any,
        createMainWindow,
      })
    ).resolves.toBeUndefined();

    expect(warnSpy).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(warnSpy.mock.calls);
    expect(logged).toContain('<USER_DIR>');
    expect(logged).not.toContain('alice');
    expect(registerMainIpc).toHaveBeenCalledTimes(1);
    expect(createMainWindow).toHaveBeenCalledTimes(1);
  });

  it('invokes processPendingMigratedAddons without blocking createMainWindow', async () => {
    let resolveAutoInstall!: () => void;
    const pendingPromise = new Promise<void>((resolve) => {
      resolveAutoInstall = resolve;
    });
    const processPendingMigratedAddons = vi.fn(() => pendingPromise);
    const addonHostService = {
      recoverOnStartup: vi.fn(async () => undefined),
      processPendingMigratedAddons,
    } as any;
    const createMainWindow = vi.fn();

    await startMainRuntime({
      app: { getName: () => 'YumeShelf', getVersion: () => '2.11.1' } as any,
      appUpdateServices: {} as any,
      categoryState: {} as any,
      iconPipeline: { registerProtocolHandler: vi.fn(), registerIpcHandler: vi.fn() } as any,
      ipcMain: { handle: vi.fn(), on: vi.fn() } as any,
      languagePackServices: {} as any,
      libraryState: {} as any,
      logStartupDiagnostics: vi.fn(),
      paths: { defaultGamesDir: '/games' } as any,
      playtimeSessionManager: {} as any,
      registerMainIpc: vi.fn(),
      saveFolderResolver: {} as any,
      saveEditorService: {} as any,
      addonHostService,
      shell: {} as any,
      startupServices: {} as any,
      createMainWindow,
    });

    expect(createMainWindow).toHaveBeenCalledTimes(1);
    expect(processPendingMigratedAddons).toHaveBeenCalledTimes(1);
    resolveAutoInstall();
    await pendingPromise;
  });

  it('catches and logs processPendingMigratedAddons rejection without unhandled rejection', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const rejection = Promise.reject(new Error('offline C:\\Users\\alice\\addons'));
    const processPendingMigratedAddons = vi.fn(() => rejection);
    const addonHostService = {
      recoverOnStartup: vi.fn(async () => undefined),
      processPendingMigratedAddons,
    } as any;
    const createMainWindow = vi.fn();

    await expect(
      startMainRuntime({
        app: { getName: () => 'YumeShelf', getVersion: () => '2.11.1' } as any,
        appUpdateServices: {} as any,
        categoryState: {} as any,
        iconPipeline: { registerProtocolHandler: vi.fn(), registerIpcHandler: vi.fn() } as any,
        ipcMain: { handle: vi.fn(), on: vi.fn() } as any,
        languagePackServices: {} as any,
        libraryState: {} as any,
        logStartupDiagnostics: vi.fn(),
        paths: { defaultGamesDir: '/games' } as any,
        playtimeSessionManager: {} as any,
        registerMainIpc: vi.fn(),
        saveFolderResolver: {} as any,
        saveEditorService: {} as any,
        addonHostService,
        shell: {} as any,
        startupServices: {} as any,
        createMainWindow,
      })
    ).resolves.toBeUndefined();

    // Flush microtask queue so the .catch() handler runs
    await new Promise((r) => setTimeout(r, 0));

    expect(createMainWindow).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      '[addons] Failed to process pending migrated add-ons on startup:',
      expect.stringContaining('<USER_DIR>')
    );
  });

  it('detects --updated relaunch via isPostUpdateRelaunch and forwards launchedAfterUpdate using injected argv', async () => {
    expect(isPostUpdateRelaunch(['YumeShelf.exe', '--updated'])).toBe(true);
    expect(isPostUpdateRelaunch(['YumeShelf.exe', '--after-update'])).toBe(false);
    expect(isPostUpdateRelaunch(['YumeShelf.exe'])).toBe(false);
    expect(isPostUpdateRelaunch(['YumeShelf.exe', '--minimized'])).toBe(false);

    const createMainWindow = vi.fn();
    const baseConfig = {
      app: { isPackaged: false } as any,
      appUpdateServices: {} as any,
      categoryState: {} as any,
      iconPipeline: { registerProtocolHandler: vi.fn(), registerIpcHandler: vi.fn() } as any,
      ipcMain: { handle: vi.fn(), on: vi.fn() } as any,
      languagePackServices: {} as any,
      libraryState: {} as any,
      logStartupDiagnostics: vi.fn(),
      paths: { defaultGamesDir: '/games' } as any,
      playtimeSessionManager: {} as any,
      registerMainIpc: vi.fn(),
      saveFolderResolver: {} as any,
      saveEditorService: {} as any,
      shell: {} as any,
      startupServices: {} as any,
      createMainWindow,
    };

    await startMainRuntime({ ...baseConfig, argv: ['YumeShelf.exe', '--updated'] });
    expect(createMainWindow).toHaveBeenLastCalledWith(
      expect.objectContaining({ launchedAfterUpdate: true })
    );

    await startMainRuntime({ ...baseConfig, argv: ['YumeShelf.exe', '--after-update'] });
    expect(createMainWindow).toHaveBeenLastCalledWith(
      expect.objectContaining({ launchedAfterUpdate: false })
    );
  });
});

describe('createBeforeQuitFlushHandler', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('flushes caches and disposes iconPipeline and addonHostService once while transitioning quitFlushState', async () => {
    const app = { quit: vi.fn() };
    const iconPipeline = { dispose: vi.fn(async () => undefined) };
    const saveEditorTranslationOrchestrator = { flushCache: vi.fn(async () => undefined) };
    const bergamotWorkerHost = { dispose: vi.fn(async () => undefined) };
    const addonHostService = { dispose: vi.fn(async () => undefined) };
    const systemNotificationService = { dispose: vi.fn() };

    const flush = createBeforeQuitFlushHandler({
      app,
      iconPipeline,
      saveEditorTranslationOrchestrator,
      bergamotWorkerHost,
      addonHostService,
      systemNotificationService,
    });

    expect(flush.getState()).toBe('idle');

    const preventDefault1 = vi.fn();
    await flush.handler({ preventDefault: preventDefault1 });

    expect(preventDefault1).toHaveBeenCalledTimes(1);
    expect(iconPipeline.dispose).toHaveBeenCalledTimes(1);
    expect(saveEditorTranslationOrchestrator.flushCache).toHaveBeenCalledTimes(1);
    expect(bergamotWorkerHost.dispose).toHaveBeenCalledTimes(1);
    expect(addonHostService.dispose).toHaveBeenCalledTimes(1);
    expect(systemNotificationService.dispose).toHaveBeenCalledTimes(1);
    expect(app.quit).toHaveBeenCalledTimes(1);
    expect(flush.getState()).toBe('done');

    const preventDefault2 = vi.fn();
    await flush.handler({ preventDefault: preventDefault2 });
    expect(preventDefault2).not.toHaveBeenCalled();
    expect(addonHostService.dispose).toHaveBeenCalledTimes(1);
  });

  it('logs sanitized warning when a teardown task rejects, completes remaining tasks, and calls app.quit()', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const app = { quit: vi.fn() };
    const iconPipeline = {
      dispose: vi.fn(async () => {
        throw new Error('Failed flushing C:\\Users\\alice\\AppData\\index.json');
      }),
    };
    const saveEditorTranslationOrchestrator = { flushCache: vi.fn(async () => undefined) };
    const bergamotWorkerHost = { dispose: vi.fn(async () => undefined) };
    const addonHostService = { dispose: vi.fn(async () => undefined) };

    const flush = createBeforeQuitFlushHandler({
      app,
      iconPipeline,
      saveEditorTranslationOrchestrator,
      bergamotWorkerHost,
      addonHostService,
    });

    await flush.handler({ preventDefault: vi.fn() });

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toBe('[MAIN][LIFECYCLE] before-quit teardown task failed:');
    const payload = warnSpy.mock.calls[0][1] as { task?: string; errorChain?: unknown };
    expect(payload.task).toBe('iconPipeline.dispose');
    const serialized = JSON.stringify(payload);
    expect(serialized).toContain('<USER_DIR>');
    expect(serialized).not.toContain('alice');
    expect(saveEditorTranslationOrchestrator.flushCache).toHaveBeenCalledTimes(1);
    expect(bergamotWorkerHost.dispose).toHaveBeenCalledTimes(1);
    expect(addonHostService.dispose).toHaveBeenCalledTimes(1);
    expect(app.quit).toHaveBeenCalledTimes(1);
  });

  it('logs sanitized warning when a teardown task throws synchronously, completes remaining tasks, and calls app.quit()', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const app = { quit: vi.fn() };
    const iconPipeline = {
      dispose: vi.fn(() => {
        throw new Error('Sync dispose boom at C:\\Users\\alice\\AppData\\index.json');
      }),
    };
    const saveEditorTranslationOrchestrator = { flushCache: vi.fn(async () => undefined) };
    const bergamotWorkerHost = { dispose: vi.fn(async () => undefined) };
    const addonHostService = { dispose: vi.fn(async () => undefined) };

    const flush = createBeforeQuitFlushHandler({
      app,
      iconPipeline,
      saveEditorTranslationOrchestrator,
      bergamotWorkerHost,
      addonHostService,
    });

    await flush.handler({ preventDefault: vi.fn() });

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toBe('[MAIN][LIFECYCLE] before-quit teardown task failed:');
    const payload = warnSpy.mock.calls[0][1] as { task?: string; errorChain?: unknown };
    expect(payload.task).toBe('iconPipeline.dispose');
    const serialized = JSON.stringify(payload);
    expect(serialized).toContain('<USER_DIR>');
    expect(serialized).not.toContain('alice');
    expect(saveEditorTranslationOrchestrator.flushCache).toHaveBeenCalledTimes(1);
    expect(bergamotWorkerHost.dispose).toHaveBeenCalledTimes(1);
    expect(addonHostService.dispose).toHaveBeenCalledTimes(1);
    expect(app.quit).toHaveBeenCalledTimes(1);
  });

  it('logs pendingTasks when teardown times out and calls app.quit()', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const app = { quit: vi.fn() };
    const iconPipeline = {
      dispose: vi.fn(() => new Promise<void>(() => {})),
    };
    const saveEditorTranslationOrchestrator = { flushCache: vi.fn(async () => undefined) };
    const bergamotWorkerHost = { dispose: vi.fn(async () => undefined) };

    const flush = createBeforeQuitFlushHandler({
      app,
      iconPipeline,
      saveEditorTranslationOrchestrator,
      bergamotWorkerHost,
      timeoutMs: 100,
    });

    const flushPromise = flush.handler({ preventDefault: vi.fn() });
    await vi.advanceTimersByTimeAsync(100);
    await flushPromise;

    expect(warnSpy).toHaveBeenCalledWith('[MAIN][LIFECYCLE] before-quit teardown timed out:', {
      timeoutMs: 100,
      pendingTasks: ['iconPipeline.dispose'],
    });
    expect(app.quit).toHaveBeenCalledTimes(1);
  });
});

describe('attachMacActivateHandler', () => {
  function createActivateHarness(overrides: {
    platform?: NodeJS.Platform;
    isQuitting?: boolean;
    isHiddenToTray?: boolean;
    openWindowCount?: number;
  } = {}) {
    const listeners = new Map<string, Array<() => void>>();
    const app = {
      on: vi.fn((event: string, cb: () => void) => {
        const list = listeners.get(event) ?? [];
        list.push(cb);
        listeners.set(event, list);
      }),
      emit(event: string) {
        for (const cb of [...(listeners.get(event) ?? [])]) {
          cb();
        }
      },
    };
    const browserWindow = {
      getAllWindows: vi.fn(() => Array.from({ length: overrides.openWindowCount ?? 0 }, () => ({}))),
    };
    const mainWindowController = {
      isQuitting: vi.fn(() => overrides.isQuitting ?? false),
      isHiddenToTray: vi.fn(() => overrides.isHiddenToTray ?? false),
      focusMainWindow: vi.fn(() => true),
      createMainWindow: vi.fn(),
    };
    const paths = { defaultGamesDir: '/games', dbFile: '/db.json' };

    attachMacActivateHandler({
      app: app as any,
      browserWindow: browserWindow as any,
      mainWindowController: mainWindowController as any,
      paths: paths as any,
      platform: overrides.platform ?? 'darwin',
    });

    return { app, browserWindow, mainWindowController, paths };
  }

  it('does not register an activate listener on non-darwin platforms', () => {
    const h = createActivateHarness({ platform: 'win32' });
    expect(h.app.on).not.toHaveBeenCalled();
  });

  it('bails immediately when mainWindowController.isQuitting() is true', () => {
    const h = createActivateHarness({ isQuitting: true, isHiddenToTray: true, openWindowCount: 0 });
    h.app.emit('activate');
    expect(h.mainWindowController.focusMainWindow).not.toHaveBeenCalled();
    expect(h.mainWindowController.createMainWindow).not.toHaveBeenCalled();
  });

  it('calls focusMainWindow when hidden to tray even though getAllWindows() is non-empty', () => {
    const h = createActivateHarness({ isHiddenToTray: true, openWindowCount: 1 });
    h.app.emit('activate');
    expect(h.mainWindowController.focusMainWindow).toHaveBeenCalledTimes(1);
    expect(h.mainWindowController.createMainWindow).not.toHaveBeenCalled();
  });

  it('recreates the main window without initialMinimizeToTray when zero windows are open', () => {
    const h = createActivateHarness({ openWindowCount: 0 });
    h.app.emit('activate');
    expect(h.mainWindowController.focusMainWindow).not.toHaveBeenCalled();
    expect(h.mainWindowController.createMainWindow).toHaveBeenCalledTimes(1);
    const callArg = h.mainWindowController.createMainWindow.mock.calls[0][0] as Record<string, unknown>;
    expect(callArg).toEqual({
      app: h.app,
      paths: h.paths,
      launchedAfterUpdate: false,
      startMinimized: false,
    });
    expect(Object.hasOwn(callArg, 'initialMinimizeToTray')).toBe(false);
  });

  it('is a no-op when a visible window is already open', () => {
    const h = createActivateHarness({ isHiddenToTray: false, openWindowCount: 1 });
    h.app.emit('activate');
    expect(h.mainWindowController.focusMainWindow).not.toHaveBeenCalled();
    expect(h.mainWindowController.createMainWindow).not.toHaveBeenCalled();
  });
});
