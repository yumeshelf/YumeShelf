import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  createBeforeQuitFlushHandler,
  isPostUpdateRelaunch,
  startMainRuntime,
} from './app-lifecycle';
import type { AddonHostService } from '../addons/addon-host-service';
import type { SaveEditorTranslationOrchestrator } from '@yumeshelf/translator';

describe('startMainRuntime', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('forwards saveEditorTranslationOrchestrator to registerMainIpc', async () => {
    const registerMainIpc = vi.fn();
    const createMainWindow = vi.fn();
    const logStartupDiagnostics = vi.fn();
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
    const paths = { defaultGamesDir: '/games' };

    await startMainRuntime({
      app: app as any,
      appUpdateServices: {} as any,
      categoryState: {} as any,
      iconPipeline: iconPipeline as any,
      ipcMain: {} as any,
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
    });

    expect(iconPipeline.registerProtocolHandler).toHaveBeenCalledTimes(1);
    expect(logStartupDiagnostics).toHaveBeenCalledWith(app);
    expect(registerMainIpc).toHaveBeenCalledWith(
      expect.objectContaining({
        saveEditorTranslationOrchestrator,
      })
    );
    expect(iconPipeline.registerIpcHandler).toHaveBeenCalledWith({
      senderGuardOptions: expect.objectContaining({
        paths,
        platform: process.platform,
        isPackaged: false,
      }),
    });
    expect(createMainWindow).toHaveBeenCalledTimes(1);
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
      ipcMain: {} as any,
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
        ipcMain: {} as any,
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
      ipcMain: {} as any,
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
        ipcMain: {} as any,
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
      ipcMain: {} as any,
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
