import * as path from 'node:path';
import {
  MachOInspector,
  StandardEnvironmentPaths,
  resolveAppBundleExecutable,
  resolveBundleRoot,
  type IEnvironmentPaths,
  type IFileHandle,
  type IFileSystem,
} from '@yumeshelf/engine';
import { LibraryError } from '../errors.js';
import { safeLog, type LibraryLogger } from '../logger.js';
import type { ILibraryFileSystem } from '../vfs.js';
import {
  normalizeGameRunnerConfig,
  type DetectedRunner,
  type GameRunnerConfig,
  type GlobalRunnerSettings,
  type PosixPermissionOptions,
  type ResolvedLaunchParameters,
  type RunnerMode,
  type RunnerTargetPlatform,
} from './types.js';

export interface ResolveGameLaunchOptions {
  readonly fs?: ILibraryFileSystem;
  readonly envPaths?: IEnvironmentPaths;
  readonly targetPlatform?: NodeJS.Platform;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly signal?: AbortSignal;
  readonly logger?: LibraryLogger;
}

const UNSAFE_PATH_CHAR_RE = /[\0\r\n]/;

function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { name?: unknown }).name === 'AbortError'
  );
}

function getErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function toBuffer(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) {
    return chunk;
  }
  if (chunk instanceof Uint8Array) {
    return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  if (typeof chunk === 'string') {
    return Buffer.from(chunk, 'utf8');
  }
  return Buffer.alloc(0);
}

function adaptLibraryFsToEngineFs(
  fs: ILibraryFileSystem,
  signal?: AbortSignal
): IFileSystem {
  return {
    async exists(targetPath: string): Promise<boolean> {
      signal?.throwIfAborted();
      try {
        if (typeof fs.exists === 'function') {
          const exists = await fs.exists(targetPath);
          signal?.throwIfAborted();
          return Boolean(exists);
        }
        if (typeof fs.access === 'function') {
          await fs.access(targetPath);
          signal?.throwIfAborted();
          return true;
        }
        if (typeof fs.stat === 'function') {
          await fs.stat(targetPath);
          signal?.throwIfAborted();
          return true;
        }
        return false;
      } catch (err) {
        signal?.throwIfAborted();
        if (isAbortError(err)) {
          throw err;
        }
        return false;
      }
    },

    async stat(
      targetPath: string
    ): Promise<{ size: number; isDirectory(): boolean; isFile(): boolean; mtimeMs?: number }> {
      signal?.throwIfAborted();
      if (typeof fs.stat !== 'function') {
        throw new LibraryError('IO_ERROR', 'fs adapter does not implement stat');
      }
      try {
        const st = await fs.stat(targetPath);
        signal?.throwIfAborted();
        return {
          size: typeof st.size === 'number' ? st.size : 0,
          isFile: () => (typeof st.isFile === 'function' ? st.isFile() : false),
          isDirectory: () => (typeof st.isDirectory === 'function' ? st.isDirectory() : false),
          ...(typeof st.mtimeMs === 'number' ? { mtimeMs: st.mtimeMs } : {}),
        };
      } catch (err) {
        signal?.throwIfAborted();
        if (isAbortError(err)) {
          throw err;
        }
        throw err;
      }
    },

    async readdir(dirPath: string): Promise<string[]> {
      signal?.throwIfAborted();
      if (typeof fs.readdir !== 'function') {
        return [];
      }
      const entries = await fs.readdir(dirPath);
      signal?.throwIfAborted();
      return entries.map((entry) => (typeof entry === 'string' ? entry : entry.name));
    },

    async readFile(filePath: string, encoding?: BufferEncoding): Promise<string | Buffer> {
      signal?.throwIfAborted();
      if (typeof fs.readFile === 'function') {
        const data =
          encoding !== undefined
            ? await fs.readFile(filePath, encoding)
            : await fs.readFile(filePath);
        signal?.throwIfAborted();
        return data;
      }
      if (typeof fs.open === 'function') {
        const handle = await fs.open(filePath, 'r');
        try {
          signal?.throwIfAborted();
          if (typeof handle.readFile === 'function') {
            const raw =
              encoding !== undefined
                ? await handle.readFile({ encoding })
                : await handle.readFile();
            signal?.throwIfAborted();
            return raw;
          }
          if (typeof handle.read === 'function') {
            const chunks: Buffer[] = [];
            let offset = 0;
            const chunkSize = 65536;
            while (true) {
              signal?.throwIfAborted();
              const target = Buffer.alloc(chunkSize);
              const res = await handle.read(target, 0, chunkSize, offset);
              const buf = normalizeHandleReadResult(res, target);
              if (buf.length === 0) {
                break;
              }
              chunks.push(buf);
              offset += buf.length;
              if (buf.length < chunkSize) {
                break;
              }
            }
            const combined = Buffer.concat(chunks);
            return encoding !== undefined ? combined.toString(encoding) : combined;
          }
        } finally {
          if (typeof handle.close === 'function') {
            await handle.close().catch(() => {});
          }
        }
      }
      throw new LibraryError('IO_ERROR', 'fs adapter does not implement readFile');
    },

    async open(filePath: string): Promise<IFileHandle> {
      signal?.throwIfAborted();
      if (typeof fs.open !== 'function') {
        throw new LibraryError('IO_ERROR', 'fs adapter does not implement open');
      }
      const handle = await fs.open(filePath, 'r');
      try {
        signal?.throwIfAborted();
        if (typeof handle.read !== 'function' && typeof handle.readFile !== 'function') {
          throw new LibraryError('IO_ERROR', 'file handle does not support read');
        }
      } catch (err) {
        if (typeof handle.close === 'function') {
          await handle.close().catch(() => {});
        }
        throw err;
      }

      return {
        async read(offset: number, length: number): Promise<Buffer> {
          signal?.throwIfAborted();
          const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.trunc(offset)) : 0;
          const safeLength = Number.isFinite(length) ? Math.max(0, Math.trunc(length)) : 0;
          if (typeof handle.read === 'function') {
            const targetBuffer = Buffer.alloc(safeLength);
            const res = await handle.read(targetBuffer, 0, safeLength, safeOffset);
            signal?.throwIfAborted();
            return normalizeHandleReadResult(res, targetBuffer);
          }
          if (typeof handle.readFile === 'function') {
            try {
              const raw = await handle.readFile();
              signal?.throwIfAborted();
              const buf = toBuffer(raw);
              return buf.subarray(safeOffset, safeOffset + safeLength);
            } finally {
              if (typeof handle.close === 'function') {
                await handle.close().catch(() => {});
              }
            }
          }
          return Buffer.alloc(0);
        },

        async close(): Promise<void> {
          if (typeof handle.close === 'function') {
            await handle.close();
          }
        },
      };
    },
  };
}

function normalizeHandleReadResult(
  res: Buffer | Uint8Array | { bytesRead: number; buffer?: Uint8Array | Buffer },
  targetBuffer: Buffer
): Buffer {
  if (Buffer.isBuffer(res)) {
    return res;
  }
  if (res instanceof Uint8Array) {
    return Buffer.from(res.buffer, res.byteOffset, res.byteLength);
  }
  if (res && typeof res === 'object' && 'bytesRead' in res) {
    const bytesRead = Number.isFinite(res.bytesRead)
      ? Math.max(0, Math.trunc(res.bytesRead))
      : 0;
    const backing = res.buffer ?? targetBuffer;
    const buf = toBuffer(backing);
    return buf.subarray(0, bytesRead);
  }
  return Buffer.alloc(0);
}

async function safeExists(
  fs: ILibraryFileSystem | undefined,
  targetPath: string,
  signal?: AbortSignal
): Promise<boolean> {
  signal?.throwIfAborted();
  if (!fs || !targetPath) {
    return false;
  }
  try {
    if (typeof fs.exists === 'function') {
      const exists = await fs.exists(targetPath);
      signal?.throwIfAborted();
      return Boolean(exists);
    }
    if (typeof fs.access === 'function') {
      await fs.access(targetPath);
      signal?.throwIfAborted();
      return true;
    }
    if (typeof fs.stat === 'function') {
      await fs.stat(targetPath);
      signal?.throwIfAborted();
      return true;
    }
    return false;
  } catch (err) {
    signal?.throwIfAborted();
    if (isAbortError(err)) {
      throw err;
    }
    return false;
  }
}

export function isLinuxExecutable(
  filePath: string,
  targetPlatform?: NodeJS.Platform
): boolean {
  const pathApi = targetPlatform === 'win32' ? path.win32 : path.posix;
  const lower = filePath.toLowerCase();
  return (
    lower.endsWith('.x86_64') ||
    lower.endsWith('.x86') ||
    lower.endsWith('.appimage') ||
    lower.endsWith('.sh') ||
    !pathApi.extname(lower)
  );
}

export async function ensurePosixExecutablePermissions(
  filePath: string,
  options?: PosixPermissionOptions
): Promise<void> {
  const targetPlatform = options?.targetPlatform ?? process.platform;
  if (targetPlatform !== 'linux' && targetPlatform !== 'darwin') {
    return;
  }
  options?.signal?.throwIfAborted();
  const fs = options?.fs;
  if (!fs) {
    return;
  }

  let isExecutable = false;
  if (typeof fs.access === 'function') {
    try {
      await fs.access(filePath, 1);
      isExecutable = true;
    } catch (err) {
      options?.signal?.throwIfAborted();
      if (isAbortError(err)) {
        throw err;
      }
      isExecutable = false;
    }
  } else if (typeof fs.stat === 'function') {
    try {
      const stat = await fs.stat(filePath);
      if (typeof stat?.mode === 'number' && (stat.mode & 0o111) !== 0) {
        isExecutable = true;
      }
    } catch (err) {
      options?.signal?.throwIfAborted();
      if (isAbortError(err)) {
        throw err;
      }
      isExecutable = false;
    }
  }

  if (isExecutable) {
    return;
  }

  options?.signal?.throwIfAborted();
  if (typeof fs.chmod !== 'function') {
    return;
  }

  let nextMode = 0o755;
  if (typeof fs.stat === 'function') {
    try {
      const stat = await fs.stat(filePath);
      if (typeof stat?.mode === 'number') {
        nextMode = (stat.mode & 0o777) | 0o100;
      }
    } catch (err) {
      options?.signal?.throwIfAborted();
      if (isAbortError(err)) {
        throw err;
      }
      nextMode = 0o755;
    }
  }

  options?.signal?.throwIfAborted();
  try {
    await fs.chmod(filePath, nextMode);
  } catch (err) {
    options?.signal?.throwIfAborted();
    if (isAbortError(err)) {
      throw err;
    }
    safeLog(options?.logger, 'warn', '[GAME-RUNNER] Could not set executable permission', () => ({
      reason: getErrorCode(err) ?? 'chmod-failed',
    }));
  }
}

function classifyInitialRunnerMode(
  game: { platform?: string; exePath: string },
  runnerConfig: GameRunnerConfig | undefined,
  globalSettings: GlobalRunnerSettings | undefined,
  targetPlatform: NodeJS.Platform
): RunnerMode | null {
  if (runnerConfig?.mode && runnerConfig.mode !== 'auto') {
    return runnerConfig.mode;
  }

  const isMacAppPath =
    targetPlatform === 'darwin' && Boolean(resolveBundleRoot(game.exePath));
  const isTargetMacos = game.platform === 'macos' || isMacAppPath;
  if (isTargetMacos) {
    return 'native';
  }

  const isTargetLinux =
    game.platform === 'linux' ||
    (targetPlatform !== 'darwin' &&
      (isLinuxExecutable(game.exePath, targetPlatform) ||
        (!game.exePath.toLowerCase().endsWith('.exe') && targetPlatform === 'linux')));
  if (isTargetLinux) {
    return globalSettings?.defaultLinuxNativeMode || 'native';
  }

  return null;
}

/**
 * Synchronously determines the runner mode for a game.
 *
 * Note: Synchronous mode resolution cannot inspect binary headers for extensionless
 * standalone Mach-O executables lacking `game.platform: 'macos'` on `darwin`; those
 * are detected asynchronously by `MachOInspector.fromPath` inside `resolveGameLaunch`.
 */
export function determineRunnerMode(
  game: { platform?: string; exePath: string },
  runnerConfig?: GameRunnerConfig,
  globalSettings?: GlobalRunnerSettings,
  detectedRunners: DetectedRunner[] = [],
  options?: Pick<ResolveGameLaunchOptions, 'targetPlatform'>
): RunnerMode {
  const targetPlatform = options?.targetPlatform ?? process.platform;
  const classified = classifyInitialRunnerMode(
    game,
    runnerConfig,
    globalSettings,
    targetPlatform
  );
  if (classified !== null) {
    return classified;
  }

  if (targetPlatform === 'win32') {
    return 'native';
  }

  if (globalSettings?.defaultWindowsExeMode && globalSettings.defaultWindowsExeMode !== 'auto') {
    return globalSettings.defaultWindowsExeMode;
  }

  if (detectedRunners.some((r) => r.mode === 'wine')) {
    return 'wine';
  }
  if (detectedRunners.some((r) => r.mode === 'proton')) {
    return 'proton';
  }
  if (detectedRunners.some((r) => r.mode === 'umu')) {
    return 'umu';
  }

  return 'wine';
}

export async function resolveGameLaunch(
  game: { platform?: string; exePath: string; gameKey?: string },
  runnerConfig?: GameRunnerConfig,
  globalSettings?: GlobalRunnerSettings,
  detectedRunners: DetectedRunner[] = [],
  options: ResolveGameLaunchOptions = {}
): Promise<ResolvedLaunchParameters> {
  const { fs, signal, logger } = options;
  signal?.throwIfAborted();

  if (
    !game ||
    typeof game.exePath !== 'string' ||
    !game.exePath.trim() ||
    UNSAFE_PATH_CHAR_RE.test(game.exePath)
  ) {
    throw new LibraryError('INVALID_ARGUMENT', 'Invalid game executable path');
  }

  const targetPlatform: NodeJS.Platform = options.targetPlatform ?? process.platform;
  const env: Readonly<Record<string, string | undefined>> = options.env ?? process.env;
  const envPaths: IEnvironmentPaths =
    options.envPaths ??
    new StandardEnvironmentPaths({
      platform: targetPlatform,
      env: options.env ? { ...options.env } : process.env,
    });

  const pathApi = targetPlatform === 'win32' ? path.win32 : path.posix;
  const sanitizedConfig = normalizeGameRunnerConfig(runnerConfig, logger);
  const customArgs = sanitizedConfig.customArgs ? [...sanitizedConfig.customArgs] : [];
  const customEnv = sanitizedConfig.customEnv ? { ...sanitizedConfig.customEnv } : {};

  const home = envPaths.getHomeDir();
  const xdgDataHome =
    envPaths.getXdgDataHome?.() ||
    env.XDG_DATA_HOME ||
    (home ? path.posix.join(home, '.local', 'share') : '');

  const isForeignWinAbsolutePath =
    targetPlatform !== 'win32' &&
    path.win32.isAbsolute(game.exePath) &&
    !path.posix.isAbsolute(game.exePath);
  let targetPath = isForeignWinAbsolutePath ? game.exePath : pathApi.resolve(game.exePath);
  let cwd = isForeignWinAbsolutePath ? path.win32.dirname(targetPath) : pathApi.dirname(targetPath);

  const isMacAppPath =
    targetPlatform === 'darwin' && Boolean(resolveBundleRoot(game.exePath));
  const isTargetLinuxInitial =
    game.platform === 'linux' ||
    (targetPlatform !== 'darwin' &&
      (isLinuxExecutable(game.exePath, targetPlatform) ||
        (!game.exePath.toLowerCase().endsWith('.exe') && targetPlatform === 'linux')));

  let resolvedTargetPlatform: RunnerTargetPlatform =
    game.platform === 'macos' || isMacAppPath
      ? 'macos'
      : isTargetLinuxInitial
        ? 'linux'
        : 'windows';

  let mode = determineRunnerMode(
    game,
    sanitizedConfig,
    globalSettings,
    detectedRunners,
    { targetPlatform }
  );

  // macOS bundle & standalone Mach-O detection
  if (targetPlatform === 'darwin') {
    const bundleRoot = resolveBundleRoot(targetPath);
    if (bundleRoot) {
      if (!fs) {
        throw new LibraryError(
          'NOT_FOUND',
          'No executable found inside macOS .app bundle'
        );
      }
      const engineFs = adaptLibraryFsToEngineFs(fs, signal);
      const innerExecutable = await resolveAppBundleExecutable(
        bundleRoot,
        engineFs,
        'darwin',
        signal,
        logger
      );
      signal?.throwIfAborted();
      if (!innerExecutable) {
        throw new LibraryError(
          'NOT_FOUND',
          'No executable found inside macOS .app bundle'
        );
      }
      targetPath = innerExecutable;
      cwd = path.posix.dirname(innerExecutable);
      resolvedTargetPlatform = 'macos';
      if (!sanitizedConfig.mode || sanitizedConfig.mode === 'auto') {
        mode = 'native';
      }
    } else if (
      (!sanitizedConfig.mode || sanitizedConfig.mode === 'auto') &&
      game.platform !== 'macos' &&
      game.platform !== 'linux' &&
      !targetPath.toLowerCase().endsWith('.exe') &&
      fs
    ) {
      const engineFs = adaptLibraryFsToEngineFs(fs, signal);
      const macho = await MachOInspector.fromPath(targetPath, engineFs);
      signal?.throwIfAborted();
      if (macho) {
        mode = 'native';
        resolvedTargetPlatform = 'macos';
      }
    }
  }

  // On Linux running Windows game: auto-fallback from missing wine binary to proton if available
  if (targetPlatform === 'linux' && resolvedTargetPlatform === 'windows' && mode === 'wine') {
    const wineRunner = detectedRunners.find((r) => r.mode === 'wine');
    const wineBin = sanitizedConfig.customRunnerPath || wineRunner?.path;
    const wineExists = wineBin
      ? await safeExists(fs, wineBin, signal)
      : (await safeExists(fs, '/usr/bin/wine', signal)) ||
        (await safeExists(fs, '/usr/local/bin/wine', signal));
    if (!wineExists) {
      const hasProtonRunner = detectedRunners.some((r) => r.mode === 'proton');
      if (hasProtonRunner) {
        mode = 'proton';
      } else if (detectedRunners.length === 0 || !detectedRunners.some((r) => r.mode !== 'native')) {
        throw new LibraryError(
          'NOT_FOUND',
          'No Windows compatibility runner (Wine, Steam Proton, Bottles, or Lutris) was found on this Linux system. Please install Wine or Steam Proton to launch Windows games.'
        );
      }
    }
  }

  // On macOS running Windows game: require customRunnerPath or detected macOS Wine/Whisky/CrossOver binary
  if (targetPlatform === 'darwin' && resolvedTargetPlatform === 'windows' && mode === 'wine') {
    const wineRunner = detectedRunners.find((r) => r.mode === 'wine');
    const wineBin = sanitizedConfig.customRunnerPath || wineRunner?.path;
    if (!wineBin) {
      throw new LibraryError(
        'NOT_FOUND',
        'No Windows compatibility runner (Wine, Whisky, or CrossOver) was found on this macOS system.'
      );
    }
  }

  switch (mode) {
    case 'native': {
      if (
        (targetPlatform === 'linux' || targetPlatform === 'darwin') &&
        (resolvedTargetPlatform === 'linux' || resolvedTargetPlatform === 'macos')
      ) {
        await ensurePosixExecutablePermissions(targetPath, {
          fs,
          targetPlatform,
          signal,
          logger,
        });
      }
      return {
        command: targetPath,
        args: customArgs,
        cwd,
        env: customEnv,
        runnerMode: 'native',
        targetPlatform: resolvedTargetPlatform,
      };
    }

    case 'wine': {
      let wineBin = sanitizedConfig.customRunnerPath;
      if (!wineBin) {
        const wineRunner = detectedRunners.find((r) => r.mode === 'wine');
        wineBin = wineRunner?.path || (targetPlatform === 'darwin' ? '' : 'wine');
      }
      if (!wineBin) {
        throw new LibraryError(
          'NOT_FOUND',
          'No Windows compatibility runner (Wine, Whisky, or CrossOver) was found on this system.'
        );
      }

      const prefixPath =
        sanitizedConfig.winePrefixPath ||
        globalSettings?.defaultWinePrefix ||
        (home ? pathApi.join(home, '.wine') : '');

      const mergedEnv: Record<string, string> = { ...customEnv };
      if (prefixPath) {
        mergedEnv.WINEPREFIX = prefixPath;
      }

      return {
        command: wineBin,
        args: [targetPath, ...customArgs],
        cwd,
        env: mergedEnv,
        runnerMode: 'wine',
        targetPlatform: 'windows',
      };
    }

    case 'proton': {
      let protonBin = sanitizedConfig.protonPath || sanitizedConfig.customRunnerPath;
      if (!protonBin) {
        const protonRunner = detectedRunners.find((r) => r.mode === 'proton');
        protonBin = protonRunner?.path;
      }

      if (!protonBin) {
        throw new LibraryError(
          'NOT_FOUND',
          'Steam Proton was not found on this system. Please specify a protonPath in game configuration or global settings.'
        );
      }

      const compatData =
        sanitizedConfig.winePrefixPath ||
        globalSettings?.defaultWinePrefix ||
        (xdgDataHome ? pathApi.join(xdgDataHome, 'YumeShelf', 'proton-prefix') : '');
      const steamClientPath = home ? pathApi.join(home, '.steam', 'root') : '';

      const mergedEnv: Record<string, string> = {
        STEAM_COMPAT_DATA_PATH: compatData,
        STEAM_COMPAT_CLIENT_INSTALL_PATH: steamClientPath,
        ...customEnv,
      };

      return {
        command: protonBin,
        args: ['run', targetPath, ...customArgs],
        cwd,
        env: mergedEnv,
        runnerMode: 'proton',
        targetPlatform: 'windows',
      };
    }

    case 'umu': {
      let umuBin = sanitizedConfig.customRunnerPath;
      if (!umuBin) {
        const umuRunner = detectedRunners.find((r) => r.mode === 'umu');
        umuBin = umuRunner?.path || 'umu-run';
      }

      return {
        command: umuBin,
        args: [targetPath, ...customArgs],
        cwd,
        env: customEnv,
        runnerMode: 'umu',
        targetPlatform: 'windows',
      };
    }

    case 'custom': {
      if (!sanitizedConfig.customRunnerPath) {
        throw new LibraryError(
          'INVALID_ARGUMENT',
          'Custom runner path is required when runner mode is set to custom.'
        );
      }

      return {
        command: sanitizedConfig.customRunnerPath,
        args: [...customArgs, targetPath],
        cwd,
        env: customEnv,
        runnerMode: 'custom',
        targetPlatform: resolvedTargetPlatform,
      };
    }

    default: {
      return {
        command: targetPath,
        args: customArgs,
        cwd,
        env: customEnv,
        runnerMode: 'native',
        targetPlatform: resolvedTargetPlatform,
      };
    }
  }
}
