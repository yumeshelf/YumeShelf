import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AtomicFileHandle, AtomicFsAdapter } from './shared-io';
import { readInstallerContract, writeInstallerContract } from './installer-contract-io';

function createFakeAtomicFs(options?: {
    initialFiles?: Record<string, string>;
    failRename?: Error;
}) {
    const files = new Map<string, string>(Object.entries(options?.initialFiles ?? {}));
    const ops: string[] = [];

    const fsAdapter: AtomicFsAdapter = {
        async mkdir(dirPath) {
            ops.push(`mkdir:${dirPath}`);
        },
        async readFile(filePath) {
            ops.push(`readFile:${filePath}`);
            if (!files.has(filePath)) {
                throw Object.assign(new Error(`ENOENT: no such file ${filePath}`), { code: 'ENOENT' });
            }
            return files.get(filePath)!;
        },
        async writeFile(filePath, data) {
            ops.push(`writeFile:${filePath}`);
            files.set(filePath, data);
        },
        async open(filePath, flags) {
            ops.push(`open:${filePath}:${flags}`);
            let buffer = '';
            const handle: AtomicFileHandle = {
                async writeFile(data) {
                    ops.push(`handle.writeFile:${filePath}`);
                    buffer += data;
                },
                async sync() {
                    ops.push(`handle.sync:${filePath}`);
                },
                async close() {
                    ops.push(`handle.close:${filePath}`);
                    files.set(filePath, buffer);
                }
            };
            return handle;
        },
        async rename(oldPath, newPath) {
            ops.push(`rename:${oldPath}->${newPath}`);
            if (options?.failRename) {
                throw options.failRename;
            }
            if (!files.has(oldPath)) {
                throw Object.assign(new Error(`ENOENT: no such file ${oldPath}`), { code: 'ENOENT' });
            }
            files.set(newPath, files.get(oldPath)!);
            files.delete(oldPath);
        },
        async unlink(filePath) {
            ops.push(`unlink:${filePath}`);
            if (!files.has(filePath)) {
                throw Object.assign(new Error(`ENOENT: no such file ${filePath}`), { code: 'ENOENT' });
            }
            files.delete(filePath);
        }
    };

    return { files, ops, fsAdapter };
}

describe('installer-contract-io atomic persistence', () => {
    const targetPath = path.join('virtual-dir', 'handshake.ini');

    it('writes serialized INI to a .tmp file, fsyncs, closes, and renames onto target', async () => {
        const fake = createFakeAtomicFs();

        await writeInstallerContract(
            targetPath,
            {
                input: { locale: 'en' },
                result: { action: 'continue', deleteSetupFile: 'true' }
            },
            { fs: fake.fsAdapter, retryCount: 0, retryDelayMs: 0 }
        );

        const openOp = fake.ops.find((op) => op.startsWith('open:'));
        expect(openOp).toBeDefined();
        const tmpPath = openOp!.slice('open:'.length, openOp!.lastIndexOf(':w'));
        expect(tmpPath).toContain(`${targetPath}.tmp.`);

        const writeIdx = fake.ops.indexOf(`handle.writeFile:${tmpPath}`);
        const syncIdx = fake.ops.indexOf(`handle.sync:${tmpPath}`);
        const closeIdx = fake.ops.indexOf(`handle.close:${tmpPath}`);
        const renameIdx = fake.ops.indexOf(`rename:${tmpPath}->${targetPath}`);

        expect(writeIdx).toBeGreaterThan(-1);
        expect(syncIdx).toBeGreaterThan(writeIdx);
        expect(closeIdx).toBeGreaterThan(syncIdx);
        expect(renameIdx).toBeGreaterThan(closeIdx);

        expect(fake.files.has(tmpPath)).toBe(false);
        expect(fake.files.has(targetPath)).toBe(true);

        const parsed = await readInstallerContract(targetPath, { fs: fake.fsAdapter });
        expect({ ...parsed.input }).toEqual({ locale: 'en' });
        expect({ ...parsed.result }).toEqual({ action: 'continue', deleteSetupFile: 'true' });
    });

    it('unlinks temp file and preserves prior target content when rename fails', async () => {
        const priorContent = '[input]\nlocale=en\n';
        const renameError = Object.assign(new Error('EPERM: rename blocked'), { code: 'EPERM' });
        const fake = createFakeAtomicFs({
            initialFiles: { [targetPath]: priorContent },
            failRename: renameError
        });

        await expect(
            writeInstallerContract(
                targetPath,
                { input: { locale: 'ja' } },
                { fs: fake.fsAdapter, retryCount: 0, retryDelayMs: 0 }
            )
        ).rejects.toThrow('EPERM: rename blocked');

        const openOp = fake.ops.find((op) => op.startsWith('open:'));
        expect(openOp).toBeDefined();
        const tmpPath = openOp!.slice('open:'.length, openOp!.lastIndexOf(':w'));

        expect(fake.ops).toContain(`unlink:${tmpPath}`);
        expect(fake.files.has(tmpPath)).toBe(false);
        expect(fake.files.get(targetPath)).toBe(priorContent);
        expect(Array.from(fake.files.keys())).toEqual([targetPath]);
    });

    it('propagates ENOENT when reading a missing contract file', async () => {
        const fake = createFakeAtomicFs();

        await expect(
            readInstallerContract(targetPath, { fs: fake.fsAdapter })
        ).rejects.toMatchObject({ code: 'ENOENT' });
    });
});
