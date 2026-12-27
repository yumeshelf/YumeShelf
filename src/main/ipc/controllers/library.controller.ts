import * as fsPromises from 'node:fs/promises';
import * as path from 'node:path';
import { isPlainObject } from '../../../shared/object-guards';
import type { GameEntry } from '../../../shared/types/game';
import type { IpcCategoryNode } from '../../../shared/types/ipc';
import { resolveValidatedLibraryPath } from '../path-validator';
import { IpcIngressError } from '../sender-guard';
import type { ControllerIpcOptions } from '../types';
import type { LibraryStateService } from '../../library-state';
import { GameRunnerService, type LibraryConfig, type LibraryLogger } from '@yumeshelf/library';
import { isSafeRecordKey } from '@yumeshelf/library/identity';
import { createNodeLibraryFileSystem } from '@yumeshelf/library/node';
import { createSanitizedLibraryHostLogger } from '../../core/library-host-logger';
import { resilientRename } from '../../core/resilient-rename';

async function resolveValidatedLibraryPathForController(
    libraryState: Pick<LibraryStateService, 'resolveLibraryConfig'> | undefined,
    targetPath: unknown,
    targetPlatform?: NodeJS.Platform
): Promise<string | null> {
    if (typeof targetPath !== 'string' || !targetPath.trim()) return null;
    const config = await libraryState?.resolveLibraryConfig();
    if (!config?.libraryPaths?.length) return null;
    return resolveValidatedLibraryPath(targetPath, config.libraryPaths, { platform: targetPlatform });
}

export class LibraryIpcController {
    private readonly logger: LibraryLogger = createSanitizedLibraryHostLogger();
    private readonly gameRunnerService: GameRunnerService;

    constructor(private readonly options: ControllerIpcOptions) {
        this.gameRunnerService = new GameRunnerService({
            fs: createNodeLibraryFileSystem(undefined, resilientRename),
            logger: this.logger,
            targetPlatform: options.platform,
            persistence: {
                loadSettings: async () =>
                    (await options.libraryState?.resolveLibraryConfig?.())?.runnerSettings,
            },
        });
    }

    public registerHandlers(): void {
        const {
            ipcRegistrar,
            shell,
            categoryState,
            libraryState,
            playtimeSessionManager,
            defaultGamesDir
        } = this.options;

        if (!ipcRegistrar) return;

        ipcRegistrar.handle('check-config', async () => libraryState?.resolveLibraryConfig());
        ipcRegistrar.handle('get-default-path', () => defaultGamesDir);
        ipcRegistrar.handle('setup-library', async (_event, type) => libraryState?.setupLibrary(type));

        ipcRegistrar.handle('update-library-config', async (_event, updates: unknown) => {
            if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
                throw new IpcIngressError('IPC_INVALID_PAYLOAD', 'Invalid config updates payload: expected object');
            }
            const result = await libraryState?.updateLibraryConfig(updates as Partial<LibraryConfig>);
            if (
                result?.runnerSettings !== undefined ||
                Object.prototype.hasOwnProperty.call(updates, 'runnerSettings')
            ) {
                this.gameRunnerService.syncSettings(result?.runnerSettings);
            }
            return result;
        });

        ipcRegistrar.handle('get-games', async () => {
            if (!playtimeSessionManager || !libraryState) return [];
            await playtimeSessionManager.refreshSessions({ recover: true, emit: false });
            const games = await libraryState.loadGamesForConfig(await libraryState.resolveLibraryConfig());
            return playtimeSessionManager.overlayGames(games).map((game) => {
                const { iconData: _omitIconData, es3Password: _omitEs3Password, ...rest } =
                    game as unknown as Record<string, unknown>;
                return rest;
            }) as unknown as GameEntry[];
        });

        ipcRegistrar.handle('get-category-tree', async () =>
            (await categoryState?.getCategoryTree()) as unknown as IpcCategoryNode[]
        );
        ipcRegistrar.handle('create-category', async (_event, payload) => categoryState?.createCategory(payload ?? { name: '' }));
        ipcRegistrar.handle('rename-category', async (_event, payload: unknown) => {
            if (!isPlainObject(payload)) {
                throw new IpcIngressError('IPC_INVALID_PAYLOAD', 'invalid-payload');
            }
            return categoryState?.renameCategory(
                payload.categoryId as string,
                payload.name as string
            );
        });
        ipcRegistrar.handle('delete-category', async (_event, categoryId) => categoryState?.deleteCategory(categoryId));
        ipcRegistrar.handle('assign-game-categories', async (_event, payload: unknown) => {
            if (!isPlainObject(payload)) {
                throw new IpcIngressError('IPC_INVALID_PAYLOAD', 'invalid-payload');
            }
            return categoryState?.assignGameCategories(
                payload.gameId as string,
                payload.categoryIds as string[]
            );
        });
        ipcRegistrar.handle('remove-game-category', async (_event, payload: unknown) => {
            if (!isPlainObject(payload)) {
                throw new IpcIngressError('IPC_INVALID_PAYLOAD', 'invalid-payload');
            }
            return categoryState?.removeGameFromCategory(
                payload.gameId as string,
                payload.categoryId as string
            );
        });

        ipcRegistrar.on('launch-yume', async (_event, payload: unknown) => {
            if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
                return;
            }
            const { gameKey, exePath } = payload as { gameKey?: unknown; exePath?: unknown };
            if (
                typeof gameKey !== 'string' ||
                !isSafeRecordKey(gameKey) ||
                /[\0\r\n]/.test(gameKey)
            ) {
                return;
            }
            try {
                const record = await libraryState?.getGameRecord(gameKey);
                const trustedExe = record?.exePath ?? exePath;
                if (typeof trustedExe !== 'string' || !trustedExe.trim()) {
                    return;
                }
                if (/[\0\r\n]/.test(trustedExe)) {
                    if (!record?.exePath) {
                        this.logger.warn?.('[SECURITY] Blocked unauthorized launch-yume fallback path', { gameKey });
                    }
                    return;
                }
                let safeExe = path.resolve(trustedExe);
                if (!record?.exePath) {
                    const config = await libraryState?.resolveLibraryConfig?.();
                    const validated = config?.libraryPaths?.length
                        ? await resolveValidatedLibraryPath(trustedExe, config.libraryPaths, {
                              platform: this.options.platform,
                          })
                        : null;
                    if (!validated) {
                        this.logger.warn?.('[SECURITY] Blocked unauthorized launch-yume fallback path', { gameKey });
                        return;
                    }
                    safeExe = validated;
                }
                try {
                    await fsPromises.access(safeExe);
                } catch {
                    return;
                }
                const launchParams = await this.gameRunnerService.resolveLaunch(
                    { platform: record?.platform, exePath: safeExe, gameKey },
                    record?.runnerConfig
                );

                await playtimeSessionManager?.launchTrackedGame(gameKey, safeExe, launchParams);
            } catch (error) {
                this.logger.error?.('[PLAYTIME][SESSIONS] failed to launch tracked game', {
                    gameKey,
                    error,
                });
            }
        });

        ipcRegistrar.on('open-folder', async () => {
            const libraryPath = await libraryState?.resolveLibraryFolderToOpen();
            if (typeof libraryPath === 'string' && libraryPath.trim().length > 0 && shell) {
                const safePath = path.resolve(libraryPath);
                try {
                    await fsPromises.access(safePath);
                } catch {
                    return;
                }
                shell.openPath(safePath);
            }
        });

        ipcRegistrar.handle('rename-game', async (_event, payload: unknown) => {
            if (!isPlainObject(payload)) {
                throw new IpcIngressError('IPC_INVALID_PAYLOAD', 'invalid-payload');
            }
            return libraryState?.renameGame(
                payload.gameKey as string,
                payload.newName as string
            );
        });
        ipcRegistrar.handle('toggle-favorite', async (_event, gameKey, targetFavorite) => libraryState?.toggleFavorite(gameKey, targetFavorite));
        ipcRegistrar.handle('hide-game', async (_event, gameKey) => libraryState?.hideGame(gameKey));
        ipcRegistrar.handle('unhide-game', async (_event, gameKey) => libraryState?.unhideGame(gameKey));
        ipcRegistrar.handle('list-hidden-games', async () => libraryState?.listHiddenGames());

        ipcRegistrar.on('reveal-game', async (_event, targetPath) => {
            const safePath = await resolveValidatedLibraryPathForController(
                libraryState,
                targetPath,
                this.options.platform
            );
            if (safePath) {
                shell?.showItemInFolder(safePath);
            } else {
                this.logger.warn?.('[SECURITY] Blocked unauthorized reveal-game path', { targetPath });
            }
        });

        ipcRegistrar.on('open-path', async (_event, targetPath) => {
            const safePath = await resolveValidatedLibraryPathForController(
                libraryState,
                targetPath,
                this.options.platform
            );
            if (safePath) {
                shell?.openPath(safePath);
            } else {
                this.logger.warn?.('[SECURITY] Blocked unauthorized open-path path', { targetPath });
            }
        });

        ipcRegistrar.handle('delete-game', async (_event, targetPath) => {
            const safePath = await resolveValidatedLibraryPathForController(
                libraryState,
                targetPath,
                this.options.platform
            );
            if (safePath) {
                return shell?.trashItem(safePath);
            }
            return { ok: false, error: 'unauthorized-path' };
        });

        ipcRegistrar.handle('library:set-folder-alias', async (_event, payload: unknown) => {
            if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
                return { ok: false, error: 'invalid-payload' };
            }
            const record = payload as Record<string, unknown>;
            if (typeof record.folderPath !== 'string' || typeof record.alias !== 'string') {
                return { ok: false, error: 'invalid-payload' };
            }
            return libraryState?.setFolderAlias(record.folderPath, record.alias);
        });

        ipcRegistrar.handle('library:add-manual-game', async (_event, payload: unknown) => {
            const payloadRecord =
                payload && typeof payload === 'object' && !Array.isArray(payload)
                    ? (payload as Record<string, unknown>)
                    : null;
            const rawPath = typeof payload === 'string'
                ? payload.trim()
                : (typeof payloadRecord?.folderPath === 'string'
                    ? payloadRecord.folderPath.trim()
                    : undefined);
            const folderPath = rawPath && !/\0|\r|\n/.test(rawPath) && !['__proto__', 'constructor', 'prototype'].includes(rawPath)
                ? rawPath
                : undefined;
            const options: { folderPath?: string } = folderPath ? { folderPath } : {};
            return (await libraryState?.addManualGame(options)) as {
                ok: boolean;
                game?: GameEntry;
                canceled?: boolean;
                error?: string;
            };
        });

        ipcRegistrar.handle('library:add-path', async () => libraryState?.addLibraryPath());
        ipcRegistrar.handle('library:remove-path', async (_event, targetPath) => libraryState?.removeLibraryPath(targetPath));
        ipcRegistrar.handle('library:change-path', async (_event, oldPath) => libraryState?.changeLibraryPath(oldPath));
    }
}
