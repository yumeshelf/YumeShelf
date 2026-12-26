import { LibraryError } from '../errors.js';
import { safeLog, type LibraryLogger } from '../logger.js';
import type { ILibraryFileSystem, LibraryFileHandle, LibraryFileStat } from '../vfs.js';

export interface AtomicWriteOptions {
  readonly fs: ILibraryFileSystem;
  readonly tmpSuffix?: string;
  readonly retryCount?: number;
  readonly retryDelayMs?: number;
  readonly logger?: LibraryLogger;
}

export interface QuarantineFileOptions {
  readonly fs: ILibraryFileSystem;
  readonly nowProvider?: () => number;
  readonly nextQuarantineSequence?: () => number;
  readonly logger?: LibraryLogger;
}

export interface BackupRecoveryOptions<T> {
  readonly fs: ILibraryFileSystem;
  readonly retryCount?: number;
  readonly retryDelayMs?: number;
  readonly hasLoadedBefore?: boolean;
  readonly validate?: (raw: unknown) => raw is T;
  readonly onBackupRestored?: (recovered: T) => void | Promise<void>;
  readonly nowProvider?: () => number;
  readonly nextQuarantineSequence?: () => number;
  readonly logger?: LibraryLogger;
}

export type BackupRecoveryResult<T> =
  | { readonly status: 'ok'; readonly data: T }
  | { readonly status: 'cold-start' }
  | { readonly status: 'restored'; readonly data: T }
  | {
      readonly status: 'degraded';
      readonly reason: 'zero-byte-file' | 'read-error' | 'invalid-shape' | 'missing-after-load';
      readonly error?: unknown;
      readonly backupError?: unknown;
    };

function getErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function getParentDir(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const lastSlash = normalized.lastIndexOf('/');
  if (lastSlash < 0) return '.';
  if (lastSlash === 0) return '/';
  const candidate = normalized.slice(0, lastSlash);
  if (/^[A-Za-z]:$/.test(candidate)) {
    return `${candidate}/`;
  }
  return candidate;
}

function createRandomHexSuffix(): string {
  const g = globalThis as { crypto?: { getRandomValues?: (arr: Uint8Array) => Uint8Array } };
  if (typeof g.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(6);
    g.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return Math.random().toString(16).slice(2, 14).padEnd(12, '0');
}

function getProcessPid(): number {
  const g = globalThis as { process?: { pid?: number } };
  return typeof g.process?.pid === 'number' ? g.process.pid : 0;
}

async function ensureWritable(
  targetPath: string,
  fsAdapter: ILibraryFileSystem
): Promise<void> {
  if (typeof fsAdapter.stat !== 'function' || typeof fsAdapter.chmod !== 'function') {
    return;
  }
  try {
    const stat = await fsAdapter.stat(targetPath);
    if (typeof stat?.mode === 'number' && (stat.mode & 0o222) === 0) {
      await fsAdapter.chmod(targetPath, stat.mode | 0o200);
    }
  } catch {
    // Ignore ENOENT or stat errors; rename/unlink will surface real failure
  }
}

async function renameWithRetry(
  src: string,
  dest: string,
  maxAttempts: number,
  initialBackoffMs: number,
  fsAdapter: ILibraryFileSystem
): Promise<void> {
  if (typeof fsAdapter.rename !== 'function') {
    throw new LibraryError('INVALID_ARGUMENT', 'fs adapter does not implement rename');
  }
  const safeMax = Number.isFinite(maxAttempts) ? Math.max(1, Math.trunc(maxAttempts)) : 5;
  const clampedInitialDelay = Number.isFinite(initialBackoffMs)
    ? Math.max(1, Math.trunc(initialBackoffMs))
    : 50;
  let delay = clampedInitialDelay;

  for (let attempt = 1; attempt <= safeMax; attempt++) {
    try {
      await fsAdapter.rename(src, dest);
      return;
    } catch (err: unknown) {
      const code = getErrorCode(err);
      if (code === 'EXDEV') {
        if (typeof fsAdapter.copyFile !== 'function' || typeof fsAdapter.open !== 'function') {
          throw err;
        }
        const stagingPath = `${dest}.tmp.${Date.now()}_${getProcessPid()}_exdev_${createRandomHexSuffix()}`;
        let handle: LibraryFileHandle | null = null;
        try {
          await fsAdapter.copyFile(src, stagingPath);
          await ensureWritable(stagingPath, fsAdapter);
          handle = await fsAdapter.open(stagingPath, 'r+');
          await handle.sync();
          const openHandle = handle;
          handle = null;
          await openHandle.close();

          let destDelay = clampedInitialDelay;
          let destRenameSuccess = false;
          let destRenameErr: unknown;

          for (let destAttempt = 1; destAttempt <= safeMax; destAttempt++) {
            try {
              await fsAdapter.rename(stagingPath, dest);
              destRenameSuccess = true;
              break;
            } catch (subErr: unknown) {
              destRenameErr = subErr;
              const subCode = getErrorCode(subErr);
              if (subCode === 'EPERM') {
                await ensureWritable(dest, fsAdapter);
              }
              const isLock = subCode === 'EBUSY' || subCode === 'EPERM' || subCode === 'EACCES';
              if (isLock && destAttempt < safeMax) {
                const jitter = Math.floor(Math.random() * 25);
                await new Promise<void>((resolve) => setTimeout(resolve, destDelay + jitter));
                destDelay *= 2;
                continue;
              }
              break;
            }
          }

          if (!destRenameSuccess) {
            throw destRenameErr;
          }

          await ensureWritable(src, fsAdapter);
          if (typeof fsAdapter.unlink === 'function') {
            try {
              await fsAdapter.unlink(src);
            } catch {
              // Secondary cleanup failure must not mask successful EXDEV rename
            }
          }
          return;
        } catch (copyErr: unknown) {
          if (handle !== null) {
            const openHandle = handle;
            handle = null;
            try {
              await openHandle.close();
            } catch {
              // Suppress secondary close error
            }
          }
          await ensureWritable(stagingPath, fsAdapter);
          if (typeof fsAdapter.unlink === 'function') {
            try {
              await fsAdapter.unlink(stagingPath);
            } catch {
              // Suppress secondary unlink error
            }
          }
          throw copyErr;
        }
      }

      if (code === 'EPERM') {
        await ensureWritable(dest, fsAdapter);
      }
      const isLockError = code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
      if (isLockError && attempt < safeMax) {
        const jitter = Math.floor(Math.random() * 25);
        await new Promise<void>((resolve) => setTimeout(resolve, delay + jitter));
        delay *= 2;
        continue;
      }
      throw err;
    }
  }
}

export async function writeAtomicString(
  filePath: string,
  content: string,
  options: AtomicWriteOptions
): Promise<void> {
  const fsAdapter = options.fs;
  const parentDir = getParentDir(filePath);

  await fsAdapter.mkdir?.(parentDir, { recursive: true });

  if (typeof fsAdapter.rename !== 'function') {
    await fsAdapter.writeFile(filePath, content);
    return;
  }

  const tmpSuffix = options.tmpSuffix || `tmp.${getProcessPid()}.${Date.now()}.${createRandomHexSuffix()}`;
  const tmpPath = `${filePath}.${tmpSuffix}`;
  const maxAttempts = Math.max(1, (options.retryCount ?? 4) + 1);
  const initialBackoffMs = options.retryDelayMs ?? 50;

  let handle: LibraryFileHandle | undefined;
  try {
    if (typeof fsAdapter.open === 'function') {
      handle = await fsAdapter.open(tmpPath, 'w');
      await handle.writeFile(content, 'utf8');
      await handle.sync();
      const openHandle = handle;
      handle = undefined;
      await openHandle.close();
    } else {
      await fsAdapter.writeFile(tmpPath, content);
    }

    await renameWithRetry(tmpPath, filePath, maxAttempts, initialBackoffMs, fsAdapter);
  } catch (error: unknown) {
    if (handle) {
      const openHandle = handle;
      handle = undefined;
      try {
        await openHandle.close();
      } catch {
        // Safely suppress secondary close errors while rethrowing primary error
      }
    }
    try {
      await fsAdapter.unlink?.(tmpPath);
    } catch {
      // Safely suppress secondary unlink errors while rethrowing primary error
    }
    throw error;
  }
}

export async function writeAtomicJson(
  filePath: string,
  data: unknown,
  options: AtomicWriteOptions
): Promise<void> {
  const json = JSON.stringify(data, null, 2);
  await writeAtomicString(filePath, json, options);
}

export async function writeAtomicJsonWithBackup(
  filePath: string,
  data: unknown,
  options: AtomicWriteOptions
): Promise<void> {
  const json = JSON.stringify(data, null, 2);
  await writeAtomicString(filePath, json, options);

  try {
    await writeAtomicString(`${filePath}.bak`, json, options);
  } catch (backupErr: unknown) {
    safeLog(
      options.logger,
      'warn',
      '[SHARED_IO][BACKUP_WRITE_FAIL] Failed to update rolling .bak snapshot:',
      () => ({ filePath, error: backupErr })
    );
  }
}

let quarantineSequence = 0;

export async function quarantineCorruptFile(
  filePath: string,
  options: QuarantineFileOptions
): Promise<string | null> {
  const fsAdapter = options.fs;
  const nowMs = typeof options.nowProvider === 'function' ? options.nowProvider() : Date.now();
  const seq =
    typeof options.nextQuarantineSequence === 'function'
      ? options.nextQuarantineSequence()
      : ++quarantineSequence;
  const quarantinePath = `${filePath}.corrupt.${nowMs}.${seq}`;
  try {
    if (typeof fsAdapter.rename === 'function') {
      await fsAdapter.rename(filePath, quarantinePath);
    } else if (typeof fsAdapter.copyFile === 'function') {
      await fsAdapter.copyFile(filePath, quarantinePath);
      await fsAdapter.unlink?.(filePath);
    } else if (typeof fsAdapter.readFile === 'function') {
      const raw = await fsAdapter.readFile(filePath, 'utf8');
      await fsAdapter.writeFile(quarantinePath, raw);
      await fsAdapter.unlink?.(filePath);
    } else {
      throw new LibraryError('IO_ERROR', 'No rename or copyFile available on fs adapter');
    }
    return quarantinePath;
  } catch (quarantineErr: unknown) {
    safeLog(
      options.logger,
      'warn',
      '[SHARED_IO][QUARANTINE_FAIL] Failed to quarantine corrupt file:',
      () => ({ filePath, error: quarantineErr })
    );
    return null;
  }
}

export async function readJsonWithRetry<T = unknown>(
  filePath: string,
  options: {
    readonly fs: ILibraryFileSystem;
    readonly retryCount?: number;
    readonly retryDelayMs?: number;
  }
): Promise<T> {
  const fsAdapter = options.fs;
  if (typeof fsAdapter.readFile !== 'function') {
    throw new LibraryError('INVALID_ARGUMENT', 'fs adapter does not implement readFile');
  }

  const retryCount = options.retryCount ?? 3;
  const retryDelayMs = options.retryDelayMs ?? 40;

  let attempt = 0;
  while (true) {
    try {
      const content = await fsAdapter.readFile(filePath, 'utf8');
      if (!content?.trim()) {
        throw new LibraryError('STORAGE_READ_FAILED', `Unexpected empty JSON file: ${filePath}`);
      }
      return JSON.parse(content) as T;
    } catch (err: unknown) {
      if (getErrorCode(err) === 'ENOENT') {
        throw err;
      }
      attempt++;
      if (attempt <= retryCount) {
        await new Promise<void>((resolve) => setTimeout(resolve, retryDelayMs));
        continue;
      }
      throw err;
    }
  }
}

export async function readJsonWithBackupRecovery<T = unknown>(
  filePath: string,
  options: BackupRecoveryOptions<T>
): Promise<BackupRecoveryResult<T>> {
  const fsAdapter = options.fs;
  const statFn: ((p: string) => Promise<LibraryFileStat>) | null =
    typeof fsAdapter.stat === 'function' ? (p) => fsAdapter.stat!(p) : null;

  const quarantineOptions: QuarantineFileOptions = {
    fs: fsAdapter,
    ...(options.nowProvider ? { nowProvider: options.nowProvider } : {}),
    ...(options.nextQuarantineSequence ? { nextQuarantineSequence: options.nextQuarantineSequence } : {}),
    ...(options.logger ? { logger: options.logger } : {}),
  };

  const tryRecoverFromBackup = async (
    primaryReason: 'cold-start' | 'zero-byte-file' | 'read-error' | 'invalid-shape' | 'missing-after-load',
    primaryError?: unknown
  ): Promise<BackupRecoveryResult<T>> => {
    const bakPath = `${filePath}.bak`;

    if (statFn) {
      try {
        const bakStats = await statFn(bakPath);
        if (bakStats?.size === 0) {
          return {
            status: 'degraded',
            reason: primaryReason === 'cold-start' ? 'zero-byte-file' : primaryReason,
            error: primaryError,
            backupError: new Error('Backup file is 0 bytes'),
          };
        }
      } catch (bakStatErr: unknown) {
        if (getErrorCode(bakStatErr) === 'ENOENT') {
          if (primaryReason === 'cold-start') {
            return { status: 'cold-start' };
          }
          return {
            status: 'degraded',
            reason: primaryReason,
            error: primaryError,
            backupError: bakStatErr,
          };
        }
      }
    }

    let bakRaw: unknown;
    try {
      bakRaw = await readJsonWithRetry<unknown>(bakPath, {
        fs: fsAdapter,
        retryCount: options.retryCount,
        retryDelayMs: options.retryDelayMs,
      });
    } catch (backupErr: unknown) {
      if (getErrorCode(backupErr) === 'ENOENT' && primaryReason === 'cold-start') {
        return { status: 'cold-start' };
      }
      return {
        status: 'degraded',
        reason: primaryReason === 'cold-start' ? 'read-error' : primaryReason,
        error: primaryError,
        backupError: backupErr,
      };
    }

    if (options.validate && !options.validate(bakRaw)) {
      return {
        status: 'degraded',
        reason: primaryReason === 'cold-start' ? 'invalid-shape' : primaryReason,
        error: primaryError,
        backupError: new Error('Invalid backup JSON root shape: expected plain object'),
      };
    }

    try {
      await writeAtomicJson(filePath, bakRaw, {
        fs: fsAdapter,
        retryCount: options.retryCount,
        retryDelayMs: options.retryDelayMs,
        logger: options.logger,
      });
    } catch (restoreWriteErr: unknown) {
      return {
        status: 'degraded',
        reason: 'read-error',
        error: primaryError,
        backupError: restoreWriteErr,
      };
    }

    if (options.onBackupRestored) {
      await options.onBackupRestored(bakRaw as T);
    }

    return { status: 'restored', data: bakRaw as T };
  };

  const handlePrimaryMissing = async (enoentErr: unknown): Promise<BackupRecoveryResult<T>> => {
    if (options.hasLoadedBefore) {
      return tryRecoverFromBackup('missing-after-load', enoentErr);
    }
    return tryRecoverFromBackup('cold-start', enoentErr);
  };

  if (statFn) {
    try {
      const stats = await statFn(filePath);
      if (stats?.size === 0) {
        await quarantineCorruptFile(filePath, quarantineOptions);
        return tryRecoverFromBackup('zero-byte-file');
      }
    } catch (statErr: unknown) {
      if (getErrorCode(statErr) === 'ENOENT') {
        return handlePrimaryMissing(statErr);
      }
    }
  }

  let raw: unknown;
  try {
    raw = await readJsonWithRetry<unknown>(filePath, {
      fs: fsAdapter,
      retryCount: options.retryCount,
      retryDelayMs: options.retryDelayMs,
    });
  } catch (err: unknown) {
    if (getErrorCode(err) === 'ENOENT') {
      return handlePrimaryMissing(err);
    }
    await quarantineCorruptFile(filePath, quarantineOptions);
    return tryRecoverFromBackup('read-error', err);
  }

  if (options.validate && !options.validate(raw)) {
    await quarantineCorruptFile(filePath, quarantineOptions);
    return tryRecoverFromBackup(
      'invalid-shape',
      new Error('Invalid JSON root shape: expected plain object')
    );
  }

  return { status: 'ok', data: raw as T };
}

export function createSerializedQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let pending: Promise<void> = Promise.resolve();

  return function enqueue<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      pending = pending
        .then(async () => {
          try {
            const result = await task();
            resolve(result);
          } catch (err: unknown) {
            reject(err);
          }
        })
        .catch(() => {
          // Guaranteed error isolation for subsequent tasks
        });
    });
  };
}
