import type { App, BrowserWindow, Details, Event, IpcMain, RenderProcessGoneDetails, Shell, WebContents } from 'electron';
import type { BergamotModelManager, BergamotWorkerHost } from '@yumeshelf/translator/bergamot';
import type { SaveEditorTranslationOrchestrator } from '@yumeshelf/translator';
import type { AddonHostService } from '../addons/addon-host-service';
import type { AppUpdateServices } from '../app-updates';
import type { CategoryStateService } from '../category-state';
import type { AppPathsInstance } from '../core/app-paths';
import { readInitialStartupConfig } from '../core/startup-config';
import type { IconPipeline } from '../icon-pipeline/service';
import { createIpcRegistrar } from '../ipc/router';
import type { RegisterIpcOptions } from '../ipc/types';
import type { LanguagePackServices } from '../language-packs/service';
import type { LibraryStateService } from '../library-state';
import type { PlaytimeSessionManager } from '../playtime-session-manager';
import type { SaveEditorFolderResolver, SaveEditorService } from '../save-editor';
import type { StartupServices } from '../startup';
import type { CreateMainWindowOptions, MainWindowController } from './main-window';
import { extractSanitizedCauseChain, sanitizeUserPaths } from '../../shared/path-sanitizer';

export function attachProcessDiagnostics(app: Pick<App, 'on'>): void {
    app.on('ready', () => {
        console.log(`[MAIN][LIFECYCLE] ready fired pid=${process.pid}`);
    });

    app.on('child-process-gone', (_event: Event, details: Details) => {
        console.error(`[MAIN][PROCESS] child-process-gone ${JSON.stringify(details)}`);
    });

    app.on('render-process-gone', (_event: Event, _webContents: WebContents, details: RenderProcessGoneDetails) => {
        console.error(`[MAIN][PROCESS] render-process-gone ${JSON.stringify(details)}`);
    });
}

export function isPostUpdateRelaunch(argv: readonly string[] = process.argv): boolean {
    return argv.includes('--updated');
}

export interface AttachMacActivateHandlerOptions {
    app: App;
    browserWindow: Pick<typeof BrowserWindow, 'getAllWindows'>;
    mainWindowController: Pick<
        MainWindowController,
        'isQuitting' | 'isHiddenToTray' | 'focusMainWindow' | 'createMainWindow'
    >;
    paths: AppPathsInstance;
    platform?: NodeJS.Platform;
}

export function attachMacActivateHandler({
    app,
    browserWindow,
    mainWindowController,
    paths,
    platform = process.platform,
}: AttachMacActivateHandlerOptions): void {
    if (platform !== 'darwin') {
        return;
    }

    app.on('activate', () => {
        if (mainWindowController.isQuitting()) {
            return;
        }
        if (mainWindowController.isHiddenToTray()) {
            mainWindowController.focusMainWindow();
            return;
        }
        if (browserWindow.getAllWindows().length === 0) {
            mainWindowController.createMainWindow({
                app,
                paths,
                launchedAfterUpdate: false,
                startMinimized: false,
            });
        }
    });
}

export interface MainRuntimeConfig {
    app: App;
    appUpdateServices: AppUpdateServices;
    categoryState: CategoryStateService;
    iconPipeline: IconPipeline;
    ipcMain: IpcMain;
    languagePackServices: LanguagePackServices;
    libraryState: LibraryStateService;
    logStartupDiagnostics: (app: App) => Promise<void> | void;
    paths: AppPathsInstance;
    playtimeSessionManager: PlaytimeSessionManager;
    registerMainIpc: (options: RegisterIpcOptions) => void;
    saveFolderResolver: SaveEditorFolderResolver;
    saveEditorService: SaveEditorService;
    saveEditorTranslationOrchestrator?: SaveEditorTranslationOrchestrator;
    bergamotModelManager?: BergamotModelManager;
    bergamotWorkerHost?: BergamotWorkerHost;
    addonHostService?: AddonHostService;
    shell: Shell;
    startupServices: StartupServices;
    createMainWindow: (options: CreateMainWindowOptions) => BrowserWindow | void;
    onSetMinimizeToTray?: (enabled: boolean) => void;
    readonly argv?: readonly string[];
}

export async function startMainRuntime({
    app,
    appUpdateServices,
    categoryState,
    iconPipeline,
    ipcMain,
    languagePackServices,
    libraryState,
    logStartupDiagnostics,
    paths,
    playtimeSessionManager,
    registerMainIpc,
    saveFolderResolver,
    saveEditorService,
    saveEditorTranslationOrchestrator,
    bergamotModelManager,
    bergamotWorkerHost,
    addonHostService,
    shell,
    startupServices,
    createMainWindow,
    onSetMinimizeToTray,
    argv = process.argv
}: MainRuntimeConfig): Promise<void> {
    iconPipeline.registerProtocolHandler();
    await logStartupDiagnostics(app);
    const initialStartupConfig = await readInitialStartupConfig(paths.dbFile);

    if (addonHostService) {
        await addonHostService.recoverOnStartup().catch((err: unknown) => {
            console.warn(
                '[addons] Failed to recover crashed sessions on startup:',
                sanitizeUserPaths(err instanceof Error ? err.message : String(err))
            );
        });
    }

    registerMainIpc({
        app,
        ipcMain,
        shell,
        appUpdateServices,
        categoryState,
        languagePackServices,
        libraryState,
        playtimeSessionManager,
        saveFolderResolver,
        saveEditorService,
        saveEditorTranslationOrchestrator,
        bergamotModelManager,
        bergamotWorkerHost,
        addonHostService,
        startupServices,
        defaultGamesDir: paths.defaultGamesDir,
        paths,
        initialAutoLaunch: initialStartupConfig.autoLaunch,
        onSetMinimizeToTray,
    });
    const iconRegistrar = createIpcRegistrar(ipcMain, {
        paths,
        platform: process.platform,
        isPackaged: Boolean(app?.isPackaged),
        devServerUrl: !app?.isPackaged ? process.env.VITE_DEV_SERVER_URL : undefined,
    });
    iconPipeline.registerIpcHandler({
        registerInvoke: iconRegistrar.handle,
    });

    const launchedAfterUpdate = isPostUpdateRelaunch(argv);
    createMainWindow({
        app,
        paths,
        launchedAfterUpdate,
        initialMinimizeToTray: initialStartupConfig.minimizeToTray,
    });

    if (addonHostService && typeof addonHostService.processPendingMigratedAddons === 'function') {
        void addonHostService.processPendingMigratedAddons().catch((err: unknown) => {
            console.warn(
                '[addons] Failed to process pending migrated add-ons on startup:',
                sanitizeUserPaths(err instanceof Error ? err.message : String(err))
            );
        });
    }
}

export interface BeforeQuitFlushDeps {
    readonly app: { quit(): void };
    readonly iconPipeline: { dispose(): Promise<unknown> };
    readonly saveEditorTranslationOrchestrator: { flushCache(): Promise<unknown> };
    readonly bergamotWorkerHost: { dispose(): Promise<unknown> };
    readonly addonHostService?: { dispose(): Promise<unknown> };
    readonly systemNotificationService?: { dispose(): void | Promise<unknown> };
    readonly timeoutMs?: number;
}

export function createBeforeQuitFlushHandler(deps: BeforeQuitFlushDeps) {
    let quitFlushState: 'idle' | 'flushing' | 'done' = 'idle';

    const handler = async (event: { preventDefault(): void }): Promise<void> => {
        if (quitFlushState === 'done') {
            return;
        }
        if (quitFlushState === 'flushing') {
            event.preventDefault();
            return;
        }

        quitFlushState = 'flushing';
        event.preventDefault();
        let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
        try {
            const timeoutMs = deps.timeoutMs ?? 3000;
            const namedTasks: Array<{ readonly name: string; readonly run: () => Promise<unknown> }> = [
                { name: 'iconPipeline.dispose', run: () => deps.iconPipeline.dispose() },
                {
                    name: 'saveEditorTranslationOrchestrator.flushCache',
                    run: () => deps.saveEditorTranslationOrchestrator.flushCache(),
                },
                { name: 'bergamotWorkerHost.dispose', run: () => deps.bergamotWorkerHost.dispose() },
                ...(deps.addonHostService
                    ? [{ name: 'addonHostService.dispose', run: () => deps.addonHostService!.dispose() }]
                    : []),
                ...(deps.systemNotificationService
                    ? [
                        {
                            name: 'systemNotificationService.dispose',
                            run: () => Promise.resolve(deps.systemNotificationService!.dispose()),
                        },
                    ]
                    : []),
            ];
            const pendingTasks = new Set(namedTasks.map((task) => task.name));
            const trackedTasks = namedTasks.map((task) => {
                let taskPromise: Promise<unknown>;
                try {
                    taskPromise = Promise.resolve(task.run());
                } catch (syncError: unknown) {
                    taskPromise = Promise.reject(syncError);
                }
                return taskPromise.then(
                    () => {
                        pendingTasks.delete(task.name);
                    },
                    (reason: unknown) => {
                        pendingTasks.delete(task.name);
                        try {
                            console.warn('[MAIN][LIFECYCLE] before-quit teardown task failed:', {
                                task: task.name,
                                errorChain: extractSanitizedCauseChain(reason),
                            });
                        } catch {
                            // Non-blocking diagnostic sink
                        }
                    }
                );
            });

            let timedOut = false;
            await Promise.race([
                Promise.all(trackedTasks),
                new Promise<void>((resolve) => {
                    timeoutHandle = setTimeout(() => {
                        timedOut = true;
                        resolve();
                    }, timeoutMs);
                    timeoutHandle.unref?.();
                }),
            ]);

            if (timedOut && pendingTasks.size > 0) {
                try {
                    console.warn('[MAIN][LIFECYCLE] before-quit teardown timed out:', {
                        timeoutMs,
                        pendingTasks: [...pendingTasks],
                    });
                } catch {
                    // Non-blocking diagnostic sink
                }
            }
        } finally {
            if (timeoutHandle !== undefined) {
                clearTimeout(timeoutHandle);
            }
            quitFlushState = 'done';
            deps.app.quit();
        }
    };

    return {
        handler,
        getState: () => quitFlushState,
    };
}
