import * as fsPromises from 'node:fs/promises';
import { LibraryError } from './errors.js';
import type { ILibraryFileSystem, LibraryFileHandle, LibraryFileStat } from './vfs.js';

export type NodeLibraryFsPromisesLike = Partial<typeof fsPromises>;

function getErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

async function ensureWritable(targetPath: string): Promise<void> {
  try {
    const stat = await fsPromises.stat(targetPath);
    if (typeof stat?.mode === 'number' && (stat.mode & 0o222) === 0) {
      await fsPromises.chmod(targetPath, stat.mode | 0o200);
    }
  } catch {
    // Ignore ENOENT or stat errors; rename will surface real failure
  }
}

async function defaultStandaloneRename(src: string, dest: string): Promise<void> {
  const maxAttempts = 5;
  let delayMs = 50;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await fsPromises.rename(src, dest);
      return;
    } catch (err: unknown) {
      const code = getErrorCode(err);
      if (code === 'EPERM') {
        await ensureWritable(dest);
      }
      const isLockError = code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
      if (isLockError && attempt < maxAttempts) {
        const jitter = Math.floor(Math.random() * 25);
        await new Promise<void>((resolve) => setTimeout(resolve, delayMs + jitter));
        delayMs *= 2;
        continue;
      }
      throw err;
    }
  }
}

function wrapNativeFileHandle(handle: fsPromises.FileHandle): LibraryFileHandle {
  return {
    writeFile: (data: string, encoding: BufferEncoding = 'utf8') => handle.writeFile(data, encoding),
    sync: () => handle.sync(),
    close: () => handle.close(),
    ...(typeof handle.read === 'function'
      ? {
          read: (
            offsetOrBuffer: number | Uint8Array | Buffer,
            lengthOrOffset?: number,
            length?: number,
            position?: number | null
          ) => {
            if (typeof offsetOrBuffer === 'number') {
              const readPosition = Number.isFinite(offsetOrBuffer)
                ? Math.max(0, Math.trunc(offsetOrBuffer))
                : 0;
              const readLength = Number.isFinite(lengthOrOffset)
                ? Math.max(0, Math.trunc(lengthOrOffset as number))
                : 0;
              const target = Buffer.alloc(readLength);
              return handle.read(target, 0, readLength, readPosition);
            }
            if (Buffer.isBuffer(offsetOrBuffer)) {
              return handle.read(
                offsetOrBuffer,
                lengthOrOffset ?? 0,
                length ?? offsetOrBuffer.length,
                position ?? null
              );
            }
            const view = offsetOrBuffer instanceof Uint8Array ? offsetOrBuffer : Buffer.alloc(0);
            return handle.read(
              view,
              lengthOrOffset ?? 0,
              length ?? view.byteLength,
              position ?? null
            );
          },
        }
      : {}),
  };
}

async function nativeReadFile(filePath: string, encoding: BufferEncoding): Promise<string>;
async function nativeReadFile(filePath: string, encoding?: BufferEncoding): Promise<string | Buffer>;
async function nativeReadFile(
  filePath: string,
  encoding?: BufferEncoding
): Promise<string | Buffer> {
  return encoding ? fsPromises.readFile(filePath, encoding) : fsPromises.readFile(filePath);
}

export function createNodeLibraryFileSystem(
  fsImpl?: NodeLibraryFsPromisesLike | null,
  renameFn?: (src: string, dest: string) => Promise<void>
): ILibraryFileSystem {
  if (fsImpl === undefined || fsImpl === null) {
    const nativeRename =
      typeof renameFn === 'function'
        ? (src: string, dest: string) => renameFn(src, dest)
        : (src: string, dest: string) => defaultStandaloneRename(src, dest);

    const adapter: ILibraryFileSystem = {
      writeFile: (filePath: string, data: string) => fsPromises.writeFile(filePath, data, 'utf8'),
      open: async (filePath: string, flags: string) =>
        wrapNativeFileHandle(await fsPromises.open(filePath, flags)),
      readFile: nativeReadFile,
      readdir: (dirPath: string, options?: { withFileTypes?: boolean }) =>
        options?.withFileTypes
          ? fsPromises.readdir(dirPath, { withFileTypes: true })
          : fsPromises.readdir(dirPath),
      realpath: (filePath: string) => fsPromises.realpath(filePath),
      stat: (filePath: string) => fsPromises.stat(filePath),
      chmod: (filePath: string, mode: number) => fsPromises.chmod(filePath, mode),
      rename: nativeRename,
      copyFile: (src: string, dest: string) => fsPromises.copyFile(src, dest),
      unlink: (filePath: string) => fsPromises.unlink(filePath),
      mkdir: (filePath: string, options?: { recursive?: boolean }) =>
        fsPromises.mkdir(filePath, options),
      access: (filePath: string, mode?: number) =>
        mode !== undefined ? fsPromises.access(filePath, mode) : fsPromises.access(filePath),
      exists: async (filePath: string) => {
        try {
          await fsPromises.access(filePath);
          return true;
        } catch {
          return false;
        }
      },
    };

    Object.defineProperty(adapter, 'isNativeNodeFs', {
      value: true,
      enumerable: false,
      writable: false,
      configurable: false,
    });

    return adapter;
  }

  const writeFileFn = typeof fsImpl.writeFile === 'function'
    ? (filePath: string, data: string) => fsImpl.writeFile!(filePath, data, 'utf8')
    : async () => {
        throw new LibraryError('INVALID_ARGUMENT', 'fs adapter does not implement writeFile');
      };

  const existsFn =
    typeof fsImpl.access === 'function'
      ? async (filePath: string): Promise<boolean> => {
          try {
            await fsImpl.access!(filePath);
            return true;
          } catch {
            return false;
          }
        }
      : typeof fsImpl.stat === 'function'
        ? async (filePath: string): Promise<boolean> => {
            try {
              await fsImpl.stat!(filePath);
              return true;
            } catch {
              return false;
            }
          }
        : undefined;

  const adapter: ILibraryFileSystem = {
    writeFile: writeFileFn,
    ...(typeof fsImpl.open === 'function'
      ? {
          open: async (filePath: string, flags: string) =>
            wrapNativeFileHandle(await fsImpl.open!(filePath, flags)),
        }
      : {}),
    ...(typeof fsImpl.readFile === 'function'
      ? {
          readFile: ((filePath: string, encoding?: BufferEncoding) =>
            encoding !== undefined
              ? fsImpl.readFile!(filePath, encoding)
              : fsImpl.readFile!(filePath)) as ILibraryFileSystem['readFile'],
        }
      : {}),
    ...(typeof fsImpl.readdir === 'function'
      ? {
          readdir: (dirPath: string, options?: { withFileTypes?: boolean }) =>
            options?.withFileTypes
              ? fsImpl.readdir!(dirPath, { withFileTypes: true })
              : fsImpl.readdir!(dirPath),
        }
      : {}),
    ...(typeof fsImpl.realpath === 'function'
      ? {
          realpath: (filePath: string) => fsImpl.realpath!(filePath),
        }
      : {}),
    ...(typeof fsImpl.stat === 'function'
      ? {
          stat: (filePath: string): Promise<LibraryFileStat> => fsImpl.stat!(filePath),
        }
      : {}),
    ...(typeof fsImpl.chmod === 'function'
      ? {
          chmod: (filePath: string, mode: number) => fsImpl.chmod!(filePath, mode),
        }
      : {}),
    ...(typeof fsImpl.rename === 'function'
      ? {
          rename: (oldPath: string, newPath: string) => fsImpl.rename!(oldPath, newPath),
        }
      : {}),
    ...(typeof fsImpl.copyFile === 'function'
      ? {
          copyFile: (src: string, dest: string) => fsImpl.copyFile!(src, dest),
        }
      : {}),
    ...(typeof fsImpl.unlink === 'function'
      ? {
          unlink: (filePath: string) => fsImpl.unlink!(filePath),
        }
      : {}),
    ...(typeof fsImpl.mkdir === 'function'
      ? {
          mkdir: (filePath: string, options?: { recursive?: boolean }) =>
            fsImpl.mkdir!(filePath, options),
        }
      : {}),
    ...(typeof fsImpl.access === 'function'
      ? {
          access: (filePath: string, mode?: number) =>
            mode !== undefined ? fsImpl.access!(filePath, mode) : fsImpl.access!(filePath),
        }
      : {}),
    ...(existsFn !== undefined ? { exists: existsFn } : {}),
  };

  return adapter;
}
