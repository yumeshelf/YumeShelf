/// <reference types="node" />
import * as fsPromises from 'node:fs/promises';
import type { IFileHandle, IWritableFileHandle, IWritableFileSystem } from '../types.js';

export function createNodeWritableFileSystem(
  fsImpl: typeof fsPromises = fsPromises,
  renameFn?: (src: string, dest: string) => Promise<void>
): IWritableFileSystem {
  return {
    async open(filePath: string): Promise<IFileHandle> {
      const handle = await fsImpl.open(filePath, 'r');
      return {
        async read(offset: number, length: number): Promise<Buffer> {
          const buf = Buffer.allocUnsafe(length);
          const { bytesRead } = await handle.read(buf, 0, length, offset);
          return bytesRead === length ? buf : buf.subarray(0, bytesRead);
        },
        close(): Promise<void> {
          return handle.close();
        },
      };
    },
    readFile(filePath: string, encoding?: BufferEncoding): Promise<string | Buffer> {
      return encoding ? fsImpl.readFile(filePath, encoding) : fsImpl.readFile(filePath);
    },
    stat(filePath: string) {
      return fsImpl.stat(filePath);
    },
    readdir(dirPath: string): Promise<string[]> {
      return fsImpl.readdir(dirPath);
    },
    async exists(targetPath: string): Promise<boolean> {
      try {
        await fsImpl.access(targetPath);
        return true;
      } catch {
        return false;
      }
    },
    realpath(targetPath: string): Promise<string> {
      return fsImpl.realpath(targetPath);
    },
    async mkdir(dirPath: string, options?: { recursive?: boolean }): Promise<void> {
      await fsImpl.mkdir(dirPath, options);
    },
    copyFile(src: string, dest: string): Promise<void> {
      return fsImpl.copyFile(src, dest);
    },
    unlink(filePath: string): Promise<void> {
      return fsImpl.unlink(filePath);
    },
    async openWrite(filePath: string, flags = 'w'): Promise<IWritableFileHandle> {
      const handle = await fsImpl.open(filePath, flags);
      return {
        writeFile(data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
          return encoding !== undefined
            ? handle.writeFile(data, encoding)
            : handle.writeFile(data);
        },
        sync(): Promise<void> {
          return handle.sync();
        },
        close(): Promise<void> {
          return handle.close();
        },
      };
    },
    rename: renameFn ?? ((src: string, dest: string) => fsImpl.rename(src, dest)),
    chmod(filePath: string, mode: number): Promise<void> {
      return fsImpl.chmod(filePath, mode);
    },
    readdirWithTypes(dirPath: string) {
      return fsImpl.readdir(dirPath, { withFileTypes: true });
    },
  };
}
