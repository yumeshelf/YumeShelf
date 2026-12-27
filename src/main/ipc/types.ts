import type { App, BrowserWindow, Dialog, IpcMain, Shell } from 'electron';
import type { BergamotModelManager, BergamotWorkerHost } from '@yumeshelf/translator/bergamot';
import type { SaveEditorTranslationOrchestrator } from '@yumeshelf/translator';
import type { AddonHostService } from '../addons/addon-host-service';
import type { AppUpdateServices } from '../app-updates';
import type { CategoryStateService } from '../category-state';
import type { AppPathsInstance } from '../core/app-paths';
import type { LanguagePackServices } from '../language-packs/service';
import type { LibraryStateService } from '../library-state';
import type { PlaytimeSessionManager } from '../playtime-session-manager';
import type { SaveEditorFolderResolver, SaveEditorService } from '../save-editor';
import type { StartupServices } from '../startup';

export interface RegisterIpcOptions {
    app: App;
    ipcMain: IpcMain;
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
    diagnosticBufferCapacity?: number;
    platform?: NodeJS.Platform;
    fetchFn?: typeof fetch;
    now?: () => number;
}
