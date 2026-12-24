import * as fs from 'node:fs/promises';
import {
    parseInstallerContract,
    serializeInstallerContract,
    type InstallerContractPayload
} from '../../shared/installer-contract';
import {
    writeAtomicString,
    type AtomicFsAdapter,
    type AtomicWriteOptions
} from './shared-io';

export async function readInstallerContract(
    filePath: string,
    options?: { fs?: Pick<AtomicFsAdapter, 'readFile'> }
): Promise<Record<string, Record<string, string>>> {
    const readFileFn = options?.fs?.readFile
        ? (p: string) => options.fs!.readFile!(p, 'utf8')
        : (p: string) => fs.readFile(p, 'utf8');
    const rawText = await readFileFn(filePath);
    return parseInstallerContract(rawText);
}

export async function writeInstallerContract(
    filePath: string,
    data: InstallerContractPayload,
    options?: AtomicWriteOptions
): Promise<void> {
    const output = serializeInstallerContract(data);
    await writeAtomicString(filePath, output, options);
}
