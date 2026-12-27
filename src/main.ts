import { app, ipcMain, shell, dialog, protocol, BrowserWindow, Notification, safeStorage, utilityProcess } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createSaveEditorTranslationOrchestrator, redactSecrets } from '@yumeshelf/translator';
import type { TranslationLogger } from '@yumeshelf/translator/types';

import type { LibraryConfig } from '@yumeshelf/library';
import { createAppPaths } from './main/core/app-paths';
import { runStartupProfileMigrationGate } from './main/core/profile-migration';
import { createCategoryState } from './main/category-state';
import {
    applyVersionOverride,
    configureAppUserModelId,
    registerPrivilegedSchemes,
    logBootDiagnostics,
} from './main/core/runtime-bootstrap';
import { installSafeConsole } from './main/core/safe-console';
import { createSystemNotificationService } from './main/core/system-notifications';
import { resolvePostUpdateNotificationCopy } from './main/app-updates/post-update';
import { compareAppReleaseVersions } from './main/app-updates/release-utils';
import { createIconPipeline } from './main/icon-pipeline/service';
import { registerMainIpc } from './main/ipc/register';
import { createInstallHandoffService } from './main/install-handoff';
import { createLanguagePackServices } from './main/language-packs/service';
import { createAppUpdateServices } from './main/app-updates';
import { createLibraryState } from './main/library-state';
import { createPlaytimeSessionManager } from './main/playtime-session-manager';
import { resolveGameSaveFolder, type EngineLogger } from '@yumeshelf/engine';
import { createStartupServices } from './main/startup';
import {
    startMainRuntime,
    attachProcessDiagnostics,
    attachMacActivateHandler,
    createBeforeQuitFlushHandler,
} from './main/window/app-lifecycle';
import { AddonCredentialVault } from './main/addons/addon-credential-vault';
import { AddonHostService } from './main/addons/addon-host-service';
import { createStatusBroadcaster } from './main/window/broadcast-status';
import {
    createMainWindowController,
    logStartupDiagnostics,
} from './main/window/main-window';
import { createSaveEditorService, sanitizeLoggerContext } from './main/save-editor';
import { FileTranslationCache, createNodeTranslationCacheFs } from '@yumeshelf/translator/file-cache';
import { resilientRename } from './main/core/resilient-rename';
import { TranslationSecretStore } from './main/save-editor/translation-secret-store';
import {
    BergamotModelManager,
    BergamotTranslationProvider,
    BergamotWorkerHost,
} from '@yumeshelf/translator/bergamot';
import { extractSanitizedCauseChain, sanitizeUserPaths } from './shared/path-sanitizer';

if (!app.isPackaged) {
    app.setName('YumeShelfDev');
    let port = '9222';
    const extraArgs = process.env.ELECTRON_EXTRA_LAUNCH_ARGS;
    if (extraArgs) {
        const match = extraArgs.match(/--remote-debugging-port=(\d+)/);
        if (match) port = match[1];
    }
    if (!app.commandLine.hasSwitch('remote-debugging-port')) {
        app.commandLine.appendSwitch('remote-debugging-port', port);
    }
}

const isSingleInstance = app.requestSingleInstanceLock();
if (!isSingleInstance) {
    app.quit();
    process.exit(0);
}

const mainWindowController = createMainWindowController();

app.on('second-instance', () => {
    mainWindowController.focusMainWindow();
});

applyVersionOverride(app);
configureAppUserModelId(app);
registerPrivilegedSchemes(protocol);
installSafeConsole();

const paths = createAppPaths(app, __dirname);

const systemNotificationService = createSystemNotificationService({
    Notification,
    isWindowFocused: () => BrowserWindow.getFocusedWindow() !== null || mainWindowController.isMainWindowFocused(),
    onActivateFallback: () => {
        mainWindowController.focusMainWindow();
    },
});

const languagePackServices = createLanguagePackServices({
    app,
    paths
});

const appUpdateServices = createAppUpdateServices({
    app,
    broadcastStatus: createStatusBroadcaster('app-update-status'),
    compareVersions: compareAppReleaseVersions,
    installHandoffMarkerFile: paths.installerFirstLaunchMarkerFile,
    openExternalUrl: (url: string) => shell.openExternal(url),
    startupNetworkTimeoutMs: 3500
});

const installHandoffService = createInstallHandoffService({
    app,
    markerFile: paths.installerFirstLaunchMarkerFile,
    fallbackMarkerFiles: paths.installerFirstLaunchFallbackMarkerFiles,
    logFile: paths.installerFirstLaunchLogFile
});

const categoryState = createCategoryState({
    fs,
    stateFile: paths.categoryStateFile
});

const libraryState = createLibraryState({
    categoryState,
    defaultGamesDir: paths.defaultGamesDir,
    dialog,
    fs,
    dbFilePath: paths.dbFile
});

const playtimeSessionManager = createPlaytimeSessionManager({
    app,
    BrowserWindow,
    libraryState,
    sessionsDir: paths.playtimeSessionsDir,
    helperLogPath: paths.playtimeHelperLogFile
});

const startupServices = createStartupServices({
    app,
    checkForAppUpdate: () => appUpdateServices.checkForAppUpdate(),
    startAppUpdateDownload: () => appUpdateServices.startBackgroundDownload(),
    consumePostUpdateMarker: () => appUpdateServices.consumePostUpdateMarker(),
    prepareDeferredInstallOnLaunch: () => appUpdateServices.prepareDeferredInstallOnLaunch(),
    preparePlaytimeSessions: () => playtimeSessionManager.initialize(),
    overlayPlaytimeSessions: (games) => playtimeSessionManager.overlayGames(games),
    logAppUpdateDebug: (message: string) => appUpdateServices.logDebug(message),
    applyLanguagePackUpdates: languagePackServices.applyLanguagePackUpdates,
    buildLanguageState: languagePackServices.buildLanguageState,
    fetchLanguageManifest: languagePackServices.fetchLanguageManifest,
    getLanguagePackUpdateCandidates: languagePackServices.getLanguagePackUpdateCandidates,
    loadGamesForConfig: (config: LibraryConfig | null) => libraryState.loadGamesForConfig(config),
    resolveLibraryConfig: () => libraryState.resolveLibraryConfig(),
    getCategoryTree: () => categoryState.getCategoryTree(),
    startupNetworkTimeoutMs: 3500,
    notifyPostUpdateComplete: ({ notice, languageState, preferredLanguage }) => {
        const { title, body } = resolvePostUpdateNotificationCopy({
            languageState,
            version: notice.version,
            preferredLanguage,
            osLocale: typeof app.getLocale === 'function' ? app.getLocale() : undefined,
        });
        systemNotificationService.show({
            title,
            body,
            iconPath: paths.mainWindowIconPath,
            suppressIfFocused: true,
            onClick: () => {
                mainWindowController.focusMainWindow();
            },
        });
    },
});

const formatLogPayload = (value: unknown): string => {
    try {
        return redactSecrets(sanitizeUserPaths(JSON.stringify(value)), []);
    } catch {
        return redactSecrets(sanitizeUserPaths(String(value)), []);
    }
};

const translationLogger: TranslationLogger = {
    warn: (message, context) => {
        const safeMsg = `[save-editor][translator] ${redactSecrets(sanitizeUserPaths(message), [])}`;
        if (context !== undefined) {
            console.warn(safeMsg, formatLogPayload(context));
        } else {
            console.warn(safeMsg);
        }
    },
    error: (message, context) => {
        const safeMsg = `[save-editor][translator] ${redactSecrets(sanitizeUserPaths(message), [])}`;
        if (context !== undefined) {
            console.error(safeMsg, formatLogPayload(context));
        } else {
            console.error(safeMsg);
        }
    }
};

const saveEditorTranslationCache = new FileTranslationCache({
    translationsDir: paths.translationsDir,
    fileSystem: createNodeTranslationCacheFs(undefined, (src, dest) => resilientRename(src, dest)),
    logger: translationLogger,
    sanitizeErrorMessage: sanitizeUserPaths
});

const saveEditorSecretStore = new TranslationSecretStore({
    safeStorage,
    secretsFilePath: paths.translationSecretsFile
});

const sanitizedSaveResolverLogger: EngineLogger = {
    debug: (message, context) => {
        if (process.env.NODE_ENV === 'production') return;
        const safeMsg = `[SAVE-RESOLVER] ${sanitizeUserPaths(message)}`;
        if (context !== undefined) console.debug(safeMsg, sanitizeLoggerContext(context));
        else console.debug(safeMsg);
    },
    warn: (message, context) => {
        const safeMsg = `[SAVE-RESOLVER] ${sanitizeUserPaths(message)}`;
        if (context !== undefined) console.warn(safeMsg, sanitizeLoggerContext(context));
        else console.warn(safeMsg);
    },
    error: (message, context) => {
        const safeMsg = `[SAVE-RESOLVER] ${sanitizeUserPaths(message)}`;
        if (context !== undefined) console.error(safeMsg, sanitizeLoggerContext(context));
        else console.error(safeMsg);
    },
};

const saveFolderResolver = {
    resolveSaveFolder: (exePath: string, override?: string | null) =>
        resolveGameSaveFolder(exePath, {
            saveFolderOverride: override,
            logger: sanitizedSaveResolverLogger,
        }),
};

const saveEditorService = createSaveEditorService({
    libraryState,
    saveFolderResolver,
    customMappingDir: path.join(paths.userDataDir, 'save-mappings'),
    translationsDir: paths.translationsDir,
    translationCache: saveEditorTranslationCache
});

const bergamotModelManager = new BergamotModelManager({
    userDataDir: paths.userDataDir
});

const bergamotWorkerHost = new BergamotWorkerHost({
    workerScriptPath: path.join(__dirname, 'main', 'save-editor', 'bergamot', 'bergamot-worker.js'),
    spawnProcess: (modulePath) => utilityProcess.fork(modulePath),
    sanitizeMessage: sanitizeUserPaths,
    logger: translationLogger
});

const bergamotTranslationProvider = new BergamotTranslationProvider({
    modelManager: bergamotModelManager,
    workerHost: bergamotWorkerHost
});

const saveEditorTranslationOrchestrator = createSaveEditorTranslationOrchestrator({
    libraryState,
    secretStore: saveEditorSecretStore,
    translationCache: saveEditorTranslationCache,
    bergamotProvider: bergamotTranslationProvider,
    bergamotWorkerHost,
    logger: translationLogger,
    sanitizeErrorMessage: sanitizeUserPaths
});

const iconPipeline = createIconPipeline({
    app,
    protocol,
    ipcMain,
    sourceRootDir: __dirname
});

const addonCredentialVault = new AddonCredentialVault({
    safeStorage,
    credentialsFilePath: paths.addonCredentialsFile
});
const legacyTranslatorDirs = Array.from(
    new Set([
        path.join(path.dirname(paths.addonsDir), 'translators'),
        path.join(app.getPath('appData'), 'YumeShelf', 'translators')
    ])
);
const addonHostService = new AddonHostService({
    addonsDir: paths.addonsDir,
    addonDataDir: paths.addonDataDir,
    appVersion: app.getVersion(),
    libraryState,
    playtimeSessionManager,
    credentialVault: addonCredentialVault,
    nodeExecutablePath: process.execPath,
    legacyTranslatorDirs,
    sharedModelsDir: path.join(paths.userDataDir, 'translation-models', 'bergamot')
});

logBootDiagnostics(app);
attachProcessDiagnostics(app);

app.whenReady()
    .then(async () => {
        if (!(await runStartupProfileMigrationGate({ app, dialog, paths }))) {
            return;
        }
        for (const dir of [
            path.dirname(paths.dbFile),
            paths.userLocalesDir,
            paths.languagePackCacheDir,
            paths.addonsDir
        ]) {
            try {
                await fs.mkdir(dir, { recursive: true });
            } catch (err: unknown) {
                console.warn('[MAIN][BOOTSTRAP] Failed to ensure startup directory:', {
                    dir: sanitizeUserPaths(dir),
                    errorChain: extractSanitizedCauseChain(err)
                });
            }
        }
        await bergamotModelManager.sweepStaleTempFiles().catch((err) => {
            console.warn(
                '[bergamot] Failed to sweep stale temp files:',
                sanitizeUserPaths(err instanceof Error ? err.message : String(err))
            );
        });
        await installHandoffService.consumeManualInstallHandoff();
        await startMainRuntime({
            app,
            appUpdateServices,
            iconPipeline,
            ipcMain,
            shell,
            languagePackServices,
            libraryState,
            playtimeSessionManager,
            saveFolderResolver,
            startupServices,
            categoryState,
            saveEditorService,
            saveEditorTranslationOrchestrator,
            bergamotModelManager,
            bergamotWorkerHost,
            addonHostService,
            logStartupDiagnostics,
            paths,
            registerMainIpc,
            createMainWindow: (options) => mainWindowController.createMainWindow(options),
            onSetMinimizeToTray: (enabled) => mainWindowController.setMinimizeToTray(enabled),
        });
        attachMacActivateHandler({
            app,
            browserWindow: BrowserWindow,
            mainWindowController,
            paths,
        });
    })
    .catch((err: unknown) => {
        console.error('[MAIN][BOOTSTRAP] Fatal startup error:', {
            errorChain: extractSanitizedCauseChain(err)
        });
        if (BrowserWindow.getAllWindows().length === 0) {
            app.quit();
        }
    });

app.on('window-all-closed', async () => {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

const beforeQuitFlush = createBeforeQuitFlushHandler({
    app,
    iconPipeline,
    saveEditorTranslationOrchestrator,
    bergamotWorkerHost,
    addonHostService,
    systemNotificationService,
});

app.on('before-quit', beforeQuitFlush.handler);
