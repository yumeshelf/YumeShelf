import type { IpcMain } from 'electron';
import type { IpcInvokeChannelMap, IpcSendChannelMap } from '../../shared/types/ipc';
import { AddonsIpcController } from './controllers/addons.controller';
import { AppIpcController } from './controllers/app.controller';
import { BergamotIpcController } from './controllers/bergamot.controller';
import { LibraryIpcController } from './controllers/library.controller';
import { SaveEditorIpcController } from './controllers/save-editor.controller';
import { SaveTranslationIpcController } from './controllers/save-translation.controller';
import { TranslationIpcController } from './controllers/translation.controller';
import { createSaveEditorWindowManager, type SaveEditorWindowManager } from '../window/save-editor-window-manager';
import { extractRedactedSanitizedCauseChain, serializeIpcError } from './error-serializer';
import { assertAllowedSenderFrame, IpcIngressError, type SenderGuardOptions } from './sender-guard';
import type { ControllerIpcOptions, IpcRegistrar, RegisterIpcOptions } from './types';

export type { IpcRegistrar };

function resolveIsPackaged(app: RegisterIpcOptions['app'] | undefined): boolean {
    if (!app) return false;
    const packaged: unknown = app.isPackaged;
    if (typeof packaged === 'boolean') return packaged;
    if (typeof packaged === 'function') return Boolean((packaged as () => unknown)());
    return false;
}

export function createIpcRegistrar(
    ipcMain: IpcMain,
    guardOptions: SenderGuardOptions
): IpcRegistrar {
    return {
        handle<K extends keyof IpcInvokeChannelMap>(
            channel: K,
            handler: (
                event: Electron.IpcMainInvokeEvent,
                ...args: IpcInvokeChannelMap[K]['args']
            ) => Promise<IpcInvokeChannelMap[K]['result']> | IpcInvokeChannelMap[K]['result']
        ): void {
            ipcMain.handle(channel, async (event, ...rawArgs) => {
                try {
                    assertAllowedSenderFrame(event, channel, guardOptions);
                    const data = await handler(event, ...(rawArgs as unknown as IpcInvokeChannelMap[K]['args']));
                    return { __yumeshelfIpc: 'ok' as const, data };
                } catch (err: unknown) {
                    const error = serializeIpcError(err, channel);
                    if (error.code === 'IPC_INTERNAL_ERROR') {
                        console.error(`[IPC][${channel}] Unhandled handler error:`, {
                            code: error.code,
                            errorChain: extractRedactedSanitizedCauseChain(err),
                        });
                    }
                    return { __yumeshelfIpc: 'err' as const, error };
                }
            });
        },

        on<K extends keyof IpcSendChannelMap>(
            channel: K,
            listener: (
                event: Electron.IpcMainEvent,
                ...args: IpcSendChannelMap[K]
            ) => void | Promise<void>
        ): void {
            ipcMain.on(channel, (event, ...rawArgs) => {
                try {
                    assertAllowedSenderFrame(event, channel, guardOptions);
                    const maybePromise = listener(event, ...(rawArgs as unknown as IpcSendChannelMap[K]));
                    if (maybePromise && typeof (maybePromise as Promise<void>).catch === 'function') {
                        void (maybePromise as Promise<void>).catch((err: unknown) => {
                            console.error(`[IPC][${channel}] Unhandled send listener error:`, {
                                errorChain: extractRedactedSanitizedCauseChain(err),
                            });
                        });
                    }
                } catch (err: unknown) {
                    if (err instanceof IpcIngressError) {
                        return;
                    }
                    console.error(`[IPC][${channel}] Unhandled send listener error:`, {
                        errorChain: extractRedactedSanitizedCauseChain(err),
                    });
                }
            });
        },
    };
}

export class IpcRouter {
    private readonly addonsController: AddonsIpcController;
    private readonly appController: AppIpcController;
    private readonly bergamotController: BergamotIpcController;
    private readonly libraryController: LibraryIpcController;
    private readonly translationController: TranslationIpcController;
    private readonly saveEditorController: SaveEditorIpcController;
    private readonly saveTranslationController: SaveTranslationIpcController;
    private readonly saveEditorWindowManager: SaveEditorWindowManager;

    constructor(options: RegisterIpcOptions) {
        const isPackaged = resolveIsPackaged(options.app);
        const guardOptions: SenderGuardOptions = {
            paths: options.paths,
            platform: options.platform,
            isPackaged,
            devServerUrl: !isPackaged ? process.env.VITE_DEV_SERVER_URL : undefined,
        };
        const controllerOptions: ControllerIpcOptions = {
            ...options,
            ipcRegistrar: options.ipcRegistrar ?? createIpcRegistrar(options.ipcMain, guardOptions),
        };
        this.addonsController = new AddonsIpcController(controllerOptions);
        this.appController = new AppIpcController(controllerOptions);
        this.bergamotController = new BergamotIpcController(controllerOptions);
        this.libraryController = new LibraryIpcController(controllerOptions);
        this.translationController = new TranslationIpcController(controllerOptions);
        this.saveEditorWindowManager = createSaveEditorWindowManager(controllerOptions);
        this.saveEditorController = new SaveEditorIpcController({
            ...controllerOptions,
            getWindow: (gameKey) => this.saveEditorWindowManager.getWindow(gameKey),
        });
        this.saveTranslationController = new SaveTranslationIpcController(controllerOptions);
    }

    public registerAll(): void {
        this.addonsController.registerHandlers();
        this.appController.registerHandlers();
        this.bergamotController.registerHandlers();
        this.libraryController.registerHandlers();
        this.translationController.registerHandlers();
        this.saveEditorController.registerHandlers();
        this.saveTranslationController.registerHandlers();
        this.saveEditorWindowManager.registerHandlers();
    }
}
