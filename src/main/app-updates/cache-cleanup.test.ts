import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { pruneUpdateCacheDir, type UpdateCacheCleanupFs } from './cache-cleanup';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-cache-cleanup-'));
    tempDirs.push(dir);
    return dir;
}

afterEach(async () => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) {
            await fs.rm(dir, { recursive: true, force: true });
        }
    }
});

describe('pruneUpdateCacheDir', () => {
    it('deletes unreferenced old installers and orphan temp files while keeping active state targets, json states, and logs', async () => {
        const dir = await makeTempDir();
        const activeExe = path.join(dir, 'YumeShelf-Setup-3.5.2.exe');
        const activeDmg = path.join(dir, 'YumeShelf-3.5.2-universal.dmg');

        await fs.writeFile(path.join(dir, 'YumeShelf-Setup-1.5.12.exe'), 'old');
        await fs.writeFile(path.join(dir, 'YumeShelf-Setup-3.5.1.exe'), 'prev');
        await fs.writeFile(path.join(dir, 'YumeShelf-3.5.1.AppImage'), 'old-linux');
        await fs.writeFile(path.join(dir, 'YumeShelf-Setup-3.5.1.exe.blockmap'), 'old-map');
        await fs.writeFile(path.join(dir, 'YumeShelf-Setup-2.2.8.exe.download.1790516355195'), 'orphan-dl');
        await fs.writeFile(path.join(dir, 'YumeShelf-Setup-3.5.1.exe.tmp.a1b2c3d4'), 'orphan-tmp');
        await fs.writeFile(activeExe, 'keep-exe');
        await fs.writeFile(activeDmg, 'keep-dmg');
        await fs.writeFile(path.join(dir, 'portable-update.log'), 'log');
        await fs.writeFile(path.join(dir, 'post-update.json'), '{}');
        await fs.writeFile(
            path.join(dir, 'nsis-downloaded-state.json'),
            JSON.stringify({ schemaVersion: 1, installerPath: activeExe })
        );
        await fs.writeFile(
            path.join(dir, 'mac-staged-update.json'),
            JSON.stringify({ schemaVersion: 1, artifactPath: activeDmg })
        );

        const logs: string[] = [];
        const result = await pruneUpdateCacheDir({
            updateCacheDir: dir,
            appendUpdateLog: (msg) => { logs.push(msg); }
        });

        expect(result.errors).toEqual([]);
        expect(result.deleted.sort()).toEqual([
            'YumeShelf-3.5.1.AppImage',
            'YumeShelf-Setup-1.5.12.exe',
            'YumeShelf-Setup-2.2.8.exe.download.1790516355195',
            'YumeShelf-Setup-3.5.1.exe',
            'YumeShelf-Setup-3.5.1.exe.blockmap',
            'YumeShelf-Setup-3.5.1.exe.tmp.a1b2c3d4'
        ]);

        const remaining = (await fs.readdir(dir)).sort();
        expect(remaining).toEqual([
            'YumeShelf-3.5.2-universal.dmg',
            'YumeShelf-Setup-3.5.2.exe',
            'mac-staged-update.json',
            'nsis-downloaded-state.json',
            'portable-update.log',
            'post-update.json'
        ]);
        expect(logs.some((m) => m.includes('pruned count=6'))).toBe(true);
    });

    it('returns empty result silently when cache dir does not exist (ENOENT)', async () => {
        const logs: string[] = [];
        const fakeFs: UpdateCacheCleanupFs = {
            readdir: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); },
            readFile: async () => '',
            lstat: async () => ({ isSymbolicLink: () => false, isFile: () => true }),
            unlink: async () => {}
        };
        const result = await pruneUpdateCacheDir({
            updateCacheDir: '/nonexistent/app-update-cache',
            appendUpdateLog: (msg) => { logs.push(msg); },
            fs: fakeFs
        });
        expect(result).toEqual({ deleted: [], skipped: [], errors: [] });
        expect(logs).toEqual([]);
    });

    it('skips symlinks and directories and redacts user paths on unlink error', async () => {
        const unlinked: string[] = [];
        const logs: string[] = [];
        const cacheDir = 'C:\\Users\\Alice\\AppData\\Roaming\\YumeShelf\\app-update-cache';

        const fakeFs: UpdateCacheCleanupFs = {
            readdir: async () => [
                'YumeShelf-Setup-1.0.0.exe',
                'YumeShelf-Setup-1.0.1.exe',
                'YumeShelf-Setup-1.0.2.exe'
            ],
            readFile: async () => { throw Object.assign(new Error('no state'), { code: 'ENOENT' }); },
            lstat: async (filePath) => {
                if (filePath.endsWith('1.0.0.exe')) return { isSymbolicLink: () => true, isFile: () => true };
                if (filePath.endsWith('1.0.1.exe')) return { isSymbolicLink: () => false, isFile: () => false };
                return { isSymbolicLink: () => false, isFile: () => true };
            },
            unlink: async (filePath) => {
                unlinked.push(filePath);
                throw Object.assign(new Error(`EACCES: unlink '${filePath}'`), { code: 'EACCES' });
            }
        };

        const result = await pruneUpdateCacheDir({
            updateCacheDir: cacheDir,
            targetPlatform: 'win32',
            appendUpdateLog: (msg) => { logs.push(msg); },
            fs: fakeFs
        });

        expect(result.deleted).toEqual([]);
        expect(unlinked).toEqual([`${cacheDir}\\YumeShelf-Setup-1.0.2.exe`]);
        expect(result.errors).toHaveLength(1);
        expect(logs[0]).toContain('<USER_DIR>');
        expect(logs[0]).not.toContain('Alice');
    });
});
