import { afterEach, describe, expect, it, vi } from 'vitest';
import * as installerContractIo from './core/installer-contract-io';
import {
    createInstallHandoffService,
    type InstallHandoffFs
} from './install-handoff';
import { serializeInstallerContract } from '../shared/installer-contract';

interface MemoryFileEntry {
    content: string;
    isSymbolicLink?: boolean;
    isFile?: boolean;
}

function createMemoryPosixFs(initialFiles: Record<string, MemoryFileEntry> = {}) {
    const files = new Map<string, MemoryFileEntry>(Object.entries(initialFiles));
    const ops: {
        mkdir: string[];
        appendFile: Array<{ path: string; data: string }>;
        unlink: string[];
        readFile: string[];
        lstat: string[];
        stat: string[];
        rename: Array<{ oldPath: string; newPath: string }>;
    } = {
        mkdir: [],
        appendFile: [],
        unlink: [],
        readFile: [],
        lstat: [],
        stat: [],
        rename: []
    };

    const makeErrno = (code: string, message: string): NodeJS.ErrnoException =>
        Object.assign(new Error(message), { code });

    const fsImpl: InstallHandoffFs = {
        async mkdir(dirPath: string) {
            ops.mkdir.push(dirPath);
        },
        async appendFile(filePath: string, data: string) {
            ops.appendFile.push({ path: filePath, data });
            const existing = files.get(filePath);
            files.set(filePath, {
                content: (existing?.content ?? '') + data,
                isFile: true,
                isSymbolicLink: false
            });
        },
        async unlink(filePath: string) {
            ops.unlink.push(filePath);
            if (!files.has(filePath)) {
                throw makeErrno('ENOENT', `ENOENT: no such file or directory, unlink '${filePath}'`);
            }
            files.delete(filePath);
        },
        async readFile(filePath: string) {
            ops.readFile.push(filePath);
            const entry = files.get(filePath);
            if (!entry) {
                throw makeErrno('ENOENT', `ENOENT: no such file or directory, open '${filePath}'`);
            }
            return entry.content;
        },
        async lstat(filePath: string) {
            ops.lstat.push(filePath);
            const entry = files.get(filePath);
            if (!entry) {
                throw makeErrno('ENOENT', `ENOENT: no such file or directory, lstat '${filePath}'`);
            }
            return {
                isSymbolicLink: () => !!entry.isSymbolicLink,
                isFile: () => entry.isFile !== false && !entry.isSymbolicLink
            };
        },
        async stat(filePath: string) {
            ops.stat.push(filePath);
            const entry = files.get(filePath);
            if (!entry) {
                throw makeErrno('ENOENT', `ENOENT: no such file or directory, stat '${filePath}'`);
            }
            return {
                isFile: () => entry.isFile !== false,
                size: Buffer.byteLength(entry.content, 'utf8')
            };
        },
        async rename(oldPath: string, newPath: string) {
            ops.rename.push({ oldPath, newPath });
            const entry = files.get(oldPath);
            if (!entry) {
                throw makeErrno('ENOENT', `ENOENT: no such file or directory, rename '${oldPath}' -> '${newPath}'`);
            }
            files.set(newPath, entry);
            files.delete(oldPath);
        }
    };

    return { files, ops, fsImpl, makeErrno };
}

function createMockApp(paths: { appData: string; userData: string; exe: string }): Pick<Electron.App, 'getPath'> {
    return {
        getPath(name: string) {
            if (name === 'appData') return paths.appData;
            if (name === 'userData') return paths.userData;
            if (name === 'exe') return paths.exe;
            return '';
        }
    } as Pick<Electron.App, 'getPath'>;
}

const POSIX_MARKER = '/home/Alice/.config/YumeShelf/install-handoff.ini';
const POSIX_LOG = '/home/Alice/.config/YumeShelf/logs/install-handoff.log';
const POSIX_INSTALLER = '/home/Alice/Downloads/YumeShelf-Setup-2.1.0.AppImage';
const POSIX_APP = createMockApp({
    appData: '/home/Alice/.config',
    userData: '/home/Alice/.config/YumeShelf',
    exe: '/opt/YumeShelf/yumeshelf'
});

describe('createInstallHandoffService', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('preserves exact POSIX path casing on read/unlink and redacts user paths in file and console logs', async () => {
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        const mem = createMemoryPosixFs({
            [POSIX_MARKER]: {
                content: serializeInstallerContract({
                    install: {
                        source: POSIX_INSTALLER,
                        deleteSetupFile: true
                    }
                })
            },
            [POSIX_INSTALLER]: { content: 'mock-appimage' }
        });

        const service = createInstallHandoffService({
            app: POSIX_APP,
            markerFile: POSIX_MARKER,
            logFile: POSIX_LOG,
            targetPlatform: 'linux',
            fs: mem.fsImpl,
            delayFn: async () => {}
        });

        const result = await service.consumeManualInstallHandoff();
        expect(result).toEqual({
            cleaned: true,
            markerPath: POSIX_MARKER,
            installerPath: POSIX_INSTALLER,
            shouldDeleteSetupFile: true
        });
        expect(mem.ops.readFile).toContain(POSIX_MARKER);
        expect(mem.ops.unlink).toContain(POSIX_MARKER);
        expect(mem.ops.unlink).toContain(POSIX_INSTALLER);
        expect(mem.files.has(POSIX_MARKER)).toBe(false);
        expect(mem.files.has(POSIX_INSTALLER)).toBe(false);

        const logContent = mem.files.get(POSIX_LOG)?.content ?? '';
        expect(logContent).toContain('<USER_DIR>');
        expect(logContent).not.toContain('Alice');

        expect(logSpy).toHaveBeenCalledTimes(1);
        const consoleLine = String(logSpy.mock.calls[0][0]);
        expect(consoleLine).toContain('<USER_DIR>');
        expect(consoleLine).not.toContain('Alice');
    });

    it('rotates bounded writeLog at maxLogBytes, skips rotation at maxLogBytes - 1, and appends on ENOENT first write', async () => {
        const markerMissing = '/home/Alice/.config/YumeShelf/missing.ini';
        const logFile = '/home/Alice/.config/YumeShelf/handoff.log';

        // 1. First write when stat throws ENOENT still appends
        {
            const mem = createMemoryPosixFs();
            const service = createInstallHandoffService({
                app: POSIX_APP,
                markerFile: markerMissing,
                logFile,
                maxLogBytes: 10000,
                targetPlatform: 'linux',
                fs: mem.fsImpl
            });
            expect(await service.consumeManualInstallHandoff()).toBeNull();
            expect(mem.ops.rename).toHaveLength(0);
            expect(mem.files.get(logFile)?.content.length ?? 0).toBeGreaterThan(0);
        }

        // 2. size === maxLogBytes - 1 does NOT rotate
        {
            const maxLogBytes = 10000;
            const priorContent = 'x'.repeat(maxLogBytes - 1);
            const mem = createMemoryPosixFs({
                [logFile]: { content: priorContent }
            });
            const events: string[] = [];
            const origStat = mem.fsImpl.stat!;
            const origRename = mem.fsImpl.rename!;
            const origAppend = mem.fsImpl.appendFile;
            mem.fsImpl.stat = async (p) => {
                const res = await origStat(p);
                events.push(`stat:${res.size}`);
                return res;
            };
            mem.fsImpl.rename = async (o, n) => {
                events.push('rename');
                return origRename(o, n);
            };
            mem.fsImpl.appendFile = async (p, d, e) => {
                events.push('append');
                return origAppend(p, d, e);
            };
            const service = createInstallHandoffService({
                app: POSIX_APP,
                markerFile: markerMissing,
                logFile,
                maxLogBytes,
                targetPlatform: 'linux',
                fs: mem.fsImpl
            });
            expect(await service.consumeManualInstallHandoff()).toBeNull();
            expect(events.slice(0, 2)).toEqual([`stat:${maxLogBytes - 1}`, 'append']);
        }

        // 3. size === maxLogBytes rotates <logFile> to <logFile>.1 preserving prior content and writing only new line
        {
            const maxLogBytes = 50;
            const priorContent = 'p'.repeat(maxLogBytes);
            const mem = createMemoryPosixFs({
                [logFile]: { content: priorContent }
            });
            const service = createInstallHandoffService({
                app: POSIX_APP,
                markerFile: markerMissing,
                logFile,
                maxLogBytes,
                targetPlatform: 'linux',
                fs: mem.fsImpl
            });
            // Override readAvailableContract indirectly: we only want the first writeLog line to trigger rotation.
            // To verify only the new line landed on rotation, inspect the first rename target and current log start.
            await service.consumeManualInstallHandoff();
            expect(mem.ops.rename.length).toBeGreaterThanOrEqual(1);
            expect(mem.ops.rename[0]).toEqual({ oldPath: logFile, newPath: `${logFile}.1` });
            expect(mem.files.has(`${logFile}.1`)).toBe(true);
            // Verify the rotated file was never appended with priorContent + new lines inside active log.
            const activeContent = mem.files.get(logFile)?.content ?? '';
            expect(activeContent).not.toContain('p'.repeat(10));
            expect(activeContent.startsWith('[')).toBe(true);
        }
    });

    it('rotates exactly once preserving priorContent verbatim when writeLog runs once via maxLogBytes boundary', async () => {
        const logFile = '/home/Alice/.config/YumeShelf/handoff-single.log';
        const maxLogBytes = 10000;
        const priorContent = 'A'.repeat(maxLogBytes);
        const mem = createMemoryPosixFs({
            [logFile]: { content: priorContent }
        });
        const service = createInstallHandoffService({
            app: POSIX_APP,
            markerFile: '/home/Alice/.config/YumeShelf/missing.ini',
            logFile,
            maxLogBytes,
            targetPlatform: 'linux',
            fs: mem.fsImpl
        });
        await service.consumeManualInstallHandoff();
        expect(mem.ops.rename).toEqual([{ oldPath: logFile, newPath: `${logFile}.1` }]);
        expect(mem.files.get(`${logFile}.1`)?.content).toBe(priorContent);
        const active = mem.files.get(logFile)?.content ?? '';
        expect(active).toContain('consume_begin');
        expect(active).not.toContain('AAAA');
    });

    it("resolves 'windows' PlatformInput alias and rejects non-local/rootless/UNC/device paths", async () => {
        const winMarker = 'C:\\Users\\Alice\\AppData\\Roaming\\YumeShelf\\install-handoff.ini';
        const winInstaller = 'C:\\Users\\Alice\\Downloads\\YumeShelf-Setup-2.1.0.exe';
        const winApp = createMockApp({
            appData: 'C:\\Users\\Alice\\AppData\\Roaming',
            userData: 'C:\\Users\\Alice\\AppData\\Roaming\\YumeShelf',
            exe: 'C:\\Program Files\\YumeShelf\\YumeShelf.exe'
        });

        // Positive local drive-letter Windows path
        {
            const mem = createMemoryPosixFs({
                [winMarker]: {
                    content: serializeInstallerContract({
                        install: { source: winInstaller, deleteSetupFile: true }
                    })
                },
                [winInstaller]: { content: 'exe-bytes' }
            });
            const service = createInstallHandoffService({
                app: winApp,
                markerFile: winMarker,
                targetPlatform: 'windows',
                fs: mem.fsImpl,
                delayFn: async () => {}
            });
            const res = await service.consumeManualInstallHandoff();
            expect(res).toEqual({
                cleaned: true,
                markerPath: winMarker,
                installerPath: winInstaller,
                shouldDeleteSetupFile: true
            });
            expect(mem.ops.lstat).toEqual([winInstaller]);
            expect(mem.ops.unlink).toContain(winInstaller);
        }

        // Negative cases on 'windows'
        const invalidWinPaths = [
            '/home/Alice/Downloads/YumeShelf-Setup-2.1.0.dmg',
            '\\Users\\Alice\\Downloads\\YumeShelf-Setup-2.1.0.exe',
            '\\\\server\\share\\YumeShelf-Setup-2.1.0.exe',
            '\\\\.\\pipe\\YumeShelf.exe'
        ];
        for (const badPath of invalidWinPaths) {
            const mem = createMemoryPosixFs({
                [winMarker]: {
                    content: serializeInstallerContract({
                        install: { source: badPath, deleteSetupFile: true }
                    })
                }
            });
            const service = createInstallHandoffService({
                app: winApp,
                markerFile: winMarker,
                targetPlatform: 'windows',
                fs: mem.fsImpl,
                delayFn: async () => {}
            });
            const res = await service.consumeManualInstallHandoff();
            expect(res?.cleaned).toBe(false);
            expect(mem.ops.lstat).toHaveLength(0);
            expect(mem.ops.unlink).not.toContain(badPath);
        }
    });

    it('rejects adversarial install.source paths and symlinks without unlinking installer', async () => {
        const badSources = [
            'YumeShelf-Setup-2.1.0.AppImage',
            '/home/Alice/Downloads/YumeShelf-2.1.0.AppImage/',
            '/',
            '/home/Alice/Documents/notes.db'
        ];

        for (const badSource of badSources) {
            const mem = createMemoryPosixFs({
                [POSIX_MARKER]: {
                    content: serializeInstallerContract({
                        install: { source: badSource, deleteSetupFile: true }
                    })
                }
            });
            const service = createInstallHandoffService({
                app: POSIX_APP,
                markerFile: POSIX_MARKER,
                logFile: POSIX_LOG,
                targetPlatform: 'linux',
                fs: mem.fsImpl,
                delayFn: async () => {}
            });
            const res = await service.consumeManualInstallHandoff();
            expect(res?.cleaned).toBe(false);
            expect(mem.ops.lstat).toHaveLength(0);
            expect(mem.ops.unlink).not.toContain(badSource);
        }

        // NUL byte defense-in-depth guard inside install-handoff.ts (bypassing parseInstallerContract's own NUL strip)
        {
            const nulSource = '/home/Alice/Downloads/YumeShelf-2.1.0\0.AppImage';
            const mem = createMemoryPosixFs({
                [POSIX_MARKER]: { content: '[install]\n' }
            });
            vi.spyOn(installerContractIo, 'readInstallerContract').mockResolvedValueOnce({
                install: { source: nulSource, deleteSetupFile: 'true' }
            });
            const service = createInstallHandoffService({
                app: POSIX_APP,
                markerFile: POSIX_MARKER,
                logFile: POSIX_LOG,
                targetPlatform: 'linux',
                fs: mem.fsImpl,
                delayFn: async () => {}
            });
            const res = await service.consumeManualInstallHandoff();
            expect(res?.cleaned).toBe(false);
            expect(mem.ops.lstat).toHaveLength(0);
            expect(mem.ops.unlink).not.toContain(nulSource);
        }

        // Symlink rejection
        {
            const mem = createMemoryPosixFs({
                [POSIX_MARKER]: {
                    content: serializeInstallerContract({
                        install: { source: POSIX_INSTALLER, deleteSetupFile: true }
                    })
                },
                [POSIX_INSTALLER]: { content: 'target', isSymbolicLink: true, isFile: false }
            });
            const service = createInstallHandoffService({
                app: POSIX_APP,
                markerFile: POSIX_MARKER,
                logFile: POSIX_LOG,
                targetPlatform: 'linux',
                fs: mem.fsImpl,
                delayFn: async () => {}
            });
            const res = await service.consumeManualInstallHandoff();
            expect(res?.cleaned).toBe(false);
            expect(mem.ops.lstat).toEqual([POSIX_INSTALLER]);
            expect(mem.ops.unlink).not.toContain(POSIX_INSTALLER);
            expect(mem.files.get(POSIX_LOG)?.content).toContain('cleanup_skipped_non_regular_file');
        }
    });

    it('logs marker_read_miss with code and redacted user paths for EACCES and code-less errors', async () => {
        const cases: Array<{ err: Error; expectedCode: string }> = [
            {
                err: Object.assign(
                    new Error(`EACCES: permission denied, open '${POSIX_MARKER}'`),
                    { code: 'EACCES' }
                ),
                expectedCode: 'EACCES'
            },
            {
                err: new Error(`read boom ${POSIX_MARKER}`),
                expectedCode: 'unknown'
            }
        ];

        for (const { err, expectedCode } of cases) {
            const mem = createMemoryPosixFs();
            const originalRead = mem.fsImpl.readFile;
            mem.fsImpl.readFile = async (p, enc) => {
                if (p === POSIX_MARKER) throw err;
                return originalRead(p, enc);
            };
            const service = createInstallHandoffService({
                app: POSIX_APP,
                markerFile: POSIX_MARKER,
                logFile: POSIX_LOG,
                targetPlatform: 'linux',
                fs: mem.fsImpl
            });
            const res = await service.consumeManualInstallHandoff();
            expect(res).toBeNull();
            const log = mem.files.get(POSIX_LOG)?.content ?? '';
            expect(log).toContain('marker_read_miss');
            expect(log).toContain(`code=${expectedCode}`);
            expect(log).toContain('<USER_DIR>');
            expect(log).not.toContain('Alice');
        }
    });

    it('handles lstat ENOENT and EACCES without calling unlink or delayFn', async () => {
        // ENOENT -> cleaned: true
        {
            const delays: number[] = [];
            const mem = createMemoryPosixFs({
                [POSIX_MARKER]: {
                    content: serializeInstallerContract({
                        install: { source: POSIX_INSTALLER, deleteSetupFile: true }
                    })
                }
            });
            const service = createInstallHandoffService({
                app: POSIX_APP,
                markerFile: POSIX_MARKER,
                logFile: POSIX_LOG,
                targetPlatform: 'linux',
                fs: mem.fsImpl,
                delayFn: async (ms) => { delays.push(ms); }
            });
            const res = await service.consumeManualInstallHandoff();
            expect(res?.cleaned).toBe(true);
            expect(delays).toEqual([]);
            expect(mem.ops.unlink).not.toContain(POSIX_INSTALLER);
            const log = mem.files.get(POSIX_LOG)?.content ?? '';
            expect(log).toContain('cleanup_already_missing');
            expect(log).toContain('<USER_DIR>');
            expect(log).not.toContain('Alice');
        }

        // EACCES -> cleaned: false with sanitized error
        {
            const delays: number[] = [];
            const mem = createMemoryPosixFs({
                [POSIX_MARKER]: {
                    content: serializeInstallerContract({
                        install: { source: POSIX_INSTALLER, deleteSetupFile: true }
                    })
                },
                [POSIX_INSTALLER]: { content: 'bytes' }
            });
            mem.fsImpl.lstat = async () => {
                throw mem.makeErrno('EACCES', `EACCES: permission denied, lstat '${POSIX_INSTALLER}'`);
            };
            const service = createInstallHandoffService({
                app: POSIX_APP,
                markerFile: POSIX_MARKER,
                logFile: POSIX_LOG,
                targetPlatform: 'linux',
                fs: mem.fsImpl,
                delayFn: async (ms) => { delays.push(ms); }
            });
            const res = await service.consumeManualInstallHandoff();
            expect(res?.cleaned).toBe(false);
            expect(typeof res?.error).toBe('string');
            expect((res?.error ?? '').length).toBeGreaterThan(0);
            expect(res?.error).toContain('<USER_DIR>');
            expect(res?.error).not.toContain('Alice');
            expect(delays).toEqual([]);
            expect(mem.ops.unlink).not.toContain(POSIX_INSTALLER);
            const log = mem.files.get(POSIX_LOG)?.content ?? '';
            expect(log).toContain('cleanup_lstat_failed');
            expect(log).toContain('code=EACCES');
            expect(log).toContain('permission denied');
            expect(log).toContain('<USER_DIR>');
            expect(log).not.toContain('Alice');
        }
    });

    it('retries EBUSY unlink deterministically on exhaustion and transient recovery with sanitized logs', async () => {
        const busyInstaller = '/home/Alice/Downloads/YumeShelf-Setup-2.1.0.exe';

        // (a) Exhaustion
        {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const delays: number[] = [];
            let unlinkAttempts = 0;
            const mem = createMemoryPosixFs({
                [POSIX_MARKER]: {
                    content: serializeInstallerContract({
                        install: { source: busyInstaller, deleteSetupFile: true }
                    })
                },
                [busyInstaller]: { content: 'exe' }
            });
            const originalUnlink = mem.fsImpl.unlink;
            mem.fsImpl.unlink = async (p) => {
                if (p === busyInstaller) {
                    unlinkAttempts += 1;
                    throw mem.makeErrno(
                        'EBUSY',
                        `EBUSY: resource busy or locked, unlink '${busyInstaller}'`
                    );
                }
                return originalUnlink(p);
            };
            const service = createInstallHandoffService({
                app: POSIX_APP,
                markerFile: POSIX_MARKER,
                logFile: POSIX_LOG,
                targetPlatform: 'linux',
                fs: mem.fsImpl,
                delayFn: async (ms) => { delays.push(ms); }
            });
            const res = await service.consumeManualInstallHandoff();
            expect(unlinkAttempts).toBe(5);
            expect(delays).toEqual([400, 1200, 3000, 7000]);
            expect(res?.cleaned).toBe(false);
            expect(res?.error).toContain('<USER_DIR>');
            expect(res?.error).not.toContain('Alice');

            const log = mem.files.get(POSIX_LOG)?.content ?? '';
            expect(log).toContain('cleanup_retry');
            expect(log).toContain('code=EBUSY');
            expect(log).toContain('resource busy or locked');
            expect(log).toContain('<USER_DIR>');
            expect(log).not.toContain('Alice');

            expect(warnSpy).toHaveBeenCalledTimes(1);
            const warnMsg = String(warnSpy.mock.calls[0][0]);
            expect(warnMsg).toContain('<USER_DIR>');
            expect(warnMsg).not.toContain('Alice');
        }

        // (b) Transient recovery
        {
            const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
            const delays: number[] = [];
            let unlinkAttempts = 0;
            const mem = createMemoryPosixFs({
                [POSIX_MARKER]: {
                    content: serializeInstallerContract({
                        install: { source: busyInstaller, deleteSetupFile: true }
                    })
                },
                [busyInstaller]: { content: 'exe' }
            });
            const originalUnlink = mem.fsImpl.unlink;
            mem.fsImpl.unlink = async (p) => {
                if (p === busyInstaller) {
                    unlinkAttempts += 1;
                    if (unlinkAttempts === 1) {
                        throw mem.makeErrno(
                            'EBUSY',
                            `EBUSY: resource busy or locked, unlink '${busyInstaller}'`
                        );
                    }
                }
                return originalUnlink(p);
            };
            const service = createInstallHandoffService({
                app: POSIX_APP,
                markerFile: POSIX_MARKER,
                logFile: POSIX_LOG,
                targetPlatform: 'linux',
                fs: mem.fsImpl,
                delayFn: async (ms) => { delays.push(ms); }
            });
            const res = await service.consumeManualInstallHandoff();
            expect(unlinkAttempts).toBe(2);
            expect(delays).toEqual([400]);
            expect(res?.cleaned).toBe(true);
            expect(logSpy).toHaveBeenCalledTimes(1);
            const logMsg = String(logSpy.mock.calls[0][0]);
            expect(logMsg).toContain('<USER_DIR>');
            expect(logMsg).not.toContain('Alice');
        }
    });

    it('logs marker_delete_failed for code-less and EACCES unlink errors while keeping ENOENT silent', async () => {
        const cases: Array<{ err: Error; expectLog: boolean; expectedCode?: string }> = [
            {
                err: new Error(`delete boom for ${POSIX_MARKER}`),
                expectLog: true,
                expectedCode: 'unknown'
            },
            {
                err: Object.assign(
                    new Error(`EACCES: cannot delete ${POSIX_MARKER}`),
                    { code: 'EACCES' }
                ),
                expectLog: true,
                expectedCode: 'EACCES'
            },
            {
                err: Object.assign(
                    new Error(`ENOENT: already gone ${POSIX_MARKER}`),
                    { code: 'ENOENT' }
                ),
                expectLog: false
            }
        ];

        for (const { err, expectLog, expectedCode } of cases) {
            const mem = createMemoryPosixFs({
                [POSIX_MARKER]: {
                    content: serializeInstallerContract({
                        install: { source: '', deleteSetupFile: false }
                    })
                }
            });
            mem.fsImpl.unlink = async () => {
                throw err;
            };
            const service = createInstallHandoffService({
                app: POSIX_APP,
                markerFile: POSIX_MARKER,
                logFile: POSIX_LOG,
                targetPlatform: 'linux',
                fs: mem.fsImpl
            });
            await service.consumeManualInstallHandoff();
            const log = mem.files.get(POSIX_LOG)?.content ?? '';
            if (expectLog) {
                expect(log).toContain('marker_delete_failed');
                expect(log).toContain(`code=${expectedCode}`);
                expect(log).toContain('<USER_DIR>');
                expect(log).not.toContain('Alice');
            } else {
                expect(log).not.toContain('marker_delete_failed');
            }
        }
    });
});
