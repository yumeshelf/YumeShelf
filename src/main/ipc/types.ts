import type { App, BrowserWindow, Dialog, IpcMain, Shell } from 'electron';
import type { IpcInvokeChannelMap, IpcSendChannelMap } from '../../shared/types/ipc';
import type { BergamotModelManager, BergamotWorkerHost } from '@yumeshelf/translator/bergamot';
import type { SaveEditorTranslationOrchestrator } from '@yumeshelf/translator';
import type { AddonHostService } from '../addons/addon-host-service';
import type { AppUpdateServices } from '../app-updates';
import type { CategoryStateService } from '../category-state';
import type { AppPathsInstance } from '../core/app-paths';
import type { DevAutoLaunchState } from '../core/startup-config';
import type { LanguagePackServices } from '../language-packs/service';
import type { LibraryStateService } from '../library-state';
import type { PlaytimeSessionManager } from '../playtime-session-manager';
import type { SaveEditorFolderResolver, SaveEditorService } from '../save-editor';
import type { StartupServices } from '../startup';

export interface IpcRegistrar {
    handle<K extends keyof IpcInvokeChannelMap>(
        channel: K,
        handler: (
            event: Electron.IpcMainInvokeEvent,
            ...args: IpcInvokeChannelMap[K]['args']
        ) => Promise<IpcInvokeChannelMap[K]['result']> | IpcInvokeChannelMap[K]['result']
    ): void;
    on<K extends keyof IpcSendChannelMap>(
        channel: K,
        listener: (
            event: Electron.IpcMainEvent,
            ...args: IpcSendChannelMap[K]
        ) => void | Promise<void>
    ): void;
}

export interface RegisterIpcOptions {
    app: App;
    ipcMain: IpcMain;
    ipcRegistrar?: IpcRegistrar;
    shell?: Shell;
    dialog?: Dialog;
    fsPromises?: { writeFile: (filePath: string, data: string, encoding: BufferEncoding) => Promise<void> };
    browserWindow?: typeof BrowserWindow;
    appUpdateServices: AppUpdateServices;
    categoryState: CategoryStateService;
    languagePackServices: LanguagePackServices;
    libraryState: LibraryStateService;
    playtimeSessionManager: PlaytimeSessionManager;
    saveFolderResolver: SaveEditorFolderResolver;
    saveEditorService: SaveEditorService;
    saveEditorTranslationOrchestrator?: SaveEditorTranslationOrchestrator;
    bergamotModelManager?: BergamotModelManager;
    bergamotWorkerHost?: BergamotWorkerHost;
    addonHostService?: AddonHostService;
    startupServices: StartupServices;
    defaultGamesDir: string;
    paths: AppPathsInstance;
    initialAutoLaunch?: DevAutoLaunchState;
    onSetMinimizeToTray?: (enabled: boolean) => void;
    platform?: NodeJS.Platform;
    fetchFn?: typeof fetch;
    now?: () => number;
}

export type ControllerIpcOptions = Omit<RegisterIpcOptions, 'ipcRegistrar'> & {
    readonly ipcRegistrar: IpcRegistrar;
};
