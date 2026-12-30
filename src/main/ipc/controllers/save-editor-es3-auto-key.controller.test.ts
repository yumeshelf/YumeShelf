    import { describe, it, expect, vi } from 'vitest';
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

    describe('SaveEditorIpcController & SaveEditorService (Unity ES3 Auto-Key Resolution)', () => {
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

    describe('Unity ES3 Auto-Key Resolution, Verify-Before-Commit & IPC Hardening', () => {
        function encodeUnityString(str: string): Buffer {
            const strBuf = Buffer.from(str, 'utf8');
            const padLen = (4 - (strBuf.length % 4)) % 4;
            const out = Buffer.alloc(4 + strBuf.length + padLen);
            out.writeUInt32LE(strBuf.length, 0);
            strBuf.copy(out, 4);
            return out;
        }

        function buildSyntheticEs3Assets(strings: string[], prefixPaddingBytes = 32): Buffer {
            const header = Buffer.alloc(20);
            header.writeUInt32BE(64, 0);
            header.writeUInt32BE(256, 4);
            header.writeUInt32BE(21, 8);
            header.writeUInt32BE(20 + prefixPaddingBytes, 12);
            const pad = Buffer.alloc(prefixPaddingBytes);
            const parts: Buffer[] = [header, pad, encodeUnityString('ES3Defaults')];
            for (const s of strings) {
                parts.push(encodeUnityString(s));
            }
            return Buffer.concat(parts);
        }

        function createMemoryFsPromises(initialFiles: Record<string, Buffer> = {}, initialMtimes: Record<string, number> = {}) {
            const files = new Map<string, Buffer>();
            const mtimes = new Map<string, number>();
            const errors = new Map<string, NodeJS.ErrnoException>();

            const norm = (p: string) => path.normalize(p.replaceAll('\\', '/'));
            for (const [k, v] of Object.entries(initialFiles)) {
                files.set(norm(k), Buffer.from(v));
                mtimes.set(norm(k), initialMtimes[k] ?? 1000);
            }

            const makeEnoent = (p: string) => {
                const err = new Error(`ENOENT: no such file or directory, open '${p}'`) as NodeJS.ErrnoException;
                err.code = 'ENOENT';
                return err;
            };

            const stat = vi.fn(async (p: string) => {
                const np = norm(p);
                if (errors.has(np)) throw errors.get(np)!;
                const buf = files.get(np);
                if (buf) {
                    return {
                        isFile: () => true,
                        isDirectory: () => false,
                        size: buf.length,
                        mtimeMs: mtimes.get(np) ?? 1000,
                    };
                }
                const prefix = np.endsWith(path.sep) ? np : np + path.sep;
                for (const key of files.keys()) {
                    if (key.startsWith(prefix)) {
                        return {
                            isFile: () => false,
                            isDirectory: () => true,
                            size: 0,
                            mtimeMs: 1000,
                        };
                    }
                }
                throw makeEnoent(p);
            });

            const access = vi.fn(async (p: string) => {
                await stat(p);
            });

            const readFile = vi.fn(async (p: string, encoding?: BufferEncoding) => {
                const np = norm(p);
                if (errors.has(np)) throw errors.get(np)!;
                const buf = files.get(np);
                if (!buf) throw makeEnoent(p);
                return encoding ? buf.toString(encoding) : Buffer.from(buf);
            });

            const readdir = vi.fn(async (dirPath: string, opts?: { withFileTypes?: boolean }) => {
                const nd = norm(dirPath);
                const prefix = nd.endsWith(path.sep) ? nd : nd + path.sep;
                const names = new Set<string>();
                for (const k of files.keys()) {
                    if (k.startsWith(prefix)) {
                        const rest = k.slice(prefix.length);
                        const firstSeg = rest.split(path.sep)[0];
                        if (firstSeg) names.add(firstSeg);
                    }
                }
                const arr = Array.from(names);
                if (opts?.withFileTypes) {
                    return arr.map((name) => ({
                        name,
                        isFile: () => files.has(path.join(nd, name)),
                        isSymbolicLink: () => false,
                        isDirectory: () => !files.has(path.join(nd, name)),
                    }));
                }
                return arr;
            });

            const open = vi.fn(async (p: string, mode = 'r') => {
                const np = norm(p);
                if (errors.has(np)) throw errors.get(np)!;
                if (mode === 'w') {
                    let written = Buffer.alloc(0);
                    return {
                        writeFile: vi.fn(async (data: Buffer | string) => {
                            written = Buffer.isBuffer(data) ? Buffer.from(data) : Buffer.from(data, 'utf8');
                            files.set(np, written);
                            mtimes.set(np, Date.now());
                        }),
                        sync: vi.fn(async () => {}),
                        close: vi.fn(async () => {}),
                    };
                }
                const buf = files.get(np);
                if (!buf) throw makeEnoent(p);
                return {
                    read: vi.fn(async (arg0: Buffer | number, offsetOrLen?: number, length?: number, position?: number) => {
                        if (Buffer.isBuffer(arg0)) {
                            const off = offsetOrLen ?? 0;
                            const len = length ?? arg0.length;
                            const pos = position ?? 0;
                            const slice = buf.subarray(pos, pos + len);
                            slice.copy(arg0, off);
                            return { bytesRead: slice.length, buffer: arg0 };
                        }
                        const pos = arg0;
                        const len = offsetOrLen ?? buf.length;
                        return Buffer.from(buf.subarray(pos, pos + len));
                    }),
                    readFile: vi.fn(async (opts?: { encoding?: BufferEncoding }) =>
                        opts?.encoding ? buf.toString(opts.encoding) : Buffer.from(buf)
                    ),
                    close: vi.fn(async () => {}),
                };
            });

            const mkdir = vi.fn(async () => undefined);
            const copyFile = vi.fn(async (src: string, dest: string) => {
                const buf = files.get(norm(src));
                if (!buf) throw makeEnoent(src);
                files.set(norm(dest), Buffer.from(buf));
                mtimes.set(norm(dest), mtimes.get(norm(src)) ?? 1000);
            });
            const rename = vi.fn(async (src: string, dest: string) => {
                const ns = norm(src);
                const nd = norm(dest);
                const buf = files.get(ns);
                if (!buf) throw makeEnoent(src);
                files.set(nd, buf);
                mtimes.set(nd, mtimes.get(ns) ?? 1000);
                files.delete(ns);
                mtimes.delete(ns);
            });
            const unlink = vi.fn(async (p: string) => {
                files.delete(norm(p));
                mtimes.delete(norm(p));
            });

            return {
                files,
                mtimes,
                errors,
                fsPromises: { stat, access, readFile, readdir, open, mkdir, copyFile, rename, unlink } as any,
            };
        }

        async function makeEncryptedEs3Save(password: string, gold = 500): Promise<Buffer> {
            const payload = Buffer.from(JSON.stringify({ gold: { __type: 'int', value: gold } }), 'utf8');
            const iv = crypto.randomBytes(16);
            const key = crypto.pbkdf2Sync(Buffer.from(password, 'utf8'), iv, 100, 16, 'sha1');
            const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
            return Buffer.concat([iv, cipher.update(payload), cipher.final()]);
        }

        it('auto-extracts ES3 password without persisting manual key, and invalidates cache when exePath mtimeMs changes on load and write', async () => {
            const gameDir = 'C:/Users/Alice/Games/UnityAuto';
            const exePath = path.join(gameDir, 'Game.exe');
            const assetsPath = path.join(gameDir, 'Game_Data', 'resources.assets');
            const saveDir = path.join(gameDir, 'Saves');
            const savePath = path.join(saveDir, 'slot1.es3');

            const keyV1 = 'auto-secret-v1';
            const keyV2 = 'auto-secret-v2';
            const mem = createMemoryFsPromises({
                [exePath]: Buffer.from('MZ'),
                [assetsPath]: buildSyntheticEs3Assets([keyV1]),
                [savePath]: await makeEncryptedEs3Save(keyV1, 100),
            }, { [exePath]: 1000 });

            let storedManualKey: string | undefined;
            const libraryState = {
                getGameRecord: vi.fn(async () => ({
                    name: 'Unity Auto',
                    engine: 'Unity',
                    exePath,
                    es3Password: storedManualKey,
                })),
                setGameEs3Password: vi.fn(async (_k: string, pw: string | null) => {
                    storedManualKey = pw ?? undefined;
                    return { ok: true, hasEs3Password: Boolean(storedManualKey) };
                }),
            };
            const saveFolderResolver = {
                resolveSaveFolder: vi.fn(async () => ({
                    path: saveDir,
                    engine: 'unity',
                    confidence: 'high',
                    source: 'deterministic',
                })),
            };

            const service = createSaveEditorService({
                libraryState,
                saveFolderResolver,
                fsPromises: mem.fsPromises,
            });

            const loaded1 = await service.loadSaveData('unity-auto', 'slot1.es3');
            expect((loaded1.data as { gold: { value: number } }).gold.value).toBe(100);
            expect(libraryState.setGameEs3Password).not.toHaveBeenCalled();

            // Simulate game update: exe mtime changes + assets & save re-keyed to keyV2
            mem.mtimes.set(path.normalize(exePath), 2000);
            mem.files.set(path.normalize(assetsPath), buildSyntheticEs3Assets([keyV2]));
            mem.files.set(path.normalize(savePath), await makeEncryptedEs3Save(keyV2, 250));

            const loaded2 = await service.loadSaveData('unity-auto', 'slot1.es3');
            expect((loaded2.data as { gold: { value: number } }).gold.value).toBe(250);
            expect(libraryState.setGameEs3Password).not.toHaveBeenCalled();

            // Now change exe mtime again between loadSaveData and surgical writeSaveData
            mem.mtimes.set(path.normalize(exePath), 3000);
            const keyV3 = 'auto-secret-v3';
            mem.files.set(path.normalize(assetsPath), buildSyntheticEs3Assets([keyV3]));
            mem.files.set(path.normalize(savePath), await makeEncryptedEs3Save(keyV3, 300));

            mem.fsPromises.readFile.mockClear();
            const writeRes = await service.writeSaveData('unity-auto', 'slot1.es3', { 'variables:gold': 999 });
            expect(writeRes.ok).toBe(true);
            const saveReadCalls = mem.fsPromises.readFile.mock.calls.filter(
                ([p]: [string]) => path.normalize(p) === path.normalize(savePath)
            );
            expect(saveReadCalls).toHaveLength(1);

            const reDecoded = await YumeEngine.decodeSaveFile('unity-es3', mem.files.get(path.normalize(savePath))!, {
                fileName: 'slot1.es3',
                options: { password: keyV3 },
            });
            expect(reDecoded.gold.value).toBe(999);
        });

        it('enforces ES3_KEY_REQUIRED vs ES3_KEY_INVALID precedence with SaveCodecError cause and verify-before-commit', async () => {
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            try {
                const gameDir = 'C:/Users/Alice/Games/UnityPrecedence';
                const exePath = path.join(gameDir, 'Game.exe');
                const saveDir = path.join(gameDir, 'Saves');
                const savePath = path.join(saveDir, 'slot1.es3');
                const realKey = 'real-il2cpp-key-99';

                const mem = createMemoryFsPromises({
                    [exePath]: Buffer.from('MZ'),
                    [savePath]: await makeEncryptedEs3Save(realKey, 777),
                });

                let storedManualKey: string | undefined;
                const libraryState = {
                    getGameRecord: vi.fn(async () => ({
                        name: 'Unity Precedence',
                        engine: 'Unity',
                        exePath,
                        es3Password: storedManualKey,
                    })),
                    setGameEs3Password: vi.fn(async (_k: string, pw: string | null) => {
                        storedManualKey = pw ?? undefined;
                        return { ok: true, hasEs3Password: Boolean(storedManualKey) };
                    }),
                };
                const saveFolderResolver = {
                    resolveSaveFolder: vi.fn(async () => ({
                        path: saveDir,
                        engine: 'unity',
                        confidence: 'high',
                        source: 'deterministic',
                    })),
                };

                const service = createSaveEditorService({
                    libraryState,
                    saveFolderResolver,
                    fsPromises: mem.fsPromises,
                });

                // (a) Initial load with no manual key -> SaveCodecError('ES3_KEY_REQUIRED')
                let errRequired: unknown;
                try {
                    await service.loadSaveData('unity-prec', 'slot1.es3');
                } catch (e) {
                    errRequired = e;
                }
                expect(errRequired).toBeInstanceOf(SaveCodecError);
                expect((errRequired as SaveCodecError).code).toBe('ES3_KEY_REQUIRED');

                // (b) Explicit empty string '' or wrong password -> SaveCodecError('ES3_KEY_INVALID') without persisting
                let errEmpty: unknown;
                try {
                    await service.loadSaveData('unity-prec', 'slot1.es3', { password: '' });
                } catch (e) {
                    errEmpty = e;
                }
                expect(errEmpty).toBeInstanceOf(SaveCodecError);
                expect((errEmpty as SaveCodecError).code).toBe('ES3_KEY_INVALID');
                expect(libraryState.setGameEs3Password).not.toHaveBeenCalled();

                // Stale persisted manual key -> SaveCodecError('ES3_KEY_INVALID'), and bad explicit key must not overwrite it
                storedManualKey = 'stale-manual-key';
                let errStale: unknown;
                try {
                    await service.loadSaveData('unity-prec', 'slot1.es3');
                } catch (e) {
                    errStale = e;
                }
                expect(errStale).toBeInstanceOf(SaveCodecError);
                expect((errStale as SaveCodecError).code).toBe('ES3_KEY_INVALID');

                await expect(
                    service.loadSaveData('unity-prec', 'slot1.es3', { password: 'wrong-explicit-key' })
                ).rejects.toMatchObject({ name: 'SaveCodecError', code: 'ES3_KEY_INVALID' });
                expect(libraryState.setGameEs3Password).not.toHaveBeenCalled();
                expect(storedManualKey).toBe('stale-manual-key');

                // Valid explicit key -> verify-before-commit persists key
                const unlocked = await service.loadSaveData('unity-prec', 'slot1.es3', { password: realKey });
                expect((unlocked.data as { gold: { value: number } }).gold.value).toBe(777);
                expect(libraryState.setGameEs3Password).toHaveBeenCalledWith('unity-prec', realKey);
                expect(storedManualKey).toBe(realKey);

                // Ensure causeChain logged and no plaintext password in console.error
                const loggedJson = JSON.stringify(errSpy.mock.calls);
                expect(loggedJson).toContain('causeChain');
                expect(loggedJson).toContain('SaveCodecError');
                expect(loggedJson).not.toContain('wrong-explicit-key');
                expect(loggedJson).not.toContain('stale-manual-key');
                expect(loggedJson).not.toContain(realKey);
            } finally {
                errSpy.mockRestore();
            }
        });

        it('resolves paths.engine === unity when record.engine === Unity and saveFolderOverride is set across list, load, and rename', async () => {
            const gameDir = 'C:/Games/UnityOverride';
            const exePath = path.join(gameDir, 'Game.exe');
            const overrideDir = 'D:\\CustomSaves\\UnitySlot';
            const slotPath = path.join(overrideDir, 'GameSaveSlot_0');
            const es3Buf = await YumeEngine.encodeSaveFile(
                'unity-es3',
                { gold: { __type: 'int', value: 42 } },
                { fileName: 'GameSaveSlot_0' }
            );

            const mem = createMemoryFsPromises({
                [exePath]: Buffer.from('MZ'),
                [slotPath]: es3Buf,
            });

            const service = createSaveEditorService({
                libraryState: {
                    getGameRecord: vi.fn(async () => ({
                        name: 'Unity Override',
                        engine: 'Unity',
                        exePath,
                        saveFolderOverride: overrideDir,
                    })),
                },
                saveFolderResolver: {
                    resolveSaveFolder: vi.fn(async () => ({
                        path: overrideDir,
                        engine: 'user-override',
                        confidence: 'high',
                        source: 'override',
                    })),
                },
                fsPromises: mem.fsPromises,
            });

            const listed = await service.listSaveFiles('unity-override');
            expect(listed).toEqual(['GameSaveSlot_0']);

            const loaded = await service.loadSaveData('unity-override', 'GameSaveSlot_0');
            expect(loaded.strategy).toBe('unity-es3');
            expect((loaded.data as { gold: { value: number } }).gold.value).toBe(42);

            const renamed = await service.renameSaveFile('unity-override', 'GameSaveSlot_0', 'GameSaveSlot_1');
            expect(renamed).toEqual({ ok: true, renamed: true, fileName: 'GameSaveSlot_1' });
        });

        it('strips options.password at IPC and service writeSaveData (object and positional) and preserves string password on load-data', async () => {
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            try {
                const loadCalls: any[] = [];
                const writeCalls: any[] = [];
                const mockSvc = {
                    loadSaveData: vi.fn(async (g: string, f: string, o: any) => {
                        loadCalls.push({ g, f, o });
                        return { gameKey: g, fileName: f, strategy: 'unity-es3', tabs: [], fields: [] };
                    }),
                    writeSaveData: vi.fn(async (g: string, f: string, u: any, o: any) => {
                        writeCalls.push({ g, f, u, o });
                        return { ok: true };
                    }),
                    clearEs3Password: vi.fn(async () => ({ ok: true })),
                };
                const { handlers } = createIpcHarness({ saveEditorService: mockSvc });

                // load-data preserves string password (including '') and strips non-string
                await handlers.get('save-editor:load-data')!({}, {
                    gameKey: 'g1',
                    fileName: 'slot1.es3',
                    options: { password: '' },
                });
                expect(loadCalls[0].o.password).toBe('');

                await handlers.get('save-editor:load-data')!({}, {
                    gameKey: 'g1',
                    fileName: 'slot1.es3',
                    options: { password: 123 },
                });
                expect('password' in loadCalls[1].o).toBe(false);

                await handlers.get('save-editor:load-data')!({}, {
                    gameKey: 'g1',
                    fileName: 'slot1.es3',
                    options: { password: {} },
                });
                expect('password' in loadCalls[2].o).toBe(false);

                // write-data strips password at IPC
                await handlers.get('save-editor:write-data')!({}, {
                    gameKey: 'g1',
                    fileName: 'slot1.es3',
                    updates: { 'variables:gold': 10 },
                    options: { password: 'attacker-password' },
                });
                expect('password' in writeCalls[0].o).toBe(false);

                // Direct service writeSaveData ignores injected options.password in both signatures
                const gameDir = 'C:/Games/WriteStrip';
                const exePath = path.join(gameDir, 'Game.exe');
                const saveDir = path.join(gameDir, 'Saves');
                const savePath = path.join(saveDir, 'slot1.es3');
                const trueKey = 'main-resolved-key';
                const mem = createMemoryFsPromises({
                    [exePath]: Buffer.from('MZ'),
                    [savePath]: await makeEncryptedEs3Save(trueKey, 10),
                }, { [exePath]: 1000 });

                const service = createSaveEditorService({
                    libraryState: {
                        getGameRecord: vi.fn(async () => ({
                            name: 'WriteStrip',
                            engine: 'Unity',
                            exePath,
                            es3Password: trueKey,
                        })),
                    },
                    saveFolderResolver: {
                        resolveSaveFolder: vi.fn(async () => ({
                            path: saveDir,
                            engine: 'unity',
                            confidence: 'high',
                            source: 'deterministic',
                        })),
                    },
                    fsPromises: mem.fsPromises,
                });

                const resPos = await service.writeSaveData(
                    'write-strip',
                    'slot1.es3',
                    { 'variables:gold': 55 },
                    { password: 'injected-wrong-password' } as unknown as Parameters<typeof service.writeSaveData>[3]
                );
                expect(resPos.ok).toBe(true);

                const resObj = await service.writeSaveData({
                    gameKey: 'write-strip',
                    fileName: 'slot1.es3',
                    updates: { 'variables:gold': 88 },
                    options: { password: 'injected-wrong-password' } as unknown as Parameters<typeof service.writeSaveData>[3],
                });
                expect(resObj.ok).toBe(true);

                const decodedAfter = await YumeEngine.decodeSaveFile('unity-es3', mem.files.get(path.normalize(savePath))!, {
                    fileName: 'slot1.es3',
                    options: { password: trueKey },
                });
                expect(decodedAfter.gold.value).toBe(88);
                const loggedErrors = JSON.stringify(errSpy.mock.calls);
                expect(loggedErrors).not.toContain('attacker-password');
                expect(loggedErrors).not.toContain('injected-wrong-password');
            } finally {
                errSpy.mockRestore();
            }
        });

        it('validates and clears ES3 passwords via save-editor:clear-es3-password and service.clearEs3Password', async () => {
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            try {
                const clearMock = vi.fn(async () => ({ ok: true }));
                const { handlers } = createIpcHarness({
                    saveEditorService: { clearEs3Password: clearMock },
                });
                const clearHandler = handlers.get('save-editor:clear-es3-password')!;

                expect(await clearHandler({}, '../evil')).toEqual({ ok: false, error: 'invalid-payload' });
                expect(await clearHandler({}, '')).toEqual({ ok: false, error: 'invalid-payload' });
                expect(clearMock).not.toHaveBeenCalled();

                expect(await clearHandler({}, 'valid-game')).toEqual({ ok: true });
                expect(clearMock).toHaveBeenCalledWith('valid-game');

                clearMock.mockRejectedValueOnce(new Error('DB write failed at C:\\Users\\Alice\\db.json'));
                const failRes = await clearHandler({}, 'valid-game');
                expect(failRes.ok).toBe(false);
                expect(failRes.error).not.toContain('Alice');
                expect(errSpy).toHaveBeenCalled();

                // Direct service test: populates autoKeyCache, clears via clearEs3Password, and verifies re-extraction fails
                const gameDir = 'C:/Users/Alice/Games/ClearCache';
                const exePath = path.join(gameDir, 'Game.exe');
                const assetsPath = path.join(gameDir, 'Game_Data', 'resources.assets');
                const saveDir = path.join(gameDir, 'Saves');
                const savePath = path.join(saveDir, 'slot1.es3');
                const autoKey = 'cached-auto-key-77';

                const mem = createMemoryFsPromises({
                    [exePath]: Buffer.from('MZ'),
                    [assetsPath]: buildSyntheticEs3Assets([autoKey]),
                    [savePath]: await makeEncryptedEs3Save(autoKey, 123),
                }, { [exePath]: 5000 });

                const libraryState = {
                    getGameRecord: vi.fn(async () => ({
                        name: 'ClearCache',
                        engine: 'Unity',
                        exePath,
                    })),
                    setGameEs3Password: vi.fn(async () => ({ ok: true, hasEs3Password: false })),
                };
                const service = createSaveEditorService({
                    libraryState,
                    saveFolderResolver: {
                        resolveSaveFolder: vi.fn(async () => ({
                            path: saveDir,
                            engine: 'unity',
                            confidence: 'high',
                            source: 'deterministic',
                        })),
                    },
                    fsPromises: mem.fsPromises,
                });

                const firstLoad = await service.loadSaveData('clear-cache', 'slot1.es3');
                expect((firstLoad.data as { gold: { value: number } }).gold.value).toBe(123);

                await service.clearEs3Password('clear-cache');
                expect(libraryState.setGameEs3Password).toHaveBeenCalledWith('clear-cache', null);

                // Remove resources.assets so re-extraction cannot find autoKey
                mem.files.delete(path.normalize(assetsPath));
                await expect(service.loadSaveData('clear-cache', 'slot1.es3')).rejects.toMatchObject({
                    name: 'SaveCodecError',
                    code: 'ES3_KEY_REQUIRED',
                });
            } finally {
                errSpy.mockRestore();
            }
        });

        it('logs sanitized EPERM extractor warnings, suppresses secrets across console and ring buffer, and handles ENOENT stat, single-read fallback, stale manual write, and deterministic shouldCancel', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            try {
                const gameDir = 'C:/Users/Alice/Games/EdgeCases';
                const exePath = path.join(gameDir, 'Game.exe');
                const assetsPath = path.join(gameDir, 'Game_Data', 'resources.assets');
                const saveDir = path.join(gameDir, 'Saves');
                const savePath = path.join(saveDir, 'slot1.es3');
                const cand1 = 'wrong-cand-1';
                const cand2 = 'winning-cand-2';

                const mem = createMemoryFsPromises({
                    [exePath]: Buffer.from('MZ'),
                    [assetsPath]: buildSyntheticEs3Assets([cand1, cand2]),
                    [savePath]: await makeEncryptedEs3Save(cand2, 50),
                }, { [exePath]: 1000 });

                // 1) EPERM on resources.assets -> console.warn receives sanitized [es3-key-extractor] warning
                const epermErr = new Error('EPERM: operation not permitted') as NodeJS.ErrnoException;
                epermErr.code = 'EPERM';
                mem.errors.set(path.normalize(assetsPath), epermErr);

                let storedManual: string | undefined = 'stale-manual-secret';
                const libraryState = {
                    getGameRecord: vi.fn(async () => ({
                        name: 'EdgeCases',
                        engine: 'Unity',
                        exePath,
                        es3Password: storedManual,
                    })),
                    setGameEs3Password: vi.fn(async () => ({ ok: true, hasEs3Password: false })),
                };
                const service = createSaveEditorService({
                    libraryState,
                    saveFolderResolver: {
                        resolveSaveFolder: vi.fn(async () => ({
                            path: saveDir,
                            engine: 'unity',
                            confidence: 'high',
                            source: 'deterministic',
                        })),
                    },
                    fsPromises: mem.fsPromises,
                });

                await expect(service.loadSaveData('edge', 'slot1.es3')).rejects.toMatchObject({
                    name: 'SaveCodecError',
                    code: 'ES3_KEY_INVALID',
                });
                const warnCallsJson = JSON.stringify(warnSpy.mock.calls);
                expect(warnCallsJson).toContain('[es3-key-extractor]');
                expect(warnCallsJson).toContain('EPERM');
                expect(warnCallsJson).not.toContain('Alice');
                expect(warnCallsJson).not.toContain('stale-manual-secret');

                // 2) Restore resources.assets -> single readFile on loadSaveData across multiple candidates, and subsequent writeSaveData succeeds using auto key
                mem.errors.delete(path.normalize(assetsPath));
                mem.fsPromises.readFile.mockClear();

                const loaded = await service.loadSaveData('edge', 'slot1.es3');
                expect((loaded.data as { gold: { value: number } }).gold.value).toBe(50);
                expect(
                    mem.fsPromises.readFile.mock.calls.filter(([p]: [string]) => path.normalize(p) === path.normalize(savePath))
                ).toHaveLength(1);

                const writeAfterStale = await service.writeSaveData('edge', 'slot1.es3', { 'variables:gold': 75 });
                expect(writeAfterStale.ok).toBe(true);

                // 3) Fresh service with stale manual key + surgical writeSaveData falling back across multiple candidates -> single readFile on savePath
                const service2 = createSaveEditorService({
                    libraryState,
                    saveFolderResolver: {
                        resolveSaveFolder: vi.fn(async () => ({
                            path: saveDir,
                            engine: 'unity',
                            confidence: 'high',
                            source: 'deterministic',
                        })),
                    },
                    fsPromises: mem.fsPromises,
                });
                mem.fsPromises.readFile.mockClear();
                const surgicalRes = await service2.writeSaveData('edge', 'slot1.es3', { 'variables:gold': 90 });
                expect(surgicalRes.ok).toBe(true);
                expect(
                    mem.fsPromises.readFile.mock.calls.filter(([p]: [string]) => path.normalize(p) === path.normalize(savePath))
                ).toHaveLength(1);

                // 4) Missing exePath (ENOENT on stat) still decodes with Stage 3 default key ('password')
                const missingExe = 'C:/Users/Alice/Missing/Game.exe';
                const stage3SavePath = path.join(saveDir, 'stage3.es3');
                mem.files.set(path.normalize(stage3SavePath), await makeEncryptedEs3Save('password', 33));
                const stage3Service = createSaveEditorService({
                    libraryState: {
                        getGameRecord: vi.fn(async () => ({
                            name: 'MissingExe',
                            engine: 'Unity',
                            exePath: missingExe,
                        })),
                    },
                    saveFolderResolver: {
                        resolveSaveFolder: vi.fn(async () => ({
                            path: saveDir,
                            engine: 'unity',
                            confidence: 'high',
                            source: 'deterministic',
                        })),
                    },
                    fsPromises: mem.fsPromises,
                });
                const stage3Loaded = await stage3Service.loadSaveData('missing-exe', 'stage3.es3');
                expect((stage3Loaded.data as { gold: { value: number } }).gold.value).toBe(33);

                // 5) Deterministic shouldCancel during candidate fallback -> rejects with AbortError, does not populate autoKeyCache or persist
                let cancelFlag = false;
                const origOpen = mem.fsPromises.open.getMockImplementation();
                mem.fsPromises.open.mockImplementation(async (targetPath: string, flags?: string) => {
                    if (path.normalize(targetPath) === path.normalize(assetsPath)) {
                        cancelFlag = true;
                    }
                    return origOpen ? origOpen(targetPath, flags) : undefined;
                });
                const cancelService = createSaveEditorService({
                    libraryState: {
                        getGameRecord: vi.fn(async () => ({
                            name: 'CancelTest',
                            engine: 'Unity',
                            exePath,
                        })),
                        setGameEs3Password: vi.fn(),
                    },
                    saveFolderResolver: {
                        resolveSaveFolder: vi.fn(async () => ({
                            path: saveDir,
                            engine: 'unity',
                            confidence: 'high',
                            source: 'deterministic',
                        })),
                    },
                    fsPromises: mem.fsPromises,
                });
                await expect(
                    cancelService.loadSaveData('cancel-test', 'slot1.es3', { shouldCancel: () => cancelFlag })
                ).rejects.toMatchObject({ name: 'AbortError' });
                if (origOpen) {
                    mem.fsPromises.open.mockImplementation(origOpen);
                }

                // 6) Zero plaintext password substrings in console.error and console.warn on IPC failures
                const { rawHandlers, allowedUrl } = createIpcHarness({
                    saveEditorService: {
                        loadSaveData: vi.fn(async () => {
                            throw new SaveCodecError('Invalid ES3 password', 'ES3_KEY_INVALID');
                        }),
                        writeSaveData: vi.fn(async () => {
                            throw new Error('Write failed');
                        }),
                    },
                });
                await expect(
                    rawHandlers.get('save-editor:load-data')!({ senderFrame: { url: allowedUrl } }, {
                        gameKey: 'g1',
                        fileName: 'slot1.es3',
                        options: { password: 'ultra-secret-password' },
                    })
                ).resolves.toMatchObject({
                    __yumeshelfIpc: 'err',
                    error: { code: 'ES3_KEY_INVALID', domain: 'engine' },
                });
                await rawHandlers.get('save-editor:write-data')!({ senderFrame: { url: allowedUrl } }, {
                    gameKey: 'g1',
                    fileName: 'slot1.es3',
                    updates: { 'variables:gold': 1 },
                    options: { password: 'ultra-secret-password' },
                });

                const allLogs = JSON.stringify([
                    ...errSpy.mock.calls,
                    ...warnSpy.mock.calls,
                ]);
                expect(allLogs).not.toContain('ultra-secret-password');
                expect(allLogs).not.toContain('stale-manual-secret');
                expect(allLogs).not.toContain(cand2);
            } finally {
                warnSpy.mockRestore();
                errSpy.mockRestore();
            }
        });
    });
});
