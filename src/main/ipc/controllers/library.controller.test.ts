// @ts-ignore
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { GameRunnerService } from '@yumeshelf/library';
import { IpcDomainError, type IpcWireResponse } from '../../../shared/ipc-error';
import { createIpcRegistrar } from '../router';
import { LibraryIpcController } from './library.controller';

const TEST_LIB_PATHS = {
    indexHtmlPath: '/app/dist/index.html',
    saveEditorHtmlPath: '/app/dist/save-editor.html',
};
const ALLOWED_LIB_URL = 'file:///app/dist/index.html';

function wrapLibTestIpc(rawIpcMain: any, platform: NodeJS.Platform = 'linux') {
    const wrappedHandlers = new Map<string, (...args: any[]) => any>();
    const wrappedListeners = new Map<string, (...args: any[]) => any>();
    const lastListenerPromises = new Map<string, Promise<unknown>>();
    const realIpcMain: any = {
        handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
            rawIpcMain.handle(channel, async (event: any, ...args: any[]) => {
                const effectiveEvent =
                    event && typeof event === 'object' && !('senderFrame' in event)
                        ? { ...event, senderFrame: { url: ALLOWED_LIB_URL } }
                        : event;
                const res = (await handler(effectiveEvent, ...args)) as IpcWireResponse<unknown>;
                if (res && typeof res === 'object' && '__yumeshelfIpc' in res) {
                    if (res.__yumeshelfIpc === 'err') {
                        throw new IpcDomainError(res.error);
                    }
                    return res.data;
                }
                return res;
            });
            wrappedHandlers.set(channel, handler);
        }),
        on: vi.fn((channel: string, listener: (...args: any[]) => any) => {
            rawIpcMain.on(channel, async (event: any, ...args: any[]) => {
                const effectiveEvent =
                    event && typeof event === 'object' && !('senderFrame' in event)
                        ? { ...event, senderFrame: { url: ALLOWED_LIB_URL } }
                        : event;
                listener(effectiveEvent, ...args);
                await lastListenerPromises.get(channel)?.catch(() => {});
            });
            wrappedListeners.set(channel, listener);
        }),
    };
    const realRegistrar = createIpcRegistrar(realIpcMain, {
        paths: TEST_LIB_PATHS,
        platform,
        isPackaged: true,
    });
    const ipcRegistrar: typeof realRegistrar = {
        handle: realRegistrar.handle.bind(realRegistrar),
        on(channel, listener) {
            realRegistrar.on(
                channel,
                ((...args: unknown[]) => {
                    const result = (listener as (...a: unknown[]) => unknown)(...args);
                    const promise = Promise.resolve(result);
                    lastListenerPromises.set(channel, promise);
                    return promise;
                }) as typeof listener
            );
        },
    };
    return { realIpcMain, ipcRegistrar, wrappedHandlers, wrappedListeners };
}

describe('LibraryIpcController - update-library-config', () => {
    let handlers: Map<string, (...args: any[]) => any>;
    let mockIpcMain: any;
    let mockLibraryState: any;
    let controller: LibraryIpcController;

    beforeEach(() => {
        handlers = new Map();
        mockIpcMain = {
            handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
                handlers.set(channel, handler);
            }),
            on: vi.fn(),
        };

        mockLibraryState = {
            updateLibraryConfig: vi.fn(async (updates: any) => ({
                libraryPaths: ['/games'],
                libraryPath: '/games',
                maxDepth: 5,
                autoLaunch: false,
                minimizeToTray: false,
                ...updates
            }))
        };

        const { realIpcMain, ipcRegistrar } = wrapLibTestIpc(mockIpcMain);
        controller = new LibraryIpcController({
            ipcMain: realIpcMain,
            ipcRegistrar,
            libraryState: mockLibraryState,
        } as any);

        controller.registerHandlers();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('rejects invalid payload: null, undefined, primitive, or array', async () => {
        const handler = handlers.get('update-library-config')!;
        expect(handler).toBeDefined();

        await expect(handler({}, null)).rejects.toThrow('Invalid config updates payload: expected object');
        await expect(handler({}, undefined)).rejects.toThrow('Invalid config updates payload: expected object');
        await expect(handler({}, 'not an object')).rejects.toThrow('Invalid config updates payload: expected object');
        await expect(handler({}, 123)).rejects.toThrow('Invalid config updates payload: expected object');
        await expect(handler({}, ['an', 'array'])).rejects.toThrow('Invalid config updates payload: expected object');
        expect(mockLibraryState.updateLibraryConfig).not.toHaveBeenCalled();
    });

    it('delegates valid updates cleanly to libraryState.updateLibraryConfig', async () => {
        const handler = handlers.get('update-library-config')!;
        const updates = { titleDisplayMode: 'metadata' as const };

        const result = await handler({}, updates);

        expect(mockLibraryState.updateLibraryConfig).toHaveBeenCalledWith(updates);
        expect(result).toMatchObject({ titleDisplayMode: 'metadata' });
    });

    it('delegates legacy telemetryEnabled payloads cleanly to libraryState.updateLibraryConfig without throwing', async () => {
        const handler = handlers.get('update-library-config')!;

        const enabledResult = await handler({}, { telemetryEnabled: true });
        expect(mockLibraryState.updateLibraryConfig).toHaveBeenCalledWith({ telemetryEnabled: true });
        expect(enabledResult).toMatchObject({ telemetryEnabled: true });

        const disabledResult = await handler({}, { telemetryEnabled: false });
        expect(mockLibraryState.updateLibraryConfig).toHaveBeenCalledWith({ telemetryEnabled: false });
        expect(disabledResult).toMatchObject({ telemetryEnabled: false });
    });

    it('propagates rejection when libraryState.updateLibraryConfig rejects', async () => {
        const handler = handlers.get('update-library-config')!;
        mockLibraryState.updateLibraryConfig.mockRejectedValueOnce(new Error('Unauthorized libraryPath in permutation'));

        await expect(handler({}, { telemetryEnabled: true, libraryPaths: ['/bad'] }))
            .rejects.toThrow('Unauthorized libraryPath in permutation');
    });
});

describe('LibraryIpcController - toggle-favorite', () => {
    let handlers: Map<string, (...args: any[]) => any>;
    let mockIpcMain: any;
    let mockLibraryState: any;
    let controller: LibraryIpcController;

    beforeEach(() => {
        handlers = new Map();
        mockIpcMain = {
            handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
                handlers.set(channel, handler);
            }),
            on: vi.fn(),
        };

        mockLibraryState = {
            toggleFavorite: vi.fn(async (_gameKey: string, _targetFavorite?: boolean) => true)
        };

        const { realIpcMain, ipcRegistrar } = wrapLibTestIpc(mockIpcMain);
        controller = new LibraryIpcController({
            ipcMain: realIpcMain,
            ipcRegistrar,
            libraryState: mockLibraryState,
        } as any);

        controller.registerHandlers();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('forwards gameKey and targetFavorite to libraryState.toggleFavorite', async () => {
        const handler = handlers.get('toggle-favorite');
        expect(handler).toBeDefined();

        mockLibraryState.toggleFavorite.mockResolvedValueOnce(true);
        const res1 = await handler!({}, 'game-123', true);
        expect(mockLibraryState.toggleFavorite).toHaveBeenCalledWith('game-123', true);
        expect(res1).toBe(true);

        mockLibraryState.toggleFavorite.mockResolvedValueOnce(false);
        const res2 = await handler!({}, 'game-123', false);
        expect(mockLibraryState.toggleFavorite).toHaveBeenCalledWith('game-123', false);
        expect(res2).toBe(false);

        mockLibraryState.toggleFavorite.mockResolvedValueOnce(true);
        const res3 = await handler!({}, 'game-123', undefined);
        expect(mockLibraryState.toggleFavorite).toHaveBeenCalledWith('game-123', undefined);
        expect(res3).toBe(true);
    });
});

describe('LibraryIpcController - library:set-folder-alias', () => {
    let handlers: Map<string, (...args: any[]) => any>;
    let mockIpcMain: any;
    let mockLibraryState: any;
    let controller: LibraryIpcController;

    beforeEach(() => {
        handlers = new Map();
        mockIpcMain = {
            handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
                handlers.set(channel, handler);
            }),
            on: vi.fn(),
        };

        mockLibraryState = {
            setFolderAlias: vi.fn(async (folderPath: string, alias: string) => ({
                ok: true,
                config: {
                    libraryPaths: ['/games'],
                    folderAliases: { [folderPath]: alias }
                }
            }))
        };

        const { realIpcMain, ipcRegistrar } = wrapLibTestIpc(mockIpcMain);
        controller = new LibraryIpcController({
            ipcMain: realIpcMain,
            ipcRegistrar,
            libraryState: mockLibraryState,
        } as any);

        controller.registerHandlers();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('rejects malformed or non-object payloads returning invalid-payload', async () => {
        const handler = handlers.get('library:set-folder-alias');
        expect(handler).toBeDefined();

        const malformedPayloads = [
            null,
            undefined,
            'not an object',
            123,
            [],
            {},
            { folderPath: '/games/rpg' },
            { alias: 'My Alias' },
            { folderPath: 123, alias: 'My Alias' },
            { folderPath: '/games/rpg', alias: 123 },
            { folderPath: null, alias: 'My Alias' }
        ];

        for (const payload of malformedPayloads) {
            const res = await handler!({}, payload);
            expect(res).toEqual({ ok: false, error: 'invalid-payload' });
        }

        expect(mockLibraryState.setFolderAlias).not.toHaveBeenCalled();
    });

    it('delegates valid payload to libraryState.setFolderAlias and returns result', async () => {
        const handler = handlers.get('library:set-folder-alias');
        expect(handler).toBeDefined();

        const validPayload = { folderPath: '/games/my-game', alias: 'My Game Title' };
        const result = await handler!({}, validPayload);

        expect(mockLibraryState.setFolderAlias).toHaveBeenCalledWith('/games/my-game', 'My Game Title');
        expect(result.ok).toBe(true);
        expect(result.config?.folderAliases?.['/games/my-game']).toBe('My Game Title');
    });
});

describe('LibraryIpcController - library:add-manual-game', () => {
    let handlers: Map<string, (...args: any[]) => any>;
    let mockIpcMain: any;
    let mockLibraryState: any;
    let controller: LibraryIpcController;

    beforeEach(() => {
        handlers = new Map();
        mockIpcMain = {
            handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
                handlers.set(channel, handler);
            }),
            on: vi.fn(),
        };

        mockLibraryState = {
            addManualGame: vi.fn(async (options: any) => ({
                ok: true,
                game: { gameKey: 'RPGGame', folderPath: options?.folderPath || '/games/RPGGame' }
            }))
        };

        const { realIpcMain, ipcRegistrar } = wrapLibTestIpc(mockIpcMain);
        controller = new LibraryIpcController({
            ipcMain: realIpcMain,
            ipcRegistrar,
            libraryState: mockLibraryState,
        } as any);

        controller.registerHandlers();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('registers library:add-manual-game handler on ipcMain', () => {
        expect(handlers.get('library:add-manual-game')).toBeDefined();
    });

    it('delegates valid object payload with folderPath to libraryState.addManualGame', async () => {
        const handler = handlers.get('library:add-manual-game')!;
        const result = await handler({}, { folderPath: '  /games/rpg  ' });

        expect(mockLibraryState.addManualGame).toHaveBeenCalledWith({ folderPath: '/games/rpg' });
        expect(result).toEqual({
            ok: true,
            game: { gameKey: 'RPGGame', folderPath: '/games/rpg' }
        });
    });

    it('drops untrusted keys from object payload (including targetPlatform)', async () => {
        const handler = handlers.get('library:add-manual-game')!;
        await handler({}, { folderPath: '/games/rpg', targetPlatform: 'win32', maliciousKey: 'xyz' });

        expect(mockLibraryState.addManualGame).toHaveBeenCalledWith({ folderPath: '/games/rpg' });
    });

    it('delegates valid string payload to libraryState.addManualGame', async () => {
        const handler = handlers.get('library:add-manual-game')!;
        const result = await handler({}, '  /games/rpg  ');

        expect(mockLibraryState.addManualGame).toHaveBeenCalledWith({ folderPath: '/games/rpg' });
        expect(result.ok).toBe(true);
    });

    it('sanitizes control characters and null bytes to undefined options', async () => {
        const handler = handlers.get('library:add-manual-game')!;
        const invalidPayloads = [
            '/games\0null',
            '/games\nnewline',
            '/games\rcarriage',
            { folderPath: '/games\0null' },
            { folderPath: '/games\nnewline' },
            { folderPath: '/games\rcarriage' }
        ];

        for (const payload of invalidPayloads) {
            mockLibraryState.addManualGame.mockClear();
            await handler({}, payload);
            expect(mockLibraryState.addManualGame).toHaveBeenCalledWith({});
        }
    });

    it('sanitizes prototype pollution keys to undefined options', async () => {
        const handler = handlers.get('library:add-manual-game')!;
        const protoPayloads = [
            '__proto__',
            'constructor',
            'prototype',
            { folderPath: '__proto__' },
            { folderPath: 'constructor' },
            { folderPath: 'prototype' }
        ];

        for (const payload of protoPayloads) {
            mockLibraryState.addManualGame.mockClear();
            await handler({}, payload);
            expect(mockLibraryState.addManualGame).toHaveBeenCalledWith({});
        }
    });

    it('sanitizes empty, non-string, or missing payloads to empty options', async () => {
        const handler = handlers.get('library:add-manual-game')!;
        const emptyPayloads = [
            null,
            undefined,
            '',
            '   ',
            {},
            [],
            123,
            { folderPath: '' },
            { folderPath: '   ' },
            { folderPath: 123 },
            { folderPath: null },
            { folderPath: undefined }
        ];

        for (const payload of emptyPayloads) {
            mockLibraryState.addManualGame.mockClear();
            await handler({}, payload);
            expect(mockLibraryState.addManualGame).toHaveBeenCalledWith({});
        }
    });
});

describe('LibraryIpcController - get-games secret stripping', () => {
    it('strips es3Password and iconData from emitted GameEntry payloads', async () => {
        const handlers = new Map<string, (...args: any[]) => any>();
        const mockIpcMain = {
            handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
                handlers.set(channel, handler);
            }),
            on: vi.fn(),
        };

        const sampleGames = [
            {
                gameId: 'game:unity-1',
                name: 'Unity Game',
                iconData: 'data:image/png;base64,AAA',
                es3Password: 'leaked-password',
                primaryInstance: { gameKey: 'UnityGame', name: 'Unity Game' },
                instances: [{ gameKey: 'UnityGame', name: 'Unity Game' }],
            },
        ];

        const { realIpcMain, ipcRegistrar } = wrapLibTestIpc(mockIpcMain);
        const controller = new LibraryIpcController({
            ipcMain: realIpcMain,
            ipcRegistrar,
            libraryState: {
                resolveLibraryConfig: vi.fn(async () => ({ libraryPaths: ['/games'] })),
                loadGamesForConfig: vi.fn(async () => sampleGames),
            } as any,
            playtimeSessionManager: {
                refreshSessions: vi.fn(async () => {}),
                overlayGames: vi.fn((g: any[]) => g),
            } as any,
        } as any);

        controller.registerHandlers();
        const handler = handlers.get('get-games')!;
        const result = await handler({});

        expect(result).toHaveLength(1);
        expect('iconData' in result[0]).toBe(false);
        expect('es3Password' in result[0]).toBe(false);
        expect('es3Password' in result[0].primaryInstance).toBe(false);
        expect('es3Password' in result[0].instances[0]).toBe(false);
    });
});

describe('LibraryIpcController - GameRunnerService & launch-yume hardening', () => {
    let tempDirs: string[];
    let libraryDir: string;
    let outsideDir: string;
    let inLibraryExe: string;
    let outsideExe: string;
    let fakeRunnerBin: string;
    let handlers: Map<string, (...args: any[]) => any>;
    let listeners: Map<string, (...args: any[]) => any>;
    let mockIpcMain: any;
    let mockLibraryState: any;
    let mockPlaytimeSessionManager: any;
    let controller: LibraryIpcController;

    beforeEach(async () => {
        tempDirs = [];
        const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-lib-ctrl-'));
        tempDirs.push(rootDir);
        libraryDir = path.join(rootDir, 'library');
        outsideDir = path.join(rootDir, 'outside');
        await fs.mkdir(libraryDir, { recursive: true });
        await fs.mkdir(outsideDir, { recursive: true });

        inLibraryExe = path.join(libraryDir, 'Game.exe');
        outsideExe = path.join(outsideDir, 'Evil.exe');
        fakeRunnerBin = path.join(rootDir, 'runner-bin');
        await fs.writeFile(inLibraryExe, 'MZ');
        await fs.writeFile(outsideExe, 'MZ');
        await fs.writeFile(fakeRunnerBin, '#!/bin/sh\n');

        handlers = new Map();
        listeners = new Map();
        mockIpcMain = {
            handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
                handlers.set(channel, handler);
            }),
            on: vi.fn((channel: string, listener: (...args: any[]) => any) => {
                listeners.set(channel, listener);
            }),
        };

        mockLibraryState = {
            resolveLibraryConfig: vi.fn(async () => ({
                libraryPaths: [libraryDir],
                libraryPath: libraryDir,
                maxDepth: 5,
                autoLaunch: false,
                minimizeToTray: false,
            })),
            updateLibraryConfig: vi.fn(async (updates: any) => ({
                libraryPaths: [libraryDir],
                libraryPath: libraryDir,
                maxDepth: 5,
                autoLaunch: false,
                minimizeToTray: false,
                ...updates,
            })),
            getGameRecord: vi.fn(async () => null),
        };

        mockPlaytimeSessionManager = {
            launchTrackedGame: vi.fn(async () => 'session-1'),
        };

        const { realIpcMain, ipcRegistrar } = wrapLibTestIpc(mockIpcMain, 'linux');
        controller = new LibraryIpcController({
            ipcMain: realIpcMain,
            ipcRegistrar,
            libraryState: mockLibraryState,
            playtimeSessionManager: mockPlaytimeSessionManager,
            platform: 'linux',
        } as any);

        controller.registerHandlers();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        for (const dir of tempDirs) {
            await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        }
    });

    it('does not register dead runner IPC handlers', () => {
        for (const deadChannel of [
            'get-runner-settings',
            'set-runner-settings',
            'detect-installed-runners',
        ]) {
            expect(handlers.has(deadChannel)).toBe(false);
            expect(listeners.has(deadChannel)).toBe(false);
        }
    });

    it('syncs runnerSettings on update-library-config across positive, unrelated/prototype-inherited, and own undefined reset branches', async () => {
        const updateHandler = handlers.get('update-library-config')!;
        const launchListener = listeners.get('launch-yume')!;

        mockLibraryState.getGameRecord.mockResolvedValue({
            platform: 'windows',
            exePath: inLibraryExe,
            runnerConfig: {
                customRunnerPath: fakeRunnerBin,
            },
        });

        // (1) Positive update sets proton
        await updateHandler({}, {
            runnerSettings: {
                defaultLinuxNativeMode: 'native',
                defaultWindowsExeMode: 'proton',
                defaultWinePrefix: '',
                customRunners: [],
            },
        });
        await launchListener({}, { gameKey: 'game-proton' });
        expect(mockPlaytimeSessionManager.launchTrackedGame).toHaveBeenLastCalledWith(
            'game-proton',
            path.resolve(inLibraryExe),
            expect.objectContaining({ runnerMode: 'proton', command: fakeRunnerBin })
        );

        // (2a) Unrelated config update preserves proton
        mockLibraryState.updateLibraryConfig.mockResolvedValueOnce({
            libraryPaths: [libraryDir],
            libraryPath: libraryDir,
            maxDepth: 5,
            autoLaunch: false,
            minimizeToTray: false,
        });
        await updateHandler({}, { libraryPaths: [libraryDir] });
        await launchListener({}, { gameKey: 'game-unrelated' });
        expect(mockPlaytimeSessionManager.launchTrackedGame).toHaveBeenLastCalledWith(
            'game-unrelated',
            path.resolve(inLibraryExe),
            expect.objectContaining({ runnerMode: 'proton' })
        );

        // (2b) Prototype-inherited runnerSettings (no own property) preserves proton
        const protoPayload = Object.create({ runnerSettings: undefined });
        protoPayload.maxDepth = 4;
        mockLibraryState.updateLibraryConfig.mockResolvedValueOnce({
            libraryPaths: [libraryDir],
            libraryPath: libraryDir,
            maxDepth: 4,
            autoLaunch: false,
            minimizeToTray: false,
        });
        await updateHandler({}, protoPayload);
        await launchListener({}, { gameKey: 'game-proto' });
        expect(mockPlaytimeSessionManager.launchTrackedGame).toHaveBeenLastCalledWith(
            'game-proto',
            path.resolve(inLibraryExe),
            expect.objectContaining({ runnerMode: 'proton' })
        );

        // (3) Explicit own { runnerSettings: undefined } resets to default wine
        mockLibraryState.updateLibraryConfig.mockResolvedValueOnce({
            libraryPaths: [libraryDir],
            libraryPath: libraryDir,
            maxDepth: 5,
            autoLaunch: false,
            minimizeToTray: false,
            runnerSettings: undefined,
        });
        await updateHandler({}, { runnerSettings: undefined });
        await launchListener({}, { gameKey: 'game-reset' });
        expect(mockPlaytimeSessionManager.launchTrackedGame).toHaveBeenLastCalledWith(
            'game-reset',
            path.resolve(inLibraryExe),
            expect.objectContaining({ runnerMode: 'wine' })
        );
    });

    it('hydrates persisted LibraryConfig.runnerSettings on launch-yume and forwards launchParams', async () => {
        const launchListener = listeners.get('launch-yume')!;
        mockLibraryState.resolveLibraryConfig.mockResolvedValue({
            libraryPaths: [libraryDir],
            libraryPath: libraryDir,
            maxDepth: 5,
            autoLaunch: false,
            minimizeToTray: false,
            runnerSettings: {
                defaultLinuxNativeMode: 'native',
                defaultWindowsExeMode: 'proton',
                defaultWinePrefix: path.join(libraryDir, 'proton-pfx'),
                customRunners: [],
            },
        });
        mockLibraryState.getGameRecord.mockResolvedValue({
            platform: 'windows',
            exePath: inLibraryExe,
            runnerConfig: {
                protonPath: fakeRunnerBin,
            },
        });

        await launchListener({}, { gameKey: 'hydrated-game' });

        expect(mockLibraryState.resolveLibraryConfig).toHaveBeenCalled();
        expect(mockPlaytimeSessionManager.launchTrackedGame).toHaveBeenCalledWith(
            'hydrated-game',
            path.resolve(inLibraryExe),
            expect.objectContaining({
                runnerMode: 'proton',
                targetPlatform: 'windows',
                command: fakeRunnerBin,
                env: expect.objectContaining({
                    STEAM_COMPAT_DATA_PATH: path.join(libraryDir, 'proton-pfx'),
                }),
            })
        );
    });

    it('ignores malformed launch-yume payloads and invalid gameKeys without calling getGameRecord or launchTrackedGame', async () => {
        const launchListener = listeners.get('launch-yume')!;
        const badPayloads = [null, undefined, 'string', 42, ['array']];
        for (const payload of badPayloads) {
            await launchListener({}, payload);
        }

        const badGameKeys: unknown[] = [
            '__proto__',
            'constructor',
            'prototype',
            '',
            123,
            null,
            undefined,
            'bad\0key',
            'bad\rkey',
            'bad\nkey',
        ];
        for (const gameKey of badGameKeys) {
            await launchListener({}, { gameKey, exePath: inLibraryExe });
        }

        expect(mockLibraryState.getGameRecord).not.toHaveBeenCalled();
        expect(mockPlaytimeSessionManager.launchTrackedGame).not.toHaveBeenCalled();
    });

    it('returns cleanly without warning on empty or whitespace trustedExe', async () => {
        const launchListener = listeners.get('launch-yume')!;
        const resolveSpy = vi.spyOn(GameRunnerService.prototype, 'resolveLaunch');
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        mockLibraryState.getGameRecord.mockResolvedValueOnce(null);
        await launchListener({}, { gameKey: 'empty-fallback', exePath: '' });

        mockLibraryState.getGameRecord.mockResolvedValueOnce(null);
        await launchListener({}, { gameKey: 'ws-fallback', exePath: '   ' });

        mockLibraryState.getGameRecord.mockResolvedValueOnce({
            platform: 'windows',
            exePath: '   ',
        });
        await launchListener({}, { gameKey: 'ws-record', exePath: inLibraryExe });

        expect(resolveSpy).not.toHaveBeenCalled();
        expect(mockPlaytimeSessionManager.launchTrackedGame).not.toHaveBeenCalled();
        expect(warnSpy).not.toHaveBeenCalled();
    });

    it('blocks unauthorized fallback exePath with security warning and allows valid in-library fallback', async () => {
        const launchListener = listeners.get('launch-yume')!;
        const resolveSpy = vi.spyOn(GameRunnerService.prototype, 'resolveLaunch');
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        // Outside library (real existing file)
        mockLibraryState.getGameRecord.mockResolvedValueOnce(null);
        await launchListener({}, { gameKey: 'out-of-lib', exePath: outsideExe });
        expect(warnSpy).toHaveBeenLastCalledWith(
            '[SECURITY] Blocked unauthorized launch-yume fallback path',
            { gameKey: 'out-of-lib' }
        );

        // Missing libraryPaths
        mockLibraryState.getGameRecord.mockResolvedValueOnce(null);
        mockLibraryState.resolveLibraryConfig.mockResolvedValueOnce({});
        await launchListener({}, { gameKey: 'missing-lib', exePath: inLibraryExe });
        expect(warnSpy).toHaveBeenLastCalledWith(
            '[SECURITY] Blocked unauthorized launch-yume fallback path',
            { gameKey: 'missing-lib' }
        );

        // Empty libraryPaths
        mockLibraryState.getGameRecord.mockResolvedValueOnce(null);
        mockLibraryState.resolveLibraryConfig.mockResolvedValueOnce({ libraryPaths: [] });
        await launchListener({}, { gameKey: 'empty-lib', exePath: inLibraryExe });
        expect(warnSpy).toHaveBeenLastCalledWith(
            '[SECURITY] Blocked unauthorized launch-yume fallback path',
            { gameKey: 'empty-lib' }
        );

        // Control chars in fallback path
        for (const [label, badPath] of [
            ['nul-path', `${inLibraryExe}\0bad`],
            ['cr-path', `${inLibraryExe}\rbad`],
            ['lf-path', `${inLibraryExe}\nbad`],
        ] as const) {
            mockLibraryState.getGameRecord.mockResolvedValueOnce(null);
            await launchListener({}, { gameKey: label, exePath: badPath });
            expect(warnSpy).toHaveBeenLastCalledWith(
                '[SECURITY] Blocked unauthorized launch-yume fallback path',
                { gameKey: label }
            );
        }

        expect(resolveSpy).not.toHaveBeenCalled();
        expect(mockPlaytimeSessionManager.launchTrackedGame).not.toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalledTimes(6);

        // Valid in-library fallback (real existing file) succeeds
        mockLibraryState.getGameRecord.mockResolvedValueOnce({
            platform: 'windows',
            runnerConfig: { customRunnerPath: fakeRunnerBin },
        });
        await launchListener({}, { gameKey: 'valid-fallback', exePath: inLibraryExe });
        expect(resolveSpy).toHaveBeenCalledTimes(1);
        expect(mockPlaytimeSessionManager.launchTrackedGame).toHaveBeenCalledWith(
            'valid-fallback',
            await fs.realpath(inLibraryExe),
            expect.objectContaining({ command: fakeRunnerBin })
        );
    });

    it('logs launchTrackedGame errors through sanitized host logger with errorChain', async () => {
        const launchListener = listeners.get('launch-yume')!;
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        mockLibraryState.getGameRecord.mockResolvedValue({
            platform: 'windows',
            exePath: inLibraryExe,
            runnerConfig: { customRunnerPath: fakeRunnerBin },
        });
        mockPlaytimeSessionManager.launchTrackedGame.mockRejectedValueOnce(
            new Error('Spawn C:\\Users\\Alice\\Games\\Secret.exe failed apiKey=sk-1234567890abcdef1234567890')
        );

        await launchListener({}, { gameKey: 'C:\\Users\\Alice\\Games\\Secret' });

        expect(errorSpy).toHaveBeenCalledTimes(1);
        const [msg, ctx] = errorSpy.mock.calls[0] as [string, Record<string, unknown>];
        expect(msg).toBe('[PLAYTIME][SESSIONS] failed to launch tracked game');
        expect(ctx.gameKey).toContain('<USER_DIR>');
        expect(JSON.stringify(ctx)).not.toContain('Alice');
        expect(JSON.stringify(ctx)).not.toContain('sk-1234567890abcdef1234567890');
        expect(Array.isArray(ctx.errorChain)).toBe(true);
    });

    it('rejects null/primitive payloads on rename-category, assign-game-categories, remove-game-category, and rename-game', async () => {
        for (const channel of [
            'rename-category',
            'assign-game-categories',
            'remove-game-category',
            'rename-game',
        ]) {
            const handler = handlers.get(channel)!;
            for (const bad of [null, undefined, 'str', 42, []]) {
                await expect(handler({}, bad)).rejects.toMatchObject({
                    code: 'IPC_INVALID_PAYLOAD',
                });
            }
        }
    });

    it('sanitizes user paths and redacts secrets when blocking unauthorized reveal-game and open-path', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const badPath = 'C:\\Users\\Alice\\outside\\secret.exe?api_key=leak44';
        listeners.get('reveal-game')!({}, badPath);
        listeners.get('open-path')!({}, badPath);
        await new Promise((resolve) => setTimeout(resolve, 20));

        expect(warnSpy).toHaveBeenCalledTimes(2);
        const logged = JSON.stringify(warnSpy.mock.calls);
        expect(logged).toContain('<USER_DIR>');
        expect(logged).toContain('[REDACTED]');
        expect(logged).not.toContain('Alice');
        expect(logged).not.toContain('leak44');
    });
});

