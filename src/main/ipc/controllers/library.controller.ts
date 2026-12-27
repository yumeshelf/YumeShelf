import * as fs from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import * as path from 'node:path';
import { isPathWithinLibrary } from '../path-validator';
import { RegisterIpcOptions } from '../types';
import type { LibraryStateService } from '../../library-state';
import { GameRunnerService, type LibraryConfig, type LibraryLogger } from '@yumeshelf/library';
import { isSafeRecordKey } from '@yumeshelf/library/identity';
import { createNodeLibraryFileSystem } from '@yumeshelf/library/node';
import { createSanitizedLibraryHostLogger } from '../../core/library-host-logger';
import { resilientRename } from '../../core/resilient-rename';

async function resolveValidatedLibraryPath(
    libraryState: Pick<LibraryStateService, 'resolveLibraryConfig'> | undefined,
    targetPath: unknown
): Promise<string | null> {
    if (typeof targetPath !== 'string' || !targetPath.trim()) return null;
    const config = await libraryState?.resolveLibraryConfig();
    if (!config?.libraryPaths) return null;
    const safePath = path.resolve(targetPath);
    if (isPathWithinLibrary(safePath, config.libraryPaths) && fs.existsSync(safePath)) {
        return safePath;
    }
    return null;
}

export class LibraryIpcController {
    private readonly logger: LibraryLogger = createSanitizedLibraryHostLogger();
    private readonly gameRunnerService: GameRunnerService;

    constructor(private readonly options: RegisterIpcOptions) {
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
            ipcMain,
            shell,
            categoryState,
            libraryState,
            playtimeSessionManager,
            defaultGamesDir
        } = this.options;

        if (!ipcMain) return;

        ipcMain.handle('check-config', async () => libraryState?.resolveLibraryConfig());
        ipcMain.handle('get-default-path', () => defaultGamesDir);
        ipcMain.handle('setup-library', async (_event, type) => libraryState?.setupLibrary(type));

        ipcMain.handle('update-library-config', async (_event, updates: unknown) => {
            if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
                throw new Error('Invalid config updates payload: expected object');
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

        ipcMain.handle('get-games', async () => {
            if (!playtimeSessionManager || !libraryState) return [];
            await playtimeSessionManager.refreshSessions({ recover: true, emit: false });
            const games = await libraryState.loadGamesForConfig(await libraryState.resolveLibraryConfig());
            return playtimeSessionManager.overlayGames(games).map((game) => {
                const { iconData: _omitIconData, es3Password: _omitEs3Password, ...rest } =
                    game as unknown as Record<string, unknown>;
                return rest;
            });
        });

        ipcMain.handle('get-category-tree', async () => categoryState?.getCategoryTree());
        ipcMain.handle('create-category', async (_event, payload = {}) => categoryState?.createCategory(payload));
        ipcMain.handle('rename-category', async (_event, { categoryId, name }) => categoryState?.renameCategory(categoryId, name));
        ipcMain.handle('delete-category', async (_event, categoryId) => categoryState?.deleteCategory(categoryId));
        ipcMain.handle('assign-game-categories', async (_event, { gameId, categoryIds }) => categoryState?.assignGameCategories(gameId, categoryIds));
        ipcMain.handle('remove-game-category', async (_event, { gameId, categoryId }) => categoryState?.removeGameFromCategory(gameId, categoryId));

        ipcMain.on('launch-yume', async (_event, payload: unknown) => {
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
                const safeExe = path.resolve(trustedExe);
                if (!record?.exePath) {
                    const config = await libraryState?.resolveLibraryConfig?.();
                    if (!config?.libraryPaths?.length || !isPathWithinLibrary(safeExe, config.libraryPaths)) {
                        this.logger.warn?.('[SECURITY] Blocked unauthorized launch-yume fallback path', { gameKey });
                        return;
                    }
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

        ipcMain.on('open-folder', async () => {
            const libraryPath = await libraryState?.resolveLibraryFolderToOpen();
            if (typeof libraryPath === 'string' && libraryPath.trim().length > 0 && shell) {
                const safePath = path.resolve(libraryPath);
                if (fs.existsSync(safePath)) {
                    shell.openPath(safePath);
                }
            }
        });

        ipcMain.handle('rename-game', async (_event, { gameKey, newName }) => libraryState?.renameGame(gameKey, newName));
        ipcMain.handle('toggle-favorite', async (_event, gameKey, targetFavorite) => libraryState?.toggleFavorite(gameKey, targetFavorite));
        ipcMain.handle('hide-game', async (_event, gameKey) => libraryState?.hideGame(gameKey));
        ipcMain.handle('unhide-game', async (_event, gameKey) => libraryState?.unhideGame(gameKey));
        ipcMain.handle('list-hidden-games', async () => libraryState?.listHiddenGames());

        ipcMain.on('reveal-game', async (_event, targetPath) => {
            const safePath = await resolveValidatedLibraryPath(libraryState, targetPath);
            if (safePath) {
                shell?.showItemInFolder(safePath);
            } else {
                console.warn(`[SECURITY] Blocked unauthorized reveal-game path: ${targetPath}`);
            }
        });

        ipcMain.on('open-path', async (_event, targetPath) => {
            const safePath = await resolveValidatedLibraryPath(libraryState, targetPath);
            if (safePath) {
                shell?.openPath(safePath);
            } else {
                console.warn(`[SECURITY] Blocked unauthorized open-path: ${targetPath}`);
            }
        });

        ipcMain.handle('delete-game', async (_event, targetPath) => {
            const safePath = await resolveValidatedLibraryPath(libraryState, targetPath);
            if (safePath) {
                return shell?.trashItem(safePath);
            }
            return { ok: false, error: 'unauthorized-path' };
        });

        ipcMain.handle('library:set-folder-alias', async (_event, payload: unknown) => {
            if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
                return { ok: false, error: 'invalid-payload' };
            }
            const record = payload as Record<string, unknown>;
            if (typeof record.folderPath !== 'string' || typeof record.alias !== 'string') {
                return { ok: false, error: 'invalid-payload' };
            }
            return libraryState?.setFolderAlias(record.folderPath, record.alias);
        });

        ipcMain.handle('library:add-manual-game', async (_event, payload: unknown) => {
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
            return libraryState?.addManualGame(options);
        });

        ipcMain.handle('library:add-path', async () => libraryState?.addLibraryPath());
        ipcMain.handle('library:remove-path', async (_event, targetPath) => libraryState?.removeLibraryPath(targetPath));
        ipcMain.handle('library:change-path', async (_event, oldPath) => libraryState?.changeLibraryPath(oldPath));
    }
}
