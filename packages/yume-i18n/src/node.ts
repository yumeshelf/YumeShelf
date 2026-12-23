import * as crypto from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import * as path from 'node:path';
import type { I18nDirEntry, II18nFileSystem, I18nWriteFileOptions } from './vfs.ts';

export type NodeI18nFsOps = Pick<
  typeof fsPromises,
  | 'readdir'
  | 'readFile'
  | 'mkdir'
  | 'open'
  | 'rename'
  | 'unlink'
  | 'stat'
  | 'lstat'
  | 'chmod'
  | 'access'
  | 'realpath'
>;

export interface NodeI18nFileSystemOptions {
  readonly maxRetries?: number; // default 5
  readonly initialBackoffMs?: number; // default 50
  readonly jitterFn?: () => number;
  readonly sleepFn?: (ms: number) => Promise<void>;
  readonly fsOps?: Partial<NodeI18nFsOps>; // defaults to node:fs/promises
}

interface CanonicalPathResolution {
  readonly canonicalPath: string;
  readonly existingPrefix: string;
}

const DEFAULT_MAX_RETRIES = 5;
const DEFAULT_INITIAL_BACKOFF_MS = 50;

function getErrnoCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | null)?.code;
}

function getAbortReason(signal: AbortSignal): unknown {
  try {
    signal.throwIfAborted();
  } catch (err: unknown) {
    return err;
  }
  return new Error('The operation was aborted.');
}

async function resolveCanonicalWithMissingSuffix(
  targetPath: string,
  realpathFn: (p: string) => Promise<string>,
  lstatFn: (p: string) => Promise<{ isSymbolicLink(): boolean }>
): Promise<CanonicalPathResolution> {
  const resolved = path.resolve(targetPath);
  const missingSegments: string[] = [];
  let current = resolved;

  while (true) {
    try {
      const realAncestor = await realpathFn(current);
      return {
        canonicalPath:
          missingSegments.length > 0
            ? path.join(realAncestor, ...missingSegments.reverse())
            : realAncestor,
        existingPrefix: realAncestor,
      };
    } catch (err: unknown) {
      const code = getErrnoCode(err);
      if (code !== 'ENOENT') {
        throw err;
      }
      try {
        const st = await lstatFn(current);
        if (st.isSymbolicLink()) {
          throw new Error('Target path traverses a dangling symbolic link.');
        }
      } catch (lstatErr: unknown) {
        const lstatCode = getErrnoCode(lstatErr);
        if (lstatCode !== 'ENOENT') {
          throw lstatErr;
        }
      }
      const parent = path.dirname(current);
      if (parent === current) {
        throw err;
      }
      missingSegments.push(path.basename(current));
      current = parent;
    }
  }
}

export class NodeI18nFileSystem implements II18nFileSystem {
  private readonly fsOps: NodeI18nFsOps;
  private readonly maxRetries: number;
  private readonly initialBackoffMs: number;
  private readonly jitterFn: () => number;
  private readonly sleepFn?: (ms: number) => Promise<void>;

  constructor(options?: NodeI18nFileSystemOptions) {
    const safeMax = Number.isFinite(options?.maxRetries)
      ? Math.trunc(options!.maxRetries!)
      : DEFAULT_MAX_RETRIES;
    this.maxRetries = Math.max(1, safeMax);

    const safeBackoff = Number.isFinite(options?.initialBackoffMs)
      ? Math.trunc(options!.initialBackoffMs!)
      : DEFAULT_INITIAL_BACKOFF_MS;
    this.initialBackoffMs = Math.max(1, safeBackoff);

    this.jitterFn = options?.jitterFn ?? (() => Math.floor(Math.random() * 25));
    this.sleepFn = options?.sleepFn;
    this.fsOps = {
      readdir: fsPromises.readdir,
      readFile: fsPromises.readFile,
      mkdir: fsPromises.mkdir,
      open: fsPromises.open,
      rename: fsPromises.rename,
      unlink: fsPromises.unlink,
      stat: fsPromises.stat,
      lstat: fsPromises.lstat,
      chmod: fsPromises.chmod,
      access: fsPromises.access,
      realpath: fsPromises.realpath,
      ...options?.fsOps,
    };
  }

  private sleepDefault(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      return Promise.reject(getAbortReason(signal));
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(getAbortReason(signal!));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (!this.sleepFn) {
      await this.sleepDefault(ms, signal);
      signal?.throwIfAborted();
      return;
    }
    if (!signal) {
      await this.sleepFn(ms);
      return;
    }
    let onAbort: (() => void) | undefined;
    try {
      const abortPromise = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(getAbortReason(signal));
        signal.addEventListener('abort', onAbort, { once: true });
      });
      const sleepPromise = this.sleepFn(ms);
      sleepPromise.catch(() => {});
      await Promise.race([sleepPromise, abortPromise]);
    } finally {
      if (onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
    }
    signal.throwIfAborted();
  }

  private async ensureWritableTarget(dest: string): Promise<void> {
    let st: { isSymbolicLink(): boolean };
    try {
      st = await this.fsOps.lstat(dest);
    } catch (err: unknown) {
      if (getErrnoCode(err) === 'ENOENT') {
        return;
      }
      throw err;
    }
    if (st.isSymbolicLink()) {
      throw new Error('Refusing to modify permissions on a symbolic link target.');
    }
    try {
      const stat = await this.fsOps.stat(dest);
      if (typeof stat?.mode === 'number' && (stat.mode & 0o222) === 0) {
        await this.fsOps.chmod(dest, stat.mode | 0o200);
      }
    } catch {
      // Ignore ENOENT or non-symlink stat/chmod errors so rename retry proceeds
    }
  }

  private async renameWithLockRetry(
    src: string,
    dest: string,
    signal?: AbortSignal
  ): Promise<void> {
    let delay = this.initialBackoffMs;
    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      try {
        await this.fsOps.rename(src, dest);
        return;
      } catch (err: unknown) {
        const code = getErrnoCode(err);
        if (code === 'EPERM') {
          await this.ensureWritableTarget(dest);
        }
        const isLockError = code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
        if (isLockError && attempt < this.maxRetries) {
          signal?.throwIfAborted();
          await this.sleepWithSignal(delay + this.jitterFn(), signal);
          delay *= 2;
          continue;
        }
        throw err;
      }
    }
  }

  async readdir(dirPath: string): Promise<readonly I18nDirEntry[]> {
    const entries = await this.fsOps.readdir(dirPath, { withFileTypes: true });
    return entries.map((entry) => ({
      name: String(entry.name),
      isFile: () => entry.isFile(),
    }));
  }

  async readFile(filePath: string): Promise<string> {
    return this.fsOps.readFile(filePath, 'utf8');
  }

  async readFileBytes(filePath: string): Promise<Uint8Array> {
    const buf = await this.fsOps.readFile(filePath);
    return new Uint8Array(buf);
  }

  async exists(filePath: string): Promise<boolean> {
    try {
      await this.fsOps.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  async mkdir(dirPath: string, options?: { readonly recursive?: boolean }): Promise<void> {
    await this.fsOps.mkdir(dirPath, options);
  }

  async writeFileAtomic(
    filePath: string,
    data: string | Uint8Array,
    options?: I18nWriteFileOptions
  ): Promise<void> {
    const signal = options?.signal;
    signal?.throwIfAborted();

    const resolvedFile = path.resolve(filePath);
    const parentDir = path.dirname(resolvedFile);

    if (options?.rootDir !== undefined) {
      if (filePath.split(/[\\/]/).includes('..')) {
        throw new Error('Target path escapes the allowed root directory.');
      }
      const resolvedRoot = path.resolve(options.rootDir);
      const lexRel = path.relative(resolvedRoot, resolvedFile);
      if (
        lexRel === '' ||
        lexRel === '..' ||
        lexRel.startsWith(`..${path.sep}`) ||
        path.isAbsolute(lexRel)
      ) {
        throw new Error('Target path escapes the allowed root directory.');
      }

      const rootInfo = await resolveCanonicalWithMissingSuffix(
        options.rootDir,
        this.fsOps.realpath,
        this.fsOps.lstat
      );
      const parentInfo = await resolveCanonicalWithMissingSuffix(
        parentDir,
        this.fsOps.realpath,
        this.fsOps.lstat
      );
      const canonicalRel = path.relative(rootInfo.canonicalPath, parentInfo.existingPrefix);
      const isContained =
        canonicalRel === '' ||
        (canonicalRel !== '..' &&
          !canonicalRel.startsWith(`..${path.sep}`) &&
          !path.isAbsolute(canonicalRel));
      const isSameMissingAncestor = parentInfo.existingPrefix === rootInfo.existingPrefix;
      if (!isContained && !isSameMissingAncestor) {
        throw new Error('Target path escapes the allowed root directory.');
      }
    }

    signal?.throwIfAborted();
    await this.fsOps.mkdir(parentDir, { recursive: true });
    signal?.throwIfAborted();

    const baseName = path.basename(resolvedFile);
    const tmpPath = path.join(
      parentDir,
      `.${baseName}.tmp.${Date.now()}_${process.pid}_${crypto.randomBytes(6).toString('hex')}`
    );

    const handles: {
      tmp: fsPromises.FileHandle | null;
      staging: fsPromises.FileHandle | null;
    } = { tmp: null, staging: null };
    let tmpCreated = false;
    let stagingPath: string | null = null;
    let stagingCreated = false;

    try {
      handles.tmp = await this.fsOps.open(tmpPath, 'wx');
      tmpCreated = true;
      await handles.tmp.writeFile(data);
      await handles.tmp.sync();
      const openTmp = handles.tmp;
      handles.tmp = null;
      await openTmp.close();

      let delay = this.initialBackoffMs;
      for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
        try {
          await this.fsOps.rename(tmpPath, resolvedFile);
          return;
        } catch (err: unknown) {
          const code = getErrnoCode(err);
          if (code === 'EXDEV') {
            signal?.throwIfAborted();
            stagingPath = path.join(
              parentDir,
              `.${baseName}.tmp.${Date.now()}_${process.pid}_exdev_${crypto.randomBytes(6).toString('hex')}`
            );
            handles.staging = await this.fsOps.open(stagingPath, 'wx');
            stagingCreated = true;
            await handles.staging.writeFile(data);
            await handles.staging.sync();
            const openStaging = handles.staging;
            handles.staging = null;
            await openStaging.close();

            await this.renameWithLockRetry(stagingPath, resolvedFile, signal);
            stagingCreated = false;

            try {
              await this.fsOps.unlink(tmpPath);
            } catch (unlinkErr: unknown) {
              if (getErrnoCode(unlinkErr) !== 'ENOENT') {
                // Committed write succeeded; ignore best-effort source temp cleanup failure
              }
            }
            tmpCreated = false;
            return;
          }

          if (code === 'EPERM') {
            await this.ensureWritableTarget(resolvedFile);
          }
          const isLockError = code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
          if (isLockError && attempt < this.maxRetries) {
            signal?.throwIfAborted();
            await this.sleepWithSignal(delay + this.jitterFn(), signal);
            delay *= 2;
            continue;
          }
          throw err;
        }
      }
    } catch (err: unknown) {
      if (handles.staging !== null) {
        const openStaging = handles.staging;
        handles.staging = null;
        try {
          await openStaging.close();
        } catch {
          // Preserve original error
        }
      }
      if (handles.tmp !== null) {
        const openTmp = handles.tmp;
        handles.tmp = null;
        try {
          await openTmp.close();
        } catch {
          // Preserve original error
        }
      }
      if (stagingCreated && stagingPath !== null) {
        try {
          await this.fsOps.unlink(stagingPath);
        } catch (unlinkErr: unknown) {
          if (getErrnoCode(unlinkErr) !== 'ENOENT') {
            // Preserve original error
          }
        }
      }
      if (tmpCreated) {
        try {
          await this.fsOps.unlink(tmpPath);
        } catch (unlinkErr: unknown) {
          if (getErrnoCode(unlinkErr) !== 'ENOENT') {
            // Preserve original error
          }
        }
      }
      throw err;
    }
  }
}
