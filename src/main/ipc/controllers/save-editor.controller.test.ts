import { afterEach, describe, it, expect, vi } from 'vitest';
import * as crypto from 'node:crypto';
import * as path from 'path';
import { pathToFileURL } from 'node:url';

vi.mock('electron', () => ({
    app: undefined,
    BrowserWindow: undefined,
    dialog: undefined,
    shell: undefined,
}));

import { SaveCodecError, YumeEngine } from '@yumeshelf/engine';
import { IpcDomainError, type IpcWireResponse } from '../../../shared/ipc-error';
import { createIpcRegistrar } from '../router';
import { SaveEditorIpcController } from './save-editor.controller';
import { createSaveEditorService } from '../../save-editor/index';

function unwrapForSaveEditorLegacy(
    fn: (...args: any[]) => Promise<IpcWireResponse<unknown>>,
    allowedUrl: string
) {
    return async (event: any, ...args: any[]) => {
        const effectiveEvent =
            event && typeof event === 'object' && !('senderFrame' in event)
                ? { ...event, senderFrame: { url: allowedUrl } }
                : event;
        const res = await fn(effectiveEvent, ...args);
        if (res && typeof res === 'object' && '__yumeshelfIpc' in res) {
            if (res.__yumeshelfIpc === 'err') {
                throw new IpcDomainError(res.error);
            }
            return res.data;
        }
        return res;
    };
}

describe('SaveEditorIpcController & SaveEditorService (Manual Save Folder Selection)', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    function createIpcHarness(customOverrides: Record<string, any> = {}) {
        const handlers = new Map<string, (...args: any[]) => any>();
        const rawHandlers = new Map<string, (...args: any[]) => any>();
        const listeners = new Map<string, (...args: any[]) => any>();
        const appListeners = new Map<string, (...args: any[]) => any>();
        const defaultSaveEditorHtml =
            customOverrides.platform === 'win32'
                ? path.win32.join('D:', 'Projects', 'YumeShelf', 'dist', 'renderer', 'save-editor.html')
                : path.resolve('/Projects/YumeShelf/dist/renderer/save-editor.html');
        const resolvedPaths = customOverrides.paths ?? {
            preloadPath: 'preload.js',
            mainWindowIconPath: 'icon.png',
            saveEditorHtmlPath: defaultSaveEditorHtml,
        };
        const rawAllowedPath =
            resolvedPaths.saveEditorHtmlPath ?? resolvedPaths.indexHtmlPath ?? defaultSaveEditorHtml;
        const allowedUrl =
            customOverrides.platform === 'win32' && /^[A-Za-z]:[\\/]/.test(rawAllowedPath)
                ? 'file:///' + rawAllowedPath.replace(/\\/g, '/')
                : pathToFileURL(rawAllowedPath).href;

        const mockIpcMain: any = {
            handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
                rawHandlers.set(channel, handler);
                handlers.set(channel, unwrapForSaveEditorLegacy(handler, allowedUrl));
            }),
            on: vi.fn((channel: string, listener: (...args: any[]) => any) => {
                listeners.set(channel, (event: any, ...args: any[]) => {
                    const effectiveEvent =
                        event && typeof event === 'object' && !('senderFrame' in event)
                            ? { ...event, senderFrame: { url: allowedUrl } }
                            : event;
                    return listener(effectiveEvent, ...args);
                });
            }),
        };

        const mockApp: any = {
            on: vi.fn((event: string, listener: (...args: any[]) => any) => {
                appListeners.set(event, listener);
            }),
            emit: (event: string, ...args: any[]) => {
                appListeners.get(event)?.(...args);
            },
        };

        const mockLibraryState: any = {
            getGameRecord: vi.fn(async (key: string) => {
                if (key === 'valid-game') {
                    return { name: 'Valid Game', exePath: 'C:\\Games\\Valid\\game.exe', saveFolderOverride: undefined };
                }
                if (key === 'missing-override-game') {
                    return { name: 'Missing Game', exePath: 'C:\\Games\\Missing\\game.exe', saveFolderOverride: 'C:\\Missing\\Save' };
                }
                return null;
            }),
            setSaveFolderOverride: vi.fn(async (key: string, folder: string) => {
                if (key === 'valid-game') {
                    return { ok: true, saveFolderOverride: folder || null };
                }
                return null;
            }),
        };

        const mockSaveFolderResolver: any = {
            resolveSaveFolder: vi.fn(async (exePath: string, override?: string) => {
                if (override === 'C:\\Missing\\Save') {
                    return { path: 'C:\\Missing\\Save', engine: 'user-override', confidence: 'none', source: 'override', overrideMissing: true };
                }
                return { path: 'C:\\Games\\Valid\\savedata', engine: 'rpg-mv-mz', confidence: 'high', source: 'deterministic' };
            }),
        };

        const mockShell: any = {
            openPath: vi.fn(async (_p: string) => ''),
            openExternal: vi.fn(async (_url: string) => {}),
        };

        const mockDialog: any = {
            showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: ['C:\\Selected\\SaveFolder'] })),
            showMessageBox: vi.fn(async () => ({ response: 1 })),
        };

        const winListeners = new Map<string, (...args: any[]) => any>();
        const webContentsListeners = new Map<string, (...args: any[]) => any>();
        let windowOpenHandler: ((details: { url: string }) => any) | null = null;

        const mockWindowInstance: any = {
            id: 1,
            isDestroyed: vi.fn(() => false),
            isMinimized: vi.fn(() => false),
            restore: vi.fn(),
            focus: vi.fn(),
            destroy: vi.fn(),
            removeMenu: vi.fn(),
            setMenuBarVisibility: vi.fn(),
            loadFile: vi.fn(async () => {}),
            loadURL: vi.fn(async () => {}),
            on: vi.fn((event: string, cb: (...args: any[]) => void) => {
                winListeners.set(event, cb);
            }),
            emit: (event: string, ...args: any[]) => {
                winListeners.get(event)?.(...args);
            },
            webContents: {
                on: vi.fn((event: string, cb: (...args: any[]) => void) => {
                    webContentsListeners.set(event, cb);
                }),
                emit: (event: string, ...args: any[]) => {
                    webContentsListeners.get(event)?.(...args);
                },
                setWindowOpenHandler: vi.fn((cb: (details: { url: string }) => any) => {
                    windowOpenHandler = cb;
                }),
                getWindowOpenHandler: () => windowOpenHandler,
            },
        };

        const mockBrowserWindow: any = vi.fn(function () { return mockWindowInstance; });
        mockBrowserWindow.fromWebContents = vi.fn(() => mockWindowInstance);
        mockBrowserWindow.getFocusedWindow = vi.fn(() => mockWindowInstance);

        const options: any = {
            app: mockApp,
            ipcMain: mockIpcMain,
            libraryState: mockLibraryState,
            saveFolderResolver: mockSaveFolderResolver,
            saveEditorService: {},
            paths: resolvedPaths,
            shell: mockShell,
            dialog: mockDialog,
            browserWindow: mockBrowserWindow,
            ...customOverrides,
        };
        options.ipcRegistrar = createIpcRegistrar(mockIpcMain, {
            paths: options.paths,
            platform: options.platform ?? process.platform,
            isPackaged: true,
        });

        const controller = new SaveEditorIpcController(options);
        controller.registerHandlers();

        return {
            controller,
            handlers,
            rawHandlers,
            allowedUrl,
            listeners,
            mockApp,
            mockIpcMain,
            mockLibraryState,
            mockSaveFolderResolver,
            mockShell,
            mockDialog,
            mockBrowserWindow,
            mockWindowInstance,
        };
    }

    describe('save-folder:open', () => {
        it('returns ok: true with normalized native path on success', async () => {
            const { handlers, mockShell } = createIpcHarness();
            const handler = handlers.get('save-folder:open')!;
            expect(handler).toBeDefined();

            const res = await handler({}, 'valid-game');
            expect(res).toEqual({
                ok: true,
                path: path.normalize('C:\\Games\\Valid\\savedata'),
            });
            expect(mockShell.openPath).toHaveBeenCalledWith(path.normalize('C:\\Games\\Valid\\savedata'));
        });

        it('returns error: no-record when game record is missing or has no exePath', async () => {
            const { handlers } = createIpcHarness();
            const handler = handlers.get('save-folder:open')!;

            const resUnknown = await handler({}, 'unknown-game');
            expect(resUnknown).toEqual({ ok: false, error: 'no-record' });
        });

        it('returns error: override-missing when override is configured but missing on disk', async () => {
            const { handlers } = createIpcHarness();
            const handler = handlers.get('save-folder:open')!;

            const res = await handler({}, 'missing-override-game');
            expect(res).toEqual({ ok: false, error: 'override-missing' });
        });

        it('returns shell error message when shell.openPath fails', async () => {
            const { handlers, mockShell } = createIpcHarness();
            mockShell.openPath.mockResolvedValueOnce('Failed to open directory');
            const handler = handlers.get('save-folder:open')!;

            const res = await handler({}, 'valid-game');
            expect(res).toEqual({ ok: false, error: 'Failed to open directory' });
        });

        it('returns error: no-shell when shell or shell.openPath is missing', async () => {
            const { handlers } = createIpcHarness({ shell: {} });
            const handler = handlers.get('save-folder:open')!;

            const res = await handler({}, 'valid-game');
            expect(res).toEqual({ ok: false, error: 'no-shell' });
        });

        it('returns error: invalid-payload on prototype pollution keys or empty gameKey', async () => {
            const { handlers } = createIpcHarness();
            const handler = handlers.get('save-folder:open')!;

            for (const badKey of [
                '__proto__',
                'constructor',
                'prototype',
                '../evil',
                'a/../b',
                'a/__proto__',
                'a\\b',
                '/abs',
                'a/',
                'a//b',
                '',
                '   ',
                null,
                undefined,
                123 as any,
            ]) {
                const res = await handler({}, badKey);
                expect(res).toEqual({ ok: false, error: 'invalid-payload' });
            }
            expect(await handler({}, 'Parent/Game')).toEqual({ ok: false, error: 'no-record' });
        });
    });

    describe('save-editor:select-directory', () => {
        it('returns folderPath when user selects a directory', async () => {
            const { handlers, mockDialog } = createIpcHarness();
            const handler = handlers.get('save-editor:select-directory')!;

            const res = await handler({});
            expect(res).toEqual({ canceled: false, folderPath: 'C:\\Selected\\SaveFolder' });
            expect(mockDialog.showOpenDialog).toHaveBeenCalled();
        });

        it('returns canceled: true when user cancels dialog or no path selected', async () => {
            const { handlers, mockDialog } = createIpcHarness();
            mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
            const handler = handlers.get('save-editor:select-directory')!;

            const res = await handler({});
            expect(res).toEqual({ canceled: true, folderPath: null });
        });

        it('returns canceled: true without throwing when dialog throws or is missing', async () => {
            const { handlers, mockDialog } = createIpcHarness();
            mockDialog.showOpenDialog.mockRejectedValueOnce(new Error('Dialog crashed'));
            const handler = handlers.get('save-editor:select-directory')!;

            const res = await handler({});
            expect(res).toEqual({ canceled: true, folderPath: null });

            const { handlers: noDialogHandlers } = createIpcHarness({ dialog: null });
            const noDialogHandler = noDialogHandlers.get('save-editor:select-directory')!;
            const noDialogRes = await noDialogHandler({});
            expect(noDialogRes).toEqual({ canceled: true, folderPath: null });
        });

        it('falls back to getFocusedWindow when fromWebContents returns null, and windowless when both null', async () => {
            const focusedWin = { id: 2 };
            const mockBrowserWindow = {
                fromWebContents: vi.fn(() => null),
                getFocusedWindow: vi.fn(() => focusedWin),
            };
            const mockDialog = {
                showOpenDialog: vi.fn(async (_winOrOpts: any) => ({ canceled: false, filePaths: ['C:\\Focused\\SaveFolder'] })),
            };
            const { handlers } = createIpcHarness({ browserWindow: mockBrowserWindow, dialog: mockDialog });
            const handler = handlers.get('save-editor:select-directory')!;

            const res = await handler({});
            expect(res).toEqual({ canceled: false, folderPath: 'C:\\Focused\\SaveFolder' });
            expect(mockDialog.showOpenDialog).toHaveBeenCalledWith(focusedWin, expect.anything());

            // When both are null, it calls showOpenDialog without window parameter
            mockBrowserWindow.getFocusedWindow.mockReturnValueOnce(null as any);
            await handler({});
            expect(mockDialog.showOpenDialog).toHaveBeenCalledWith(expect.objectContaining({ properties: ['openDirectory'] }));
        });
    });

    describe('save-editor:set-save-folder-override (legacy alias removed)', () => {
        it('registers save-editor:set-save-folder-override and omits legacy set-save-folder-override alias', () => {
            const { handlers } = createIpcHarness();
            expect(handlers.has('set-save-folder-override')).toBe(false);
            expect(handlers.has('save-editor:set-save-folder-override')).toBe(true);
        });

        it('sets valid absolute folder path successfully', async () => {
            const { handlers } = createIpcHarness();
            const handler = handlers.get('save-editor:set-save-folder-override')!;

            const validAbsolute = path.resolve(process.cwd(), 'custom_save');
            const res = await handler({}, { gameKey: 'valid-game', folderPath: validAbsolute });
            expect(res).toEqual({ ok: true, saveFolderOverride: validAbsolute });
        });

        it('clears override when folderPath is empty string, whitespace, or null', async () => {
            const { handlers, mockLibraryState } = createIpcHarness();
            const handler = handlers.get('save-editor:set-save-folder-override')!;

            const resEmpty = await handler({}, { gameKey: 'valid-game', folderPath: '' });
            expect(resEmpty).toEqual({ ok: true, saveFolderOverride: null });

            const resWhitespace = await handler({}, { gameKey: 'valid-game', folderPath: '   ' });
            expect(resWhitespace).toEqual({ ok: true, saveFolderOverride: null });

            const resNull = await handler({}, { gameKey: 'valid-game', folderPath: null });
            expect(resNull).toEqual({ ok: true, saveFolderOverride: null });
            expect(mockLibraryState.setSaveFolderOverride).toHaveBeenLastCalledWith('valid-game', '');
        });

        it('sanitizes null bytes (\0 or %00) without throwing', async () => {
            const { handlers } = createIpcHarness();
            const handler = handlers.get('save-editor:set-save-folder-override')!;

            const withNullByte = path.resolve(process.cwd(), 'save\0%00folder');
            const expectedResolved = path.resolve(process.cwd(), 'savefolder');
            const res = await handler({}, { gameKey: 'valid-game', folderPath: withNullByte });
            expect(res).toEqual({ ok: true, saveFolderOverride: expectedResolved });
        });

        it('accepts Windows drive paths on all platforms without mangling', async () => {
            const { handlers } = createIpcHarness();
            const handler = handlers.get('save-editor:set-save-folder-override')!;

            const res = await handler({}, { gameKey: 'valid-game', folderPath: 'C:\\Games\\Valid\\save' });
            expect(res).toEqual({ ok: true, saveFolderOverride: 'C:\\Games\\Valid\\save' });
        });

        it('rejects prototype pollution keys in gameKey', async () => {
            const { handlers } = createIpcHarness();
            const handler = handlers.get('save-editor:set-save-folder-override')!;

            const safePath = path.resolve(process.cwd(), 'valid_save');
            for (const badKey of [
                '__proto__',
                'constructor',
                'prototype',
                '../evil',
                'a/../b',
                'a/__proto__',
                'a\\b',
                '',
                '   ',
                null,
                undefined,
            ]) {
                const res = await handler({}, { gameKey: badKey, folderPath: safePath });
                expect(res).toEqual({ ok: false, error: 'invalid-payload' });
            }
        });

        it('rejects non-string/non-null or missing folderPath with invalid-payload', async () => {
            const { handlers } = createIpcHarness();
            const handler = handlers.get('save-editor:set-save-folder-override')!;

            for (const badPath of [undefined, 123, true, {}, []]) {
                const res = await handler({}, { gameKey: 'valid-game', folderPath: badPath });
                expect(res).toEqual({ ok: false, error: 'invalid-payload' });
            }
        });

        it('rejects UNC network paths and mixed slash variants with invalid-payload', async () => {
            const { handlers } = createIpcHarness();
            const handler = handlers.get('save-editor:set-save-folder-override')!;

            const uncPaths = [
                '\\\\server\\share\\saves',
                '//server/share/saves',
                '\\/server/share/saves',
                '/\\server/share/saves',
            ];

            for (const unc of uncPaths) {
                const res = await handler({}, { gameKey: 'valid-game', folderPath: unc });
                expect(res).toEqual({ ok: false, error: 'invalid-payload' });
            }
        });

        it('rejects relative paths with invalid-payload', async () => {
            const { handlers } = createIpcHarness();
            const handler = handlers.get('save-editor:set-save-folder-override')!;

            const res = await handler({}, { gameKey: 'valid-game', folderPath: './relative/path' });
            expect(res).toEqual({ ok: false, error: 'invalid-payload' });
        });

        it('returns error: game-not-found when database record is missing', async () => {
            const { handlers } = createIpcHarness();
            const handler = handlers.get('save-editor:set-save-folder-override')!;

            const testPath = path.resolve(process.cwd(), 'valid_save');
            const res = await handler({}, { gameKey: 'nonexistent-game', folderPath: testPath });
            expect(res).toEqual({ ok: false, error: 'game-not-found' });
        });
    });

    describe('SaveEditorService.listSaveFiles shielding', () => {
        it('immediately returns [] when saveFolderResolver returns overrideMissing: true', async () => {
            const mockLibraryState = {
                getGameRecord: vi.fn(async () => ({
                    name: 'Missing Save Game',
                    exePath: 'C:\\Games\\Missing\\game.exe',
                    saveFolderOverride: 'C:\\Missing\\Save',
                })),
            };

            const mockSaveFolderResolver = {
                resolveSaveFolder: vi.fn(async () => ({
                    path: 'C:\\Missing\\Save',
                    engine: 'user-override' as const,
                    confidence: 'none' as const,
                    source: 'override' as const,
                    overrideMissing: true,
                })),
            };

            const service = createSaveEditorService({
                libraryState: mockLibraryState,
                saveFolderResolver: mockSaveFolderResolver,
            });

            const files = await service.listSaveFiles('missing-game');
            expect(files).toEqual([]);
        });
    });

    describe('save-editor:load-data and save-editor:write-data options sanitization & contracted envelopes', () => {
        it('strips legacy data/metadata envelopes from save-editor:load-data to return strictly NormalizedSaveDto and sanitizes options', async () => {
            const mockNormalizedDto = {
                gameKey: 'valid-game',
                fileName: 'saveSlot1.json',
                strategy: 'tinc-double-aes-json',
                tabs: [{ id: 'variables', label: 'Variables', count: 1 }],
                fields: [{ id: 'variables:1', tabId: 'variables', key: '1', label: 'Gold', value: 500, type: 'number' }],
            };
            const mockSaveEditorService = {
                loadSaveData: vi.fn(async (_gameKey: string, _fileName: string, _options?: Record<string, unknown>) => ({
                    ...mockNormalizedDto,
                    data: { gold: 500, _userMappings: [] },
                    metadata: { variables: ['Gold'], switches: [] },
                })),
                writeSaveData: vi.fn(async (_gameKey: string, _fileName: string, _data: unknown, _options?: Record<string, unknown>) => ({ ok: true })),
            };
            const { handlers } = createIpcHarness({ saveEditorService: mockSaveEditorService });
            const handler = handlers.get('save-editor:load-data')!;
            expect(handler).toBeDefined();

            const maliciousOptions = {
                outerKey: 'testOuterKey',
                outerIv: 'testOuterIv',
                innerKey: 'testInnerKey',
                innerIv: 'testInnerIv',
                rawPlaintextFields: ['data_custom'],
                disallowedField: 'shouldBeStripped',
                __proto__: { evil: true },
                constructor: 'corrupt',
                prototype: 'polluted',
            };

            const res = await handler(
                { sender: { isDestroyed: () => false, send: vi.fn() } },
                {
                    gameKey: 'valid-game',
                    fileName: 'saveSlot1.json',
                    earlyExit: false,
                    stalenessTimeoutMs: 5000,
                    options: maliciousOptions,
                }
            );

            expect(res).toEqual(mockNormalizedDto);
            expect('data' in res).toBe(false);
            expect('metadata' in res).toBe(false);

            expect(mockSaveEditorService.loadSaveData).toHaveBeenCalledTimes(1);
            const callArgs = mockSaveEditorService.loadSaveData.mock.calls[0];
            expect(callArgs[0]).toBe('valid-game');
            expect(callArgs[1]).toBe('saveSlot1.json');
            const passedOptions = callArgs[2] as any;
            expect(passedOptions.outerKey).toBe('testOuterKey');
            expect(passedOptions.outerIv).toBe('testOuterIv');
            expect(passedOptions.innerKey).toBe('testInnerKey');
            expect(passedOptions.innerIv).toBe('testInnerIv');
            expect(passedOptions.rawPlaintextFields).toEqual(['data_custom']);
            expect(passedOptions.earlyExit).toBe(false);
            expect(passedOptions.stalenessTimeoutMs).toBe(5000);
            expect(passedOptions.disallowedField).toBeUndefined();
            expect(passedOptions.__proto__?.evil).toBeUndefined();
            expect(passedOptions.constructor).toBe(Object);
            expect(passedOptions.prototype).toBeUndefined();
            expect(typeof passedOptions.onProgress).toBe('function');
            expect(typeof passedOptions.shouldCancel).toBe('function');
        });

        it('sanitizes options, removes prototype pollution, and forwards valid updates to writeSaveData', async () => {
            const mockSaveEditorService: any = {
                loadSaveData: vi.fn(async () => ({})),
                writeSaveData: vi.fn(async () => ({ ok: true })),
            };
            const { handlers } = createIpcHarness({ saveEditorService: mockSaveEditorService });
            const handler = handlers.get('save-editor:write-data')!;
            expect(handler).toBeDefined();

            const maliciousOptions = {
                outerKey: 'writeOuterKey',
                innerKey: 'writeInnerKey',
                injectedEvil: 'dropTable',
                __proto__: { hacked: true },
            };

            const res = await handler(
                {},
                {
                    gameKey: 'valid-game',
                    fileName: 'saveSlot1.json',
                    updates: { 'variables:1': 100 },
                    options: maliciousOptions,
                }
            );
            expect(res).toEqual({ ok: true });

            expect(mockSaveEditorService.writeSaveData).toHaveBeenCalledTimes(1);
            const [gameKey, fileName, updates, sanitizedOpts] = mockSaveEditorService.writeSaveData.mock.calls[0];
            expect(gameKey).toBe('valid-game');
            expect(fileName).toBe('saveSlot1.json');
            expect(updates).toEqual({ 'variables:1': 100 });
            expect(sanitizedOpts.outerKey).toBe('writeOuterKey');
            expect(sanitizedOpts.innerKey).toBe('writeInnerKey');
            expect(sanitizedOpts.isUpdates).toBe(true);
            expect(sanitizedOpts.injectedEvil).toBeUndefined();
            expect(sanitizedOpts.__proto__?.hacked).toBeUndefined();
        });

        it('whitelists isUpdates, createBackup, encoding, maxBufferSizeBytes, and allowLargeSaves in ALLOWED_SAVE_OPTIONS and respects autoAllowLargeSaves config', async () => {
            const mockSaveEditorService: any = {
                loadSaveData: vi.fn(async () => ({})),
                writeSaveData: vi.fn(async () => ({ ok: true })),
            };
            const { handlers, mockLibraryState } = createIpcHarness({ saveEditorService: mockSaveEditorService });
            mockLibraryState.resolveLibraryConfig = vi.fn(async () => ({ autoAllowLargeSaves: true }));
            const writeHandler = handlers.get('save-editor:write-data')!;
            const loadHandler = handlers.get('save-editor:load-data')!;

            await loadHandler({}, { gameKey: ' Parent/ Game ', fileName: 'save01.json' });
            expect(mockSaveEditorService.loadSaveData).toHaveBeenCalledWith(
                ' Parent/ Game ',
                'save01.json',
                expect.objectContaining({
                    allowLargeSaves: true,
                    maxBufferSizeBytes: Number.POSITIVE_INFINITY,
                })
            );

            await writeHandler(
                {},
                {
                    gameKey: 'valid-game',
                    fileName: 'save01.json',
                    updates: { 'variables:1': 42 },
                    options: {
                        isUpdates: true,
                        createBackup: true,
                        encoding: 'utf8',
                        maxBufferSizeBytes: 1024 * 1024,
                        allowLargeSaves: false,
                        unknownOpt: 'stripped',
                    },
                }
            );
            const [, , , sanitizedOpts] = mockSaveEditorService.writeSaveData.mock.calls[0];
            expect(sanitizedOpts.maxBufferSizeBytes).toBe(Number.POSITIVE_INFINITY);
            expect(sanitizedOpts.allowLargeSaves).toBe(true);
            expect(sanitizedOpts.unknownOpt).toBeUndefined();
        });

        it('whitelists explicit maxBufferSizeBytes when autoAllowLargeSaves is false', async () => {
            const mockSaveEditorService: any = {
                writeSaveData: vi.fn(async () => ({ ok: true })),
            };
            const { handlers } = createIpcHarness({ saveEditorService: mockSaveEditorService });
            const handler = handlers.get('save-editor:write-data')!;

            await handler(
                {},
                {
                    gameKey: 'valid-game',
                    fileName: 'save01.json',
                    updates: { 'variables:1': 42 },
                    options: {
                        isUpdates: true,
                        createBackup: true,
                        encoding: 'utf8',
                        maxBufferSizeBytes: 1024 * 1024,
                        unknownOpt: 'stripped',
                    },
                }
            );

            expect(mockSaveEditorService.writeSaveData).toHaveBeenCalledTimes(1);
            const [, , , sanitizedOpts] = mockSaveEditorService.writeSaveData.mock.calls[0];
            expect(sanitizedOpts.isUpdates).toBe(true);
            expect(sanitizedOpts.createBackup).toBe(true);
            expect(sanitizedOpts.encoding).toBe('utf8');
            expect(sanitizedOpts.maxBufferSizeBytes).toBe(1024 * 1024);
            expect(sanitizedOpts.unknownOpt).toBeUndefined();
        });

        it('strips untrusted renderer-supplied options.dialects on save-editor:load-data and save-editor:write-data', async () => {
            const mockSaveEditorService = {
                loadSaveData: vi.fn(
                    async (_gameKey: string, _fileName: string, _options?: Record<string, unknown>) => ({
                        gameKey: 'valid-game',
                        fileName: 'save01.json',
                        strategy: 'pure-json',
                        tabs: [],
                        fields: [],
                    })
                ),
                writeSaveData: vi.fn(
                    async (
                        _gameKey: string,
                        _fileName: string,
                        _updates: Record<string, unknown>,
                        _options?: Record<string, unknown>
                    ) => ({ ok: true })
                ),
            };
            const { handlers } = createIpcHarness({ saveEditorService: mockSaveEditorService });
            const untrustedDialects = [{ id: 'untrusted-renderer-dialect' }];

            await handlers.get('save-editor:load-data')!(
                {},
                { gameKey: 'valid-game', fileName: 'save01.json', options: { allowLargeSaves: false, dialects: untrustedDialects } }
            );
            expect(mockSaveEditorService.loadSaveData).toHaveBeenCalledTimes(1);
            const [, , loadOpts] = mockSaveEditorService.loadSaveData.mock.calls[0];
            expect(loadOpts).toBeDefined();
            expect(Object.hasOwn(loadOpts!, 'dialects')).toBe(false);
            expect(loadOpts!.dialects).toBeUndefined();

            const writeRes = await handlers.get('save-editor:write-data')!(
                {},
                {
                    gameKey: 'valid-game',
                    fileName: 'save01.json',
                    updates: { 'variables:1': 42 },
                    options: { isUpdates: true, createBackup: true, dialects: untrustedDialects },
                }
            );
            expect(writeRes).toEqual({ ok: true });
            expect(mockSaveEditorService.writeSaveData).toHaveBeenCalledTimes(1);
            const [, , , writeOpts] = mockSaveEditorService.writeSaveData.mock.calls[0];
            expect(writeOpts).toBeDefined();
            expect(Object.hasOwn(writeOpts!, 'dialects')).toBe(false);
            expect(writeOpts!.dialects).toBeUndefined();
        });

        it('passes real YumeEngine.extractSaveSchema Fungus field.ids through save-editor:write-data sanitization unstripped', async () => {
            const fungusPayload = {
                saveDate: '2026-04-01',
                savedVariables: [
                    {
                        flowchartName: 'Opening & Dialogue',
                        key: '.constructor',
                        variableType: 'String',
                        stringValue: 'proto-safe',
                    },
                    {
                        flowchartName: 'Opening & Dialogue',
                        key: 'Love',
                        variableType: 'Float',
                        floatValue: 1.5,
                    },
                    {
                        flowchartName: 'Chapter 1: Prologue',
                        key: 'MetHeroine',
                        variableType: 'Boolean',
                        boolValue: false,
                    },
                    {
                        flowchartName: 'Chapter 1: Prologue',
                        key: 'SpawnPos',
                        variableType: 'Vector2',
                        vector2Value: { x: 1, y: 2 },
                    },
                    {
                        flowchartName: 'メイン',
                        key: '好感度',
                        variableType: 'Integer',
                        intValue: 10,
                    },
                ],
                extraVariables: [
                    {
                        flowchartName: 'Main',
                        key: 'BonusFlag',
                        variableType: 'Boolean',
                        boolValue: true,
                    },
                ],
            };

            const dto = YumeEngine.extractSaveSchema('pure-json', fungusPayload, {
                gameKey: 'valid-game',
                fileName: 'fungus-save.json',
            });

            const tabIds = dto.tabs.map((t) => t.id);
            expect(tabIds).toContain('flow_Opening_20_26_20Dialogue');
            expect(tabIds).toContain('flow_Chapter_201_3A_20Prologue');
            expect(tabIds).toContain('flow__E3_83_A1_E3_82_A4_E3_83_B3');
            expect(tabIds).toContain('flow_extraVariables-Main');

            const tabLabelById = new Map(dto.tabs.map((t) => [t.id, t.label]));
            expect(tabLabelById.get('flow_Opening_20_26_20Dialogue')).toBe('Opening & Dialogue');
            expect(tabLabelById.get('flow_Chapter_201_3A_20Prologue')).toBe('Chapter 1: Prologue');
            expect(tabLabelById.get('flow__E3_83_A1_E3_82_A4_E3_83_B3')).toBe('メイン');
            expect(tabLabelById.get('flow_extraVariables-Main')).toBe('extraVariables / Main');

            const expectedFieldCount = 8;
            expect(dto.fields).toHaveLength(expectedFieldCount);
            expect(
                dto.fields.some(
                    (f) => f.tabId === 'flow_Opening_20_26_20Dialogue' && f.label === '.constructor'
                )
            ).toBe(true);

            const updates: Record<string, string | number | boolean> = {};
            for (const field of dto.fields) {
                if (field.type === 'boolean') {
                    updates[field.id] = !Boolean(field.value);
                } else if (field.type === 'number') {
                    updates[field.id] = Number(field.value) + 1;
                } else {
                    updates[field.id] = `${String(field.value)}_edited`;
                }
            }

            const mockSaveEditorService = {
                writeSaveData: vi.fn(
                    async (
                        _gameKey: string,
                        _fileName: string,
                        _updates: Record<string, unknown>,
                        _options?: Record<string, unknown>
                    ) => ({ ok: true })
                ),
            };
            const { handlers } = createIpcHarness({ saveEditorService: mockSaveEditorService });
            const writeHandler = handlers.get('save-editor:write-data')!;

            const res = await writeHandler(
                {},
                {
                    gameKey: 'valid-game',
                    fileName: 'fungus-save.json',
                    updates,
                    options: { isUpdates: true, createBackup: true },
                }
            );

            expect(res).toEqual({ ok: true });
            expect(mockSaveEditorService.writeSaveData).toHaveBeenCalledTimes(1);
            const [forwardedGameKey, forwardedFileName, forwardedUpdates] =
                mockSaveEditorService.writeSaveData.mock.calls[0];
            expect(forwardedGameKey).toBe('valid-game');
            expect(forwardedFileName).toBe('fungus-save.json');
            expect(Object.getPrototypeOf(forwardedUpdates)).toBeNull();
            expect(Object.keys(forwardedUpdates)).toHaveLength(expectedFieldCount);
            expect(forwardedUpdates).toEqual(updates);
        });
    });

    describe('Channel-differentiated ingress validation, dual-envelope bridge, and error sanitization', () => {
        const BAD_FILENAMES = [
            '__proto__',
            'constructor',
            'prototype',
            '../evil.json',
            'sub/save.json',
            'sub\\save.json',
            'CON',
            'PRN.txt',
            'AUX',
            'NUL',
            'COM1',
            'LPT9.sav',
            'save.json:ads',
            'save\x00.json',
            'save\x07.json',
            'save.json.',
            'save.json ',
            '',
        ];

        it('save-editor:load-data throws invalid-payload on malformed gameKey or unsafe fileName and sanitizes service errors', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            try {
                const mockSaveEditorService = {
                    loadSaveData: vi.fn(async () => {
                        const err = new Error('ENOENT: C:\\Users\\John Doe\\AppData\\Local\\Saves\\save01.json missing');
                        err.stack = 'Error: ENOENT\n    at C:\\Users\\John Doe\\app\\main.js:10:5';
                        throw err;
                    }),
                };
                const { handlers } = createIpcHarness({ saveEditorService: mockSaveEditorService });
                const handler = handlers.get('save-editor:load-data')!;

                for (const badKey of [
                    '',
                    '  ',
                    '__proto__',
                    'constructor',
                    'prototype',
                    '../evil',
                    'a/../b',
                    './a',
                    '/abs',
                    'a/',
                    'a//b',
                    'a\\b',
                    'a/__proto__',
                    'a/constructor',
                    'a\0b',
                    null,
                ]) {
                    await expect(handler({}, { gameKey: badKey, fileName: 'save01.json' })).rejects.toThrow('invalid-payload');
                }
                for (const badFile of BAD_FILENAMES) {
                    await expect(handler({}, { gameKey: 'valid-game', fileName: badFile })).rejects.toThrow('invalid-payload');
                }
                expect(mockSaveEditorService.loadSaveData).not.toHaveBeenCalled();

                await expect(handler({}, { gameKey: 'Parent/Game', fileName: 'save01.json' })).rejects.toSatisfy((e: Error) => {
                    expect(e.message).not.toContain('John Doe');
                    expect(e.message).toContain('<USER_DIR>');
                    return true;
                });

                await expect(handler({}, { gameKey: 'valid-game', fileName: 'save01.json' })).rejects.toSatisfy((e: Error) => {
                    expect(e.message).not.toContain('John Doe');
                    expect(e.message).toContain('<USER_DIR>');
                    return true;
                });
                expect(errSpy).toHaveBeenCalledWith(
                    '[IPC][save-editor:load-data] Failed to load save file:',
                    expect.objectContaining({
                        gameKey: 'valid-game',
                        fileName: 'save01.json',
                        error: expect.not.stringContaining('John Doe'),
                        stack: expect.not.stringContaining('John Doe'),
                    })
                );
            } finally {
                warnSpy.mockRestore();
                errSpy.mockRestore();
            }
        });

        it('save-editor:list-files throws invalid-payload on malformed gameKey and sanitizes service errors', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            try {
                const mockSaveEditorService = {
                    listSaveFiles: vi.fn(async () => {
                        throw new Error('EACCES: C:\\Users\\John Doe\\AppData\\Roaming\\Saves denied');
                    }),
                };
                const { handlers } = createIpcHarness({ saveEditorService: mockSaveEditorService });
                const handler = handlers.get('save-editor:list-files')!;

                for (const badKey of [
                    '',
                    '  ',
                    '__proto__',
                    'constructor',
                    'prototype',
                    '../evil',
                    'a/../b',
                    './a',
                    '/abs',
                    'a/',
                    'a//b',
                    'a\\b',
                    'a/__proto__',
                    'a/constructor',
                    'a\0b',
                    null,
                    123,
                ]) {
                    await expect(handler({}, badKey)).rejects.toThrow('invalid-payload');
                }
                expect(mockSaveEditorService.listSaveFiles).not.toHaveBeenCalled();

                await expect(handler({}, 'Parent/Game')).rejects.toSatisfy((e: Error) => {
                    expect(e.message).not.toContain('John Doe');
                    expect(e.message).toContain('<USER_DIR>');
                    return true;
                });

                await expect(handler({}, 'valid-game')).rejects.toSatisfy((e: Error) => {
                    expect(e.message).not.toContain('John Doe');
                    expect(e.message).toContain('<USER_DIR>');
                    return true;
                });
                expect(errSpy).toHaveBeenCalledWith(
                    '[IPC][save-editor:list-files] Failed to list save files:',
                    expect.objectContaining({
                        error: expect.not.stringContaining('John Doe'),
                    })
                );
            } finally {
                warnSpy.mockRestore();
                errSpy.mockRestore();
            }
        });

        it('save-editor:cancel-load resolves { cancelled: false } on malformed parameters', async () => {
            const { handlers } = createIpcHarness();
            const handler = handlers.get('save-editor:cancel-load')!;

            expect(await handler({}, null)).toEqual({ cancelled: false });
            expect(await handler({}, { gameKey: '__proto__', fileName: 'save01.json' })).toEqual({ cancelled: false });
            expect(await handler({}, { gameKey: 'valid-game', fileName: '../evil.json' })).toEqual({ cancelled: false });
            expect(await handler({}, { gameKey: 'valid-game', fileName: 'save01.json' })).toEqual({ cancelled: false });
        });

        it('save-editor:rename-file and save-editor:delete-file validate filenames/gameKey and sanitize rethrown errors', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            try {
                const mockSaveEditorService = {
                    renameSaveFile: vi.fn(async () => {
                        throw new Error('EBUSY: C:\\Users\\John Doe\\Saves\\old.json locked');
                    }),
                    deleteSaveFile: vi.fn(async () => {
                        throw new Error('EPERM: C:\\Users\\John Doe\\Saves\\del.json denied');
                    }),
                };
                const { rawHandlers, allowedUrl } = createIpcHarness({ saveEditorService: mockSaveEditorService });
                const renameHandler = rawHandlers.get('save-editor:rename-file')!;
                const deleteHandler = rawHandlers.get('save-editor:delete-file')!;
                const evt = { senderFrame: { url: allowedUrl } };

                for (const badFile of BAD_FILENAMES) {
                    expect(await renameHandler(evt, { gameKey: 'valid-game', oldFileName: badFile, newFileName: 'ok.json' })).toEqual({
                        __yumeshelfIpc: 'ok',
                        data: { ok: false, error: 'invalid-payload' },
                    });
                    expect(await renameHandler(evt, { gameKey: 'valid-game', oldFileName: 'ok.json', newFileName: badFile })).toEqual({
                        __yumeshelfIpc: 'ok',
                        data: { ok: false, error: 'invalid-payload' },
                    });
                    expect(await deleteHandler(evt, { gameKey: 'valid-game', fileName: badFile })).toEqual({
                        __yumeshelfIpc: 'ok',
                        data: { ok: false, error: 'invalid-payload' },
                    });
                }
                for (const badKey of ['../evil', 'a/../b', 'a/__proto__', 'a\\b', '/abs', 'a/', 'a//b']) {
                    expect(await renameHandler(evt, { gameKey: badKey, oldFileName: 'ok.json', newFileName: 'ok2.json' })).toEqual({
                        __yumeshelfIpc: 'ok',
                        data: { ok: false, error: 'invalid-payload' },
                    });
                    expect(await deleteHandler(evt, { gameKey: badKey, fileName: 'ok.json' })).toEqual({
                        __yumeshelfIpc: 'ok',
                        data: { ok: false, error: 'invalid-payload' },
                    });
                }
                expect(mockSaveEditorService.renameSaveFile).not.toHaveBeenCalled();
                expect(mockSaveEditorService.deleteSaveFile).not.toHaveBeenCalled();

                const renameParentRes = await renameHandler(evt, {
                    gameKey: 'Parent/Game',
                    oldFileName: 'old.json',
                    newFileName: 'new.json',
                });
                expect(renameParentRes.__yumeshelfIpc).toBe('ok');
                expect(renameParentRes.data.ok).toBe(false);
                expect(renameParentRes.data.error).not.toContain('John Doe');
                expect(renameParentRes.data.error).toContain('<USER_DIR>');

                const renameRes = await renameHandler(evt, {
                    gameKey: 'valid-game',
                    oldFileName: 'old.json',
                    newFileName: 'new.json',
                });
                expect(renameRes.__yumeshelfIpc).toBe('ok');
                expect(renameRes.data.ok).toBe(false);
                expect(renameRes.data.error).not.toContain('John Doe');
                expect(renameRes.data.error).toContain('<USER_DIR>');

                const deleteRes = await deleteHandler(evt, { gameKey: 'valid-game', fileName: 'del.json' });
                expect(deleteRes.__yumeshelfIpc).toBe('ok');
                expect(deleteRes.data.ok).toBe(false);
                expect(deleteRes.data.error).not.toContain('John Doe');
                expect(deleteRes.data.error).toContain('<USER_DIR>');
            } finally {
                warnSpy.mockRestore();
                errSpy.mockRestore();
            }
        });

        it('decommissions dead IPC channel save-editor:update-mapping', () => {
            const { handlers } = createIpcHarness();
            expect(handlers.has('save-editor:update-mapping')).toBe(false);
        });

        it('save-editor:write-data enforces mandatory updates, rejects legacy data-only payloads, path traversal, and prototype pollution with { ok: false, error: "invalid-payload" }', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            try {
                const mockSaveEditorService = {
                    writeSaveData: vi.fn(async () => ({ ok: true })),
                };
                const { handlers } = createIpcHarness({ saveEditorService: mockSaveEditorService });
                const handler = handlers.get('save-editor:write-data')!;

                // Missing updates or malformed root payload
                expect(await handler({}, { gameKey: 'valid-game', fileName: 'save01.json' })).toEqual({
                    ok: false,
                    error: 'invalid-payload',
                });
                expect(await handler({}, null)).toEqual({ ok: false, error: 'invalid-payload' });
                expect(await handler({}, [])).toEqual({ ok: false, error: 'invalid-payload' });

                // Legacy data-only payloads must resolve { ok: false, error: 'invalid-payload' }
                expect(
                    await handler({}, { gameKey: 'valid-game', fileName: 'save01.json', data: { gold: 5 } })
                ).toEqual({ ok: false, error: 'invalid-payload' });
                expect(
                    await handler(
                        {},
                        { gameKey: 'valid-game', fileName: 'save01.json', data: { gold: 5 }, options: { isUpdates: true } }
                    )
                ).toEqual({ ok: false, error: 'invalid-payload' });

                // Path traversal & prototype pollution identifiers in gameKey / fileName
                for (const badKey of [
                    '',
                    '  ',
                    '__proto__',
                    'constructor',
                    'prototype',
                    '../evil',
                    'a/../b',
                    './a',
                    '/abs',
                    'a/',
                    'a//b',
                    'a\\b',
                    'a/__proto__',
                    'a/constructor',
                    'a\0b',
                    null,
                ]) {
                    expect(
                        await handler({}, { gameKey: badKey, fileName: 'save01.json', updates: { 'variables:1': 5 } })
                    ).toEqual({ ok: false, error: 'invalid-payload' });
                }

                // Nested relative gameKeys must be accepted by write-data
                expect(
                    await handler({}, { gameKey: 'Parent/Game', fileName: 'save01.json', updates: { 'variables:1': 5 } })
                ).toEqual({ ok: true });
                expect(mockSaveEditorService.writeSaveData).toHaveBeenCalledWith(
                    'Parent/Game',
                    'save01.json',
                    { 'variables:1': 5 },
                    { isUpdates: true }
                );
                mockSaveEditorService.writeSaveData.mockClear();
                for (const badFile of BAD_FILENAMES) {
                    expect(
                        await handler({}, { gameKey: 'valid-game', fileName: badFile, updates: { 'variables:1': 5 } })
                    ).toEqual({ ok: false, error: 'invalid-payload' });
                }

                // Invalid updates type (null, array, primitive)
                for (const badUpdates of [null, [], 'str', 123, true]) {
                    expect(
                        await handler({}, { gameKey: 'valid-game', fileName: 'save01.json', updates: badUpdates })
                    ).toEqual({ ok: false, error: 'invalid-payload' });
                }

                // Envelope/option mismatch
                expect(
                    await handler(
                        {},
                        { gameKey: 'valid-game', fileName: 'save01.json', updates: { 'variables:1': 5 }, options: { isUpdates: false } }
                    )
                ).toEqual({ ok: false, error: 'invalid-payload' });
                expect(mockSaveEditorService.writeSaveData).not.toHaveBeenCalled();

                // Truly empty updates -> safe no-op { ok: true } without calling service
                expect(await handler({}, { gameKey: 'valid-game', fileName: 'save01.json', updates: {} })).toEqual({ ok: true });
                expect(mockSaveEditorService.writeSaveData).not.toHaveBeenCalled();

                // Non-empty updates where all keys are stripped -> { ok: false, error: 'invalid-payload' }
                const allBadUpdates = JSON.parse(
                    '{"__proto__:1":1,"constructor:1":2,"prototype:1":3,"variables:__proto__":4,"variables:a.prototype.b":5,"variables:constructor":6,"badkey":7,"variables:nan":null,"variables:obj":{}}'
                );
                delete allBadUpdates['variables:nan'];
                allBadUpdates['variables:nan'] = Number.NaN;
                expect(
                    await handler({}, { gameKey: 'valid-game', fileName: 'save01.json', updates: allBadUpdates })
                ).toEqual({ ok: false, error: 'invalid-payload' });
                expect(mockSaveEditorService.writeSaveData).not.toHaveBeenCalled();

                // Mixed valid + dangerous/malformed updates -> rejected atomically
                const mixedUpdates = JSON.parse(
                    '{"__proto__:x":1,"variables:a.__proto__.b":2,"variables:1":99,"switches:2":true,"strings:3":"hero","flags:4":null,"bad:arr":[1]}'
                );
                expect(
                    await handler({}, { gameKey: 'valid-game', fileName: 'save01.json', updates: mixedUpdates })
                ).toEqual({ ok: false, error: 'invalid-payload' });
                expect(mockSaveEditorService.writeSaveData).not.toHaveBeenCalled();

                // Mixed valid + non-scalar value -> rejected atomically
                expect(
                    await handler({}, { gameKey: 'valid-game', fileName: 'save01.json', updates: { 'variables:1': 99, 'bad:arr': [1] } })
                ).toEqual({ ok: false, error: 'invalid-payload' });
                expect(mockSaveEditorService.writeSaveData).not.toHaveBeenCalled();

                // Control chars in tabId or fieldKey -> rejected atomically
                for (const ch of ['\0', '\r', '\n', '\t', '\x01', '\x1f', '\x7f']) {
                    expect(
                        await handler({}, {
                            gameKey: 'valid-game',
                            fileName: 'save01.json',
                            updates: { 'variables:1': 1, [`tab${ch}:hp`]: 2 },
                        })
                    ).toEqual({ ok: false, error: 'invalid-payload' });
                    expect(
                        await handler({}, {
                            gameKey: 'valid-game',
                            fileName: 'save01.json',
                            updates: { 'variables:1': 1, [`variables:hp${ch}`]: 2 },
                        })
                    ).toEqual({ ok: false, error: 'invalid-payload' });
                }
                expect(mockSaveEditorService.writeSaveData).not.toHaveBeenCalled();

                // Valid batch including percent-encoded/punctuated tabIds -> null-prototype dict forwarded
                const validUpdates = {
                    'variables:1': 99,
                    'switches:2': true,
                    'strings:3': 'hero',
                    'flags:4': null,
                    'flow_Main%20Story%3A1:Love': 10,
                    'sheet_(prologue)!:hp': 50,
                };
                expect(
                    await handler({}, { gameKey: 'valid-game', fileName: 'save01.json', updates: validUpdates })
                ).toEqual({ ok: true });
                expect(mockSaveEditorService.writeSaveData).toHaveBeenCalledTimes(1);
                const [, , forwardedUpdates, forwardedOpts] = mockSaveEditorService.writeSaveData.mock.calls[0] as any[];
                expect(Object.getPrototypeOf(forwardedUpdates)).toBeNull();
                expect(forwardedUpdates).toEqual(validUpdates);
                expect(forwardedOpts.isUpdates).toBe(true);
            } finally {
                warnSpy.mockRestore();
            }
        });

        it('save-editor:write-data preserves EBUSY code and sanitizes paths on updates failure', async () => {
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            try {
                const busyErr: any = new Error('EBUSY: resource busy, open C:\\Users\\John Doe\\Saves\\save01.json');
                busyErr.code = 'EBUSY';
                busyErr.stack = 'Error: EBUSY\n    at C:\\Users\\John Doe\\app\\fs.js:1:1';

                const mockSaveEditorService = {
                    writeSaveData: vi.fn(async () => {
                        throw busyErr;
                    }),
                };
                const { handlers } = createIpcHarness({ saveEditorService: mockSaveEditorService });
                const handler = handlers.get('save-editor:write-data')!;

                const res = await handler(
                    {},
                    { gameKey: 'valid-game', fileName: 'save01.json', updates: { 'variables:1': 10 } }
                );
                expect(res.ok).toBe(false);
                expect(res.code).toBe('EBUSY');
                expect(res.error).not.toContain('John Doe');
                expect(res.error).toContain('<USER_DIR>');
                expect(errSpy).toHaveBeenCalledWith(
                    '[IPC][save-editor:write-data] Write save data failed:',
                    expect.objectContaining({
                        code: 'EBUSY',
                        error: expect.not.stringContaining('John Doe'),
                        stack: expect.not.stringContaining('John Doe'),
                    })
                );
            } finally {
                errSpy.mockRestore();
                warnSpy.mockRestore();
            }
        });

    });


    describe('save-editor:export-json', () => {
        it('opens save dialog in the active save folder and writes exported JSON content', async () => {
            const handlers = new Map<string, (...args: any[]) => any>();
            const exportHtmlPath = path.resolve('/Projects/YumeShelf/dist/renderer/save-editor.html');
            const exportAllowedUrl = pathToFileURL(exportHtmlPath).href;
            const ipcMain = {
                handle: vi.fn((ch: string, fn: any) =>
                    handlers.set(ch, unwrapForSaveEditorLegacy(fn, exportAllowedUrl))
                ),
                on: vi.fn(),
            } as any;
            const saveDir = path.join('C:', 'Games', 'Sample', 'Save');
            const targetOut = path.join(saveDir, 'slot1.sav.fields.json');
            const showSaveDialog = vi.fn(async () => ({ canceled: false, filePath: targetOut }));
            const writeFile = vi.fn(async () => undefined);
            const ipcRegistrar = createIpcRegistrar(ipcMain, {
                paths: { saveEditorHtmlPath: exportHtmlPath } as any,
                platform: process.platform,
                isPackaged: true,
            });

            const controller = new SaveEditorIpcController({
                app: { getPath: vi.fn(() => '/mock-userData') } as any,
                ipcMain,
                ipcRegistrar,
                dialog: { showSaveDialog } as any,
                libraryState: {
                    getGameRecord: vi.fn(async () => ({
                        name: 'Sample',
                        engine: 'Unity',
                        exePath: path.join('C:', 'Games', 'Sample', 'Game.exe'),
                    })),
                } as any,
                saveFolderResolver: {
                    resolveSaveFolder: vi.fn(async () => ({ path: saveDir, engine: 'unity' })),
                } as any,
                fsPromises: { writeFile } as any,
                appUpdateServices: {} as any,
                categoryState: {} as any,
            } as any);
            controller.registerHandlers();

            const handler = handlers.get('save-editor:export-json')!;
            expect(await handler({}, { gameKey: '../bad', defaultFileName: 'a.json', content: '{}' })).toEqual({
                ok: false,
                canceled: false,
                error: 'invalid-payload',
            });

            const res = await handler({}, {
                gameKey: 'sample',
                defaultFileName: 'slot1.sav.fields.json',
                content: '{"fields":[]}',
            });
            expect(showSaveDialog).toHaveBeenCalledWith(
                expect.objectContaining({
                    defaultPath: path.join(saveDir, 'slot1.sav.fields.json'),
                    filters: [{ name: 'JSON', extensions: ['json'] }],
                })
            );
            expect(writeFile).toHaveBeenCalledWith(targetOut, '{"fields":[]}', 'utf8');
            expect(res.ok).toBe(true);
            expect(res.canceled).toBe(false);
        });
        it('parents the save dialog via getWindow(gameKey) and ignores destroyed windows', async () => {
            const liveWin = { isDestroyed: vi.fn(() => false) };
            const destroyedWin = { isDestroyed: vi.fn(() => true) };
            const focusedWin = { isDestroyed: vi.fn(() => false), id: 'focused' };
            const showSaveDialog = vi.fn(async () => ({ canceled: true, filePath: '' }));
            const getWindow = vi.fn((key: string) =>
                key === 'live-game'
                    ? (liveWin as unknown as Electron.BrowserWindow)
                    : (destroyedWin as unknown as Electron.BrowserWindow)
            );
            const { handlers } = createIpcHarness({
                dialog: { showSaveDialog },
                browserWindow: {
                    fromWebContents: vi.fn(() => null),
                    getFocusedWindow: vi.fn(() => focusedWin),
                },
                getWindow,
            });
            const handler = handlers.get('save-editor:export-json')!;

            await handler({}, { gameKey: 'live-game', defaultFileName: 'out.json', content: '{}' });
            expect(getWindow).toHaveBeenCalledWith('live-game');
            expect(showSaveDialog).toHaveBeenLastCalledWith(
                liveWin,
                expect.objectContaining({ defaultPath: expect.any(String) })
            );

            await handler({}, { gameKey: 'destroyed-game', defaultFileName: 'out.json', content: '{}' });
            expect(getWindow).toHaveBeenCalledWith('destroyed-game');
            expect(showSaveDialog).toHaveBeenLastCalledWith(
                focusedWin,
                expect.objectContaining({ defaultPath: expect.any(String) })
            );
        });
    });

    describe('save-editor:load-data before-quit abort', () => {
        it('aborts active save loads on app before-quit', async () => {
            let capturedSignal: AbortSignal | undefined;
            let capturedShouldCancel: (() => boolean) | undefined;
            const loadSaveData = vi.fn(
                async (_g: string, _f: string, opts: { signal: AbortSignal; shouldCancel: () => boolean }) => {
                    capturedSignal = opts.signal;
                    capturedShouldCancel = opts.shouldCancel;
                    return await new Promise<never>((_resolve, reject) => {
                        opts.signal.addEventListener(
                            'abort',
                            () => reject(new DOMException('Aborted', 'AbortError')),
                            { once: true }
                        );
                    });
                }
            );
            const { handlers, mockApp } = createIpcHarness({ saveEditorService: { loadSaveData } });
            const loadPromise = handlers.get('save-editor:load-data')!(
                { sender: { isDestroyed: () => false, send: vi.fn() } },
                { gameKey: 'valid-game', fileName: 'slot1.json' }
            );
            await vi.waitFor(() => expect(capturedSignal).toBeDefined());
            expect(capturedSignal!.aborted).toBe(false);
            expect(capturedShouldCancel!()).toBe(false);

            mockApp.emit('before-quit');
            expect(capturedSignal!.aborted).toBe(true);
            expect(capturedShouldCancel!()).toBe(true);
            await expect(loadPromise).rejects.toMatchObject({ name: 'AbortError' });
        });
    });

    describe('wrapped game engineExePath resolution in IPC handlers', () => {
        it('passes record.engineExePath when present and falls back to record.exePath otherwise', async () => {
            const mockLibraryState: any = {
                getGameRecord: vi.fn(async (key: string) => {
                    if (key === 'wrapped') {
                        return {
                            name: 'Wrapped',
                            exePath: 'C:\\Games\\Wrapped\\start.exe',
                            engineExePath: 'C:\\Games\\Wrapped\\sub\\RPG_RT.EXE',
                            saveFolderOverride: undefined,
                        };
                    }
                    return {
                        name: 'Plain',
                        exePath: 'C:\\Games\\Plain\\Game.exe',
                        saveFolderOverride: undefined,
                    };
                }),
            };
            const mockSaveFolderResolver: any = {
                resolveSaveFolder: vi.fn(async (exePath: string) => ({
                    path: path.join(path.dirname(exePath), 'save'),
                    engine: 'rpg-2000',
                    confidence: 'high',
                    source: 'deterministic',
                })),
            };
            const mockDialog: any = {
                showSaveDialog: vi.fn(async () => ({ canceled: true, filePath: '' })),
            };
            const mockShell: any = {
                openPath: vi.fn(async () => ''),
            };

            const { handlers } = createIpcHarness({
                libraryState: mockLibraryState,
                saveFolderResolver: mockSaveFolderResolver,
                dialog: mockDialog,
                shell: mockShell,
            });

            await handlers.get('get-save-folder')!({}, 'wrapped');
            await handlers.get('get-save-folder')!({}, 'plain');
            await handlers.get('save-editor:export-json')!({}, { gameKey: 'wrapped', defaultFileName: 'out.json', content: '{}' });
            await handlers.get('save-editor:export-json')!({}, { gameKey: 'plain', defaultFileName: 'out.json', content: '{}' });
            await handlers.get('save-folder:open')!({}, 'wrapped');
            await handlers.get('save-folder:open')!({}, 'plain');

            expect(mockSaveFolderResolver.resolveSaveFolder.mock.calls.map((c: any[]) => c[0])).toEqual([
                'C:\\Games\\Wrapped\\sub\\RPG_RT.EXE',
                'C:\\Games\\Plain\\Game.exe',
                'C:\\Games\\Wrapped\\sub\\RPG_RT.EXE',
                'C:\\Games\\Plain\\Game.exe',
                'C:\\Games\\Wrapped\\sub\\RPG_RT.EXE',
                'C:\\Games\\Plain\\Game.exe',
            ]);
        });
    });

    describe('outcome-DTO and handler secret redaction', () => {
        it('redacts header-style secrets and user paths across outcome-DTO handlers, list-files, and load-data', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            try {
                const secret = 'Authorization: Bearer outcome-secret-77';
                const rawErr = new Error(`boom at C:\\Users\\alice\\save.json ${secret}`, {
                    cause: new Error(`inner /home/alice/x api_key=inner-secret-88`),
                });

                const { rawHandlers, allowedUrl } = createIpcHarness({
                    dialog: {
                        showOpenDialog: vi.fn(async () => {
                            throw rawErr;
                        }),
                        showSaveDialog: vi.fn(async () => {
                            throw rawErr;
                        }),
                    },
                    shell: {
                        openPath: vi.fn(async () => `shell failed ${secret} C:\\Users\\alice\\dir`),
                    },
                    libraryState: {
                        getGameRecord: vi.fn(async () => {
                            throw rawErr;
                        }),
                        setSaveFolderOverride: vi.fn(async () => {
                            throw rawErr;
                        }),
                        resolveLibraryConfig: vi.fn(async () => ({})),
                    },
                    saveEditorService: {
                        listSaveFiles: vi.fn(async () => {
                            throw rawErr;
                        }),
                        loadSaveData: vi.fn(async () => {
                            throw rawErr;
                        }),
                        writeSaveData: vi.fn(async () => {
                            const busy = Object.assign(new Error(rawErr.message, { cause: rawErr.cause }), { code: 'EBUSY' });
                            throw busy;
                        }),
                        clearEs3Password: vi.fn(async () => {
                            throw rawErr;
                        }),
                    },
                });
                const evt = { senderFrame: { url: allowedUrl } };

                const resSelect = await rawHandlers.get('save-editor:select-directory')!(evt);
                expect(resSelect).toEqual({ __yumeshelfIpc: 'ok', data: { canceled: true, folderPath: null } });

                const resOpen = await rawHandlers.get('save-folder:open')!(evt, 'g1');
                expect(resOpen.__yumeshelfIpc).toBe('ok');
                expect(resOpen.data.ok).toBe(false);
                expect(resOpen.data.error).toContain('[REDACTED]');
                expect(resOpen.data.error).toContain('<USER_DIR>');

                const resOverride = await rawHandlers.get('save-editor:set-save-folder-override')!(evt, {
                    gameKey: 'g1',
                    folderPath: 'C:\\Saves',
                });
                expect(resOverride.__yumeshelfIpc).toBe('ok');
                expect(resOverride.data.ok).toBe(false);
                expect(resOverride.data.error).toContain('[REDACTED]');
                expect(JSON.stringify(warnSpy.mock.calls)).toContain('[IPC][save-editor:set-save-folder-override]');

                const resExport = await rawHandlers.get('save-editor:export-json')!(evt, {
                    gameKey: 'g1',
                    defaultFileName: 'out.json',
                    content: '{}',
                });
                expect(resExport.__yumeshelfIpc).toBe('ok');
                expect(resExport.data.ok).toBe(false);
                expect(resExport.data.error).toContain('[REDACTED]');

                const resWrite = await rawHandlers.get('save-editor:write-data')!(evt, {
                    gameKey: 'g1',
                    fileName: 'slot1.json',
                    updates: { 'variables:gold': 1 },
                });
                expect(resWrite.__yumeshelfIpc).toBe('ok');
                expect(resWrite.data).toMatchObject({ ok: false, code: 'EBUSY' });
                expect(resWrite.data.error).toContain('[REDACTED]');

                const resClearEs3 = await rawHandlers.get('save-editor:clear-es3-password')!(evt, 'g1');
                expect(resClearEs3.data.error).toContain('[REDACTED]');

                await rawHandlers.get('save-editor:list-files')!(evt, 'g1');
                await rawHandlers.get('save-editor:load-data')!(evt, { gameKey: 'g1', fileName: 'slot1.json' });

                const allLogs = JSON.stringify([...warnSpy.mock.calls, ...errSpy.mock.calls]);
                expect(allLogs).toContain('[REDACTED]');
                expect(allLogs).toContain('<USER_DIR>');
                expect(allLogs).not.toContain('outcome-secret-77');
                expect(allLogs).not.toContain('inner-secret-88');
                expect(allLogs).not.toContain('alice');
            } finally {
                warnSpy.mockRestore();
                errSpy.mockRestore();
            }
        });

        it('save-editor:load-tab validates tabId ingress, strips slotDescriptors and maxNodeVisits, forwards autoAllowLargeSaves, and before-quit evicts all caches', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            try {
                const loadSaveTab = vi.fn(async (_g: string, _f: string, tabId: string, _opts?: Record<string, unknown>) => ({
                    gameKey: 'g1',
                    fileName: 'slot1.json',
                    tabId,
                    fields: [],
                    count: 0,
                }));
                const evictCachedSave = vi.fn();
                const { handlers, mockApp } = createIpcHarness({
                    libraryState: {
                        resolveLibraryConfig: vi.fn(async () => ({ autoAllowLargeSaves: true })),
                    },
                    saveEditorService: {
                        loadSaveTab,
                        evictCachedSave,
                    },
                });
                const handler = handlers.get('save-editor:load-tab')!;

                for (const badTabId of [
                    '',
                    'bad:colon',
                    'bad space',
                    '../etc',
                    '__proto__',
                    'constructor',
                    'prototype',
                    '$type',
                    '_userMappings',
                    null,
                    123,
                ]) {
                    await expect(
                        handler({}, { gameKey: 'g1', fileName: 'slot1.json', tabId: badTabId })
                    ).rejects.toThrow('invalid-payload');
                }
                expect(loadSaveTab).not.toHaveBeenCalled();

                const res = await handler(
                    {},
                    {
                        gameKey: 'g1',
                        fileName: 'slot1.json',
                        tabId: 'slot_save_1',
                        options: {
                            slotDescriptors: new Map([['forged', { rootKey: 'x', index: 0 }]]),
                            maxNodeVisits: 999_999_999,
                            allowLargeSaves: false,
                        },
                    }
                );
                expect(res).toEqual({
                    gameKey: 'g1',
                    fileName: 'slot1.json',
                    tabId: 'slot_save_1',
                    fields: [],
                    count: 0,
                });
                expect(loadSaveTab).toHaveBeenCalledTimes(1);
                const forwardedOpts = loadSaveTab.mock.calls[0][3] as Record<string, unknown>;
                expect(forwardedOpts.slotDescriptors).toBeUndefined();
                expect(forwardedOpts.maxNodeVisits).toBeUndefined();
                expect(forwardedOpts.allowLargeSaves).toBe(true);

                // before-quit evicts all caches with zero arguments
                mockApp.emit('before-quit');
                expect(evictCachedSave).toHaveBeenCalledTimes(1);
                expect(evictCachedSave).toHaveBeenCalledWith();

                // Throwing evictCachedSave on before-quit is caught and logged sanitized
                evictCachedSave.mockImplementationOnce(() => {
                    throw new Error('quit evict failed C:\\Users\\alice\\x');
                });
                expect(() => mockApp.emit('before-quit')).not.toThrow();
                expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('alice');
            } finally {
                warnSpy.mockRestore();
                errSpy.mockRestore();
            }
        });
    });
});
