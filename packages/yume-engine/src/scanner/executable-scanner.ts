/// <reference types="node" />
import * as path from 'node:path';
import { MachOInspector } from '../binary/index.js';
import { AppBundleInspector } from '../bundle/index.js';
import { NodeFileSystemProvider } from '../fs/node-fs-provider.js';
import type { EngineLogger, IFileHandle, IFileSystem, PlatformType } from '../types.js';
import { isAbortError } from '../utils/abort.js';
import { createConcurrencyLimiter, type ConcurrencyLimiter } from '../utils/concurrency-limiter.js';
import { NOOP_LOGGER } from '../utils/noop-logger.js';

export const DEFAULT_MAX_SCAN_CONCURRENCY = 16;

const EXECUTABLE_SUBSTRING_BLACKLIST = [
  'crashhandler',
  'crashpad',
  'notification',
  'unins',
  'updater',
  'ffmpeg',
  'dnspy',
  'gifski',
  'nircmd',
  'unitycrash',
  'createdump',
  'gameupdate',
];

const EXECUTABLE_STEM_BLACKLIST = new Set([
  'patch',
  'patcher',
  'prereq',
  'redist',
  'vcredist',
  'dxsetup',
  'directx',
  'config',
  'setup',
  'install',
  'uninstall',
  'configure',
  'dxwebsetup',
]);

export const WRAPPER_DIRECTORY_NAMES: ReadonlySet<string> = new Set([
  'app',
  'bin',
  'binaries',
  'build',
  'data',
  'game',
  'games',
  'linux',
  'linux64',
  'release',
  'runtime',
  'win32',
  'win64',
  'windows',
  'www',
  'x64',
  'x86',
  'x86_64',
]);

export interface ScannerDirEntry {
  readonly name: string;
  isFile(): boolean;
  isDirectory?(): boolean;
  isSymbolicLink?(): boolean;
}

export interface ScannerStatResult {
  readonly size?: number;
  readonly mode?: number;
  isFile(): boolean;
  isDirectory?(): boolean;
  readonly mtimeMs?: number;
}

export interface ScannerFileHandle {
  read(
    offsetOrBuffer: number | Buffer,
    lengthOrOffset?: number,
    length?: number,
    position?: number
  ): Promise<Buffer | { bytesRead: number; buffer?: Buffer }>;
  readFile?(options?: { encoding?: BufferEncoding }): Promise<string | Buffer>;
  close?(): Promise<void>;
}

export interface ScannerFileSystem {
  readdir(dirPath: string, options?: { withFileTypes?: boolean }): Promise<readonly ScannerDirEntry[]>;
  stat?(filePath: string): Promise<ScannerStatResult>;
  access?(filePath: string): Promise<void>;
  exists?(filePath: string): Promise<boolean>;
  readFile?(filePath: string, encoding?: BufferEncoding): Promise<string | Buffer>;
  open?(filePath: string, flags?: string): Promise<ScannerFileHandle>;
}

export interface ExecutableCandidate {
  name: string;
  platform: PlatformType;
  resolvedExePath?: string;
}

export interface CandidateGame {
  folderPath: string;
  exePath: string;
  engineExePath?: string;
  platform: PlatformType;
}

export interface DetailedScanResult {
  candidates: CandidateGame[];
  hadRootError: boolean;
  unreadableDirs: string[];
}

export interface ScanOptions {
  maxScanConcurrency?: number;
  signal?: AbortSignal;
  logger?: EngineLogger;
  limiter?: ConcurrencyLimiter;
}

function getPathImpl(targetPlatform: NodeJS.Platform): typeof path.posix {
  return targetPlatform === 'win32' ? path.win32 : path.posix;
}

function getFolderBaseName(folderPath: string): string {
  if (typeof folderPath !== 'string' || !folderPath.trim()) {
    return '';
  }
  const trimmed = folderPath.trim().replace(/\\/g, '/');
  const driveMatch = trimmed.match(/^([A-Za-z]:)\/*$/);
  if (driveMatch) {
    return driveMatch[1];
  }
  if (/^\/+$/.test(trimmed)) {
    return '/';
  }
  const withoutTrailing = trimmed.replace(/\/+$/, '');
  const lastSlash = withoutTrailing.lastIndexOf('/');
  return lastSlash !== -1 ? withoutTrailing.slice(lastSlash + 1) : withoutTrailing;
}

function isInvalidEntryName(name: string): boolean {
  return !name || name === '.' || name === '..' || /[\\/\0\r\n]/.test(name);
}

function isAppBundleName(name: string): boolean {
  return name.length > 4 && name.toLowerCase().endsWith('.app');
}

export function normalizePathForComparison(
  targetPath: string,
  targetPlatform: NodeJS.Platform = process.platform
): string {
  const raw = String(targetPath || '').trim();
  if (!raw) return '';
  if (targetPlatform === 'win32') {
    return path.win32.resolve(raw).replace(/[\\/]+/g, '\\').toLowerCase();
  }
  const resolved = path.posix.resolve(raw).replace(/[\\/]+/g, '/');
  if (targetPlatform === 'darwin') {
    return resolved.normalize('NFC').toLowerCase();
  }
  return resolved;
}

export function isDescendantPath(
  parentPath: string,
  childPath: string,
  targetPlatform: NodeJS.Platform = process.platform
): boolean {
  if (
    typeof parentPath !== 'string' ||
    typeof childPath !== 'string' ||
    !parentPath.trim() ||
    !childPath.trim() ||
    /\0|\r|\n/.test(parentPath) ||
    /\0|\r|\n/.test(childPath)
  ) {
    return false;
  }
  const pathImpl = targetPlatform === 'win32' ? path.win32 : path.posix;
  const normParent =
    targetPlatform === 'darwin' ? parentPath.normalize('NFC').toLowerCase() : parentPath;
  const normChild =
    targetPlatform === 'darwin' ? childPath.normalize('NFC').toLowerCase() : childPath;
  const relative = pathImpl.relative(normParent, normChild);
  return (
    Boolean(relative) &&
    relative !== '..' &&
    !relative.startsWith(`..${pathImpl.sep}`) &&
    !pathImpl.isAbsolute(relative)
  );
}

export function isBlacklistedExecutableName(
  name: string,
  targetPlatform: NodeJS.Platform = process.platform
): boolean {
  if (name.startsWith('.')) return true;
  if (EXECUTABLE_SUBSTRING_BLACKLIST.some((token) => name.includes(token))) {
    return true;
  }
  const pathImpl = getPathImpl(targetPlatform);
  const ext = pathImpl.extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  if (EXECUTABLE_STEM_BLACKLIST.has(stem)) {
    return true;
  }
  return (
    stem.startsWith('patch_') ||
    stem.startsWith('patch-') ||
    stem.startsWith('patch.') ||
    stem.endsWith('_patch') ||
    stem.endsWith('-patch') ||
    stem.startsWith('redist_') ||
    stem.startsWith('redist-') ||
    stem.startsWith('vcredist') ||
    stem.startsWith('prereq')
  );
}

/**
 * Matches executables that should still appear in Hidden Items with reason 'auto'
 * instead of being silently dropped from discovery.
 */
export function isAutoHiddenExecutable(
  exePath: string,
  targetPlatform: NodeJS.Platform = process.platform
): boolean {
  if (typeof exePath !== 'string' || !exePath.trim()) return false;
  const normalized = exePath.replace(/\\/g, '/').toLowerCase();
  const segments = normalized.split('/');
  const fileName = segments[segments.length - 1] || '';
  const pathImpl = getPathImpl(targetPlatform);
  const ext = pathImpl.extname(fileName);
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;
  if (stem.startsWith('vc_redist')) {
    return true;
  }
  return segments.slice(0, -1).some((segment) => segment === 'bepinex');
}

export function resolveEffectiveEngineExePath(record: {
  exePath: string;
  engineExePath?: string;
}): string {
  const engineExe = typeof record.engineExePath === 'string' ? record.engineExePath.trim() : '';
  return engineExe || record.exePath;
}

export function adaptFileSystem(
  fs: ScannerFileSystem | IFileSystem | undefined | null,
  signal?: AbortSignal
): IFileSystem {
  if (!fs) {
    return new NodeFileSystemProvider();
  }
  return {
    async stat(filePath: string) {
      if (typeof fs.stat !== 'function') {
        throw new Error('stat is not supported by provided fs');
      }
      const s = await fs.stat(filePath);
      return {
        size: typeof s.size === 'number' ? s.size : 0,
        isDirectory: () => (typeof s.isDirectory === 'function' ? s.isDirectory() : false),
        isFile: () => s.isFile(),
        mtimeMs: s.mtimeMs,
      };
    },
    async readdir(dirPath: string): Promise<string[]> {
      const entries = await fs.readdir(dirPath);
      return entries.map((entry) => (typeof entry === 'string' ? entry : entry.name));
    },
    async exists(filePath: string): Promise<boolean> {
      if (typeof fs.exists === 'function') {
        return fs.exists(filePath);
      }
      const accessFn = 'access' in fs && typeof fs.access === 'function' ? fs.access.bind(fs) : null;
      if (accessFn) {
        try {
          await accessFn(filePath);
          return true;
        } catch (err) {
          if (isAbortError(err, signal)) throw err;
          return false;
        }
      }
      if (typeof fs.stat === 'function') {
        try {
          await fs.stat(filePath);
          return true;
        } catch (err) {
          if (isAbortError(err, signal)) throw err;
          return false;
        }
      }
      return false;
    },
    async readFile(filePath: string, encoding?: BufferEncoding): Promise<string | Buffer> {
      if (typeof fs.readFile === 'function') {
        return fs.readFile(filePath, encoding);
      }
      if (typeof fs.open === 'function') {
        const handle = await fs.open(filePath, 'r');
        try {
          if ('readFile' in handle && typeof handle.readFile === 'function') {
            return await handle.readFile({ encoding });
          }
          const stat = typeof fs.stat === 'function' ? await fs.stat(filePath) : { size: 0 };
          const size = typeof stat.size === 'number' ? stat.size : 0;
          if (typeof handle.read === 'function') {
            const readResult = await handle.read(0, size);
            const buf = Buffer.isBuffer(readResult) ? readResult : Buffer.alloc(0);
            return encoding ? buf.toString(encoding) : buf;
          }
        } finally {
          await handle.close?.();
        }
      }
      throw new Error('readFile is not supported by provided fs');
    },
    async open(filePath: string): Promise<IFileHandle> {
      if (typeof fs.open === 'function') {
        const handle = await fs.open(filePath, 'r');
        if (typeof handle.read === 'function') {
          return {
            read: async (offset: number, length: number): Promise<Buffer> => {
              if (handle.read.length === 2) {
                const res = await handle.read(offset, length);
                return Buffer.isBuffer(res) ? res : Buffer.alloc(0);
              }
              const buf = Buffer.alloc(length);
              const readPosix = handle.read as ScannerFileHandle['read'];
              const res = await readPosix(buf, 0, length, offset);
              if (Buffer.isBuffer(res)) {
                return res;
              }
              return buf.subarray(0, res.bytesRead);
            },
            close: async (): Promise<void> => {
              await handle.close?.();
            },
          };
        }
      }
      if (typeof fs.readFile === 'function') {
        const content = await fs.readFile(filePath);
        const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
        return {
          read: async (offset: number, length: number): Promise<Buffer> => {
            return buf.subarray(offset, Math.min(offset + length, buf.length));
          },
          close: async (): Promise<void> => {},
        };
      }
      throw new Error('open is not supported by provided fs');
    },
  };
}

export async function resolveAppBundleExecutable(
  bundlePath: string,
  fs: ScannerFileSystem | IFileSystem | undefined | null,
  targetPlatform: NodeJS.Platform = process.platform,
  signal?: AbortSignal,
  logger: EngineLogger = NOOP_LOGGER
): Promise<string | null> {
  signal?.throwIfAborted();
  if (typeof bundlePath !== 'string' || !bundlePath.trim() || /\0|\r|\n/.test(bundlePath)) {
    return null;
  }

  const pathImpl = getPathImpl(targetPlatform);
  const adaptedFs = adaptFileSystem(fs, signal);

  let resolvedExePath: string | null = null;
  try {
    const bundleInfo = await AppBundleInspector.fromPath(bundlePath, adaptedFs);
    if (bundleInfo?.executablePath) {
      if (isDescendantPath(bundlePath, bundleInfo.executablePath, targetPlatform)) {
        resolvedExePath = bundleInfo.executablePath;
      } else {
        logger.debug?.('skipped_app_bundle_exe', { reason: 'outside-bundle' });
      }
    }
  } catch (err) {
    if (isAbortError(err, signal)) throw err;
    resolvedExePath = null;
  }

  if (resolvedExePath) {
    return resolvedExePath;
  }

  signal?.throwIfAborted();
  const baseName = pathImpl.basename(bundlePath);
  const bundleStem = baseName.replace(/\.app$/i, '').trim();
  if (isInvalidEntryName(bundleStem)) {
    logger.debug?.('skipped_app_bundle_exe', { reason: 'invalid-bundle-stem' });
    return null;
  }

  const fallbackPath = pathImpl.join(bundlePath, 'Contents', 'MacOS', bundleStem);
  if (!isDescendantPath(bundlePath, fallbackPath, targetPlatform)) {
    logger.debug?.('skipped_app_bundle_exe', { reason: 'outside-bundle' });
    return null;
  }

  try {
    if (await adaptedFs.exists(fallbackPath)) {
      return fallbackPath;
    }
  } catch (err) {
    if (isAbortError(err, signal)) throw err;
    return null;
  }

  return null;
}

export async function isRecognizedExecutable(
  entry: ScannerDirEntry,
  folderPath: string,
  fs: ScannerFileSystem | IFileSystem | undefined | null,
  targetPlatform: NodeJS.Platform = process.platform,
  options?: { signal?: AbortSignal; logger?: EngineLogger }
): Promise<{ isExecutable: boolean; platform: PlatformType; resolvedExePath?: string }> {
  const signal = options?.signal;
  const logger = options?.logger ?? NOOP_LOGGER;
  signal?.throwIfAborted();

  const pathImpl = getPathImpl(targetPlatform);
  const entryName = typeof entry.name === 'string' ? entry.name : '';

  if (
    targetPlatform === 'darwin' &&
    typeof entry.isDirectory === 'function' &&
    entry.isDirectory() &&
    isAppBundleName(entryName)
  ) {
    if (typeof entry.isSymbolicLink === 'function' && entry.isSymbolicLink()) {
      logger.debug?.('skipped_app_bundle_entry', { reason: 'symlink' });
      return { isExecutable: false, platform: 'windows' };
    }
    if (isInvalidEntryName(entryName)) {
      logger.debug?.('skipped_app_bundle_entry', { reason: 'invalid-entry-name' });
      return { isExecutable: false, platform: 'windows' };
    }
    const bundlePath = pathImpl.join(folderPath, entryName);
    if (!isDescendantPath(folderPath, bundlePath, targetPlatform)) {
      logger.debug?.('skipped_app_bundle_entry', { reason: 'outside-folder' });
      return { isExecutable: false, platform: 'windows' };
    }
    const resolvedExePath = await resolveAppBundleExecutable(
      bundlePath,
      fs,
      targetPlatform,
      signal,
      logger
    );
    return {
      isExecutable: true,
      platform: 'macos',
      ...(resolvedExePath ? { resolvedExePath } : {}),
    };
  }

  if (!entry.isFile()) return { isExecutable: false, platform: 'windows' };

  const name = entryName.toLowerCase();
  if (isBlacklistedExecutableName(name, targetPlatform)) {
    return { isExecutable: false, platform: 'windows' };
  }

  if (name.endsWith('.exe')) {
    return { isExecutable: true, platform: 'windows' };
  }

  if (
    name.endsWith('.x86_64') ||
    name.endsWith('.x86') ||
    name.endsWith('.appimage') ||
    name.endsWith('.sh')
  ) {
    return { isExecutable: true, platform: 'linux' };
  }

  const ext = pathImpl.extname(name);
  if (!ext && targetPlatform !== 'win32') {
    if (isInvalidEntryName(entryName)) {
      return { isExecutable: false, platform: 'windows' };
    }
    const fullPath = pathImpl.join(folderPath, entryName);
    if (!isDescendantPath(folderPath, fullPath, targetPlatform)) {
      return { isExecutable: false, platform: 'windows' };
    }

    if (targetPlatform === 'darwin') {
      const hasOpen = typeof fs?.open === 'function';
      const hasReadFile = typeof fs?.readFile === 'function';
      if (!hasOpen && !hasReadFile) {
        return { isExecutable: false, platform: 'windows' };
      }
      if (typeof fs?.stat !== 'function') {
        return { isExecutable: false, platform: 'windows' };
      }
      try {
        signal?.throwIfAborted();
        const stats = await fs.stat(fullPath);
        const mode = stats && 'mode' in stats ? stats.mode : undefined;
        if (typeof mode === 'number' && (mode & 0o111) !== 0) {
          const adaptedFs = adaptFileSystem(fs, signal);
          const macho = await MachOInspector.fromPath(fullPath, adaptedFs);
          if (macho) {
            return { isExecutable: true, platform: 'macos' };
          }
        }
      } catch (err) {
        if (isAbortError(err, signal)) throw err;
      }
      return { isExecutable: false, platform: 'windows' };
    }

    if (typeof fs?.stat === 'function') {
      try {
        signal?.throwIfAborted();
        const stats = await fs.stat(fullPath);
        const mode = stats && 'mode' in stats ? stats.mode : undefined;
        if (typeof mode === 'number' && (mode & 0o111) !== 0) {
          return { isExecutable: true, platform: 'linux' };
        }
      } catch (err) {
        if (isAbortError(err, signal)) throw err;
      }
    }
  }

  return { isExecutable: false, platform: 'windows' };
}

export function pickPreferredExecutable(
  currentPath: string,
  executableEntries: ExecutableCandidate[],
  targetPlatform: NodeJS.Platform = process.platform
): { exePath: string; platform: PlatformType } | null {
  if (executableEntries.length === 0) return null;

  const pathImpl = getPathImpl(targetPlatform);
  const folderName = pathImpl.basename(currentPath).toLowerCase();
  const isConfigOrSetup = (name: string): boolean => {
    const lower = name.toLowerCase();
    return (
      lower.startsWith('config.') ||
      lower.startsWith('setup.') ||
      lower.startsWith('setting.') ||
      lower.startsWith('settings.') ||
      lower.startsWith('configure.') ||
      lower.startsWith('install.') ||
      lower.startsWith('uninstall.') ||
      lower.startsWith('patch.') ||
      lower.startsWith('patcher.') ||
      lower.startsWith('update.') ||
      lower.startsWith('updater.') ||
      lower.startsWith('gameupdate')
    );
  };

  const nonConfig = executableEntries.filter((e) => !isConfigOrSetup(e.name));
  const pool = nonConfig.length > 0 ? nonConfig : executableEntries;

  const formatResult = (preferred: ExecutableCandidate) => ({
    exePath: preferred.resolvedExePath || pathImpl.join(currentPath, preferred.name),
    platform: preferred.platform,
  });

  if (targetPlatform === 'darwin') {
    const isAppBundle = (e: ExecutableCandidate) =>
      e.platform === 'macos' && e.name.toLowerCase().endsWith('.app');

    const isStandaloneMachO = (e: ExecutableCandidate) =>
      e.platform === 'macos' && !e.name.toLowerCase().endsWith('.app');

    const isLauncherScript = (e: ExecutableCandidate) => {
      const lower = e.name.toLowerCase();
      return lower === 'start.sh' || lower === 'launch.sh';
    };

    const matchesFolder = (e: ExecutableCandidate) => {
      if (!folderName) return false;
      const lowerName = e.name.toLowerCase();
      let stem = lowerName;
      if (lowerName.endsWith('.app')) {
        stem = lowerName.slice(0, -4);
      } else {
        const ext = pathImpl.extname(lowerName);
        if (ext) {
          stem = lowerName.slice(0, -ext.length);
        }
      }
      return stem === folderName || lowerName.includes(folderName) || folderName.includes(stem);
    };

    const tier1 = pool.find((e) => isAppBundle(e) && matchesFolder(e));
    if (tier1) return formatResult(tier1);

    const tier2 = pool.find((e) => isAppBundle(e));
    if (tier2) return formatResult(tier2);

    const tier3 = pool.find((e) => isStandaloneMachO(e) && matchesFolder(e));
    if (tier3) return formatResult(tier3);

    const tier4 = pool.find((e) => isStandaloneMachO(e));
    if (tier4) return formatResult(tier4);

    const tier5 = pool.find((e) => isLauncherScript(e));
    if (tier5) return formatResult(tier5);

    const tier6Matching = pool.find((e) => matchesFolder(e));
    if (tier6Matching) return formatResult(tier6Matching);
    const tier6Standard = pool.find((e) => e.name.toLowerCase() === 'game.exe');
    if (tier6Standard) return formatResult(tier6Standard);
    return formatResult(pool[0]);
  }

  const isHostNative = (candidate: ExecutableCandidate) => {
    if (targetPlatform === 'win32') return candidate.platform === 'windows';
    return candidate.platform === 'linux';
  };

  const isNativeStandard = (name: string) => {
    const lower = name.toLowerCase();
    if (targetPlatform === 'win32') {
      return lower === 'game.exe';
    }
    return (
      lower === 'game.x86_64' ||
      lower === 'start.sh' ||
      lower === 'run.sh' ||
      lower === 'launch.sh' ||
      lower === 'apprun' ||
      lower === 'game.appimage' ||
      lower === 'game.sh'
    );
  };

  const tier1 = pool.find((e) => isHostNative(e) && e.name.toLowerCase().includes(folderName));
  if (tier1) return formatResult(tier1);

  const tier2Standard = pool.find((e) => isHostNative(e) && isNativeStandard(e.name));
  if (tier2Standard) return formatResult(tier2Standard);
  const tier2First = pool.find((e) => isHostNative(e));
  if (tier2First) return formatResult(tier2First);

  const tier3 = pool.find((e) => e.name.toLowerCase().includes(folderName));
  if (tier3) return formatResult(tier3);

  const tier4Standard = pool.find((e) => e.name.toLowerCase() === 'game.exe');
  if (tier4Standard) return formatResult(tier4Standard);

  return formatResult(pool[0]);
}

export function shouldPromoteWrapperDirectory(
  currentPath: string,
  childFolderPath: string,
  libraryPath: string,
  targetPlatform: NodeJS.Platform = process.platform
): boolean {
  if (
    normalizePathForComparison(currentPath, targetPlatform) ===
    normalizePathForComparison(libraryPath, targetPlatform)
  ) {
    return false;
  }
  const childLeaf = getFolderBaseName(childFolderPath).toLowerCase();
  return WRAPPER_DIRECTORY_NAMES.has(childLeaf);
}

export async function collectGameCandidatesDetailed(
  fs: ScannerFileSystem,
  libraryPath: string,
  currentPath: string,
  depth: number,
  maxDepth: number,
  targetPlatform: NodeJS.Platform = process.platform,
  options?: ScanOptions
): Promise<DetailedScanResult> {
  const signal = options?.signal;
  const logger = options?.logger ?? NOOP_LOGGER;
  const maxScanConcurrency = options?.maxScanConcurrency ?? DEFAULT_MAX_SCAN_CONCURRENCY;
  const limiter = options?.limiter ?? createConcurrencyLimiter(maxScanConcurrency);
  const pathImpl = getPathImpl(targetPlatform);

  signal?.throwIfAborted();

  if (isAppBundleName(currentPath)) {
    return { candidates: [], hadRootError: false, unreadableDirs: [] };
  }

  const isRoot =
    depth === 0 ||
    normalizePathForComparison(currentPath, targetPlatform) ===
      normalizePathForComparison(libraryPath, targetPlatform);

  let entries: readonly ScannerDirEntry[];
  try {
    entries = await limiter.run(() => fs.readdir(currentPath, { withFileTypes: true }), signal);
  } catch (err) {
    if (isAbortError(err, signal)) throw err;
    return {
      candidates: [],
      hadRootError: isRoot,
      unreadableDirs: [currentPath],
    };
  }

  // 1. Recurse into child directories first up to maxDepth
  let nestedCandidates: CandidateGame[] = [];
  let nestedUnreadableDirs: string[] = [];
  if (depth < maxDepth) {
    const appBundles: Array<{ entry: ScannerDirEntry; childPath: string }> = [];
    const normalDirs: Array<{ entry: ScannerDirEntry; childPath: string }> = [];

    for (const entry of entries) {
      const isDir =
        typeof entry.isDirectory === 'function' ? entry.isDirectory() : Boolean(entry.isDirectory);
      if (!isDir) {
        continue;
      }
      const isSymlink = typeof entry.isSymbolicLink === 'function' && entry.isSymbolicLink();
      if (isSymlink) {
        logger.debug?.('skipped_scan_dir_entry', { reason: 'symlink' });
        continue;
      }
      const name = typeof entry.name === 'string' ? entry.name : '';
      if (isInvalidEntryName(name)) {
        logger.debug?.('skipped_scan_dir_entry', { reason: 'invalid-entry-name' });
        continue;
      }
      const childPath = pathImpl.join(currentPath, name);
      if (!isDescendantPath(currentPath, childPath, targetPlatform)) {
        logger.debug?.('skipped_scan_dir_entry', { reason: 'outside-current-dir' });
        continue;
      }

      if (isAppBundleName(name)) {
        appBundles.push({ entry, childPath });
      } else {
        normalDirs.push({ entry, childPath });
      }
    }

    const bundleCandidates: CandidateGame[] = [];
    for (const { childPath: bundlePath } of appBundles) {
      signal?.throwIfAborted();
      let resolvedExePath: string | null = null;
      try {
        resolvedExePath = await limiter.run(
          () => resolveAppBundleExecutable(bundlePath, fs, targetPlatform, signal, logger),
          signal
        );
      } catch (err) {
        if (isAbortError(err, signal)) throw err;
        resolvedExePath = null;
      }

      if (resolvedExePath) {
        bundleCandidates.push({
          folderPath: bundlePath,
          exePath: resolvedExePath,
          platform: 'macos',
        });
      } else {
        logger.warn?.(
          `[SCANNER][WARN] Unresolvable .app bundle at "${bundlePath}": executable missing or unreadable`,
          { bundlePath }
        );
      }
    }

    const nestedResults = await Promise.all(
      normalDirs.map(({ childPath }) => {
        signal?.throwIfAborted();
        return collectGameCandidatesDetailed(
          fs,
          libraryPath,
          childPath,
          depth + 1,
          maxDepth,
          targetPlatform,
          { maxScanConcurrency, signal, logger, limiter }
        );
      })
    );
    nestedCandidates = [...nestedResults.flatMap((r) => r.candidates), ...bundleCandidates];
    nestedUnreadableDirs = nestedResults.flatMap((r) => r.unreadableDirs);
  }

  // 2. Check direct executables in the current directory (filtering out .app bundles to avoid duplicate I/O)
  let directCandidate: CandidateGame | null = null;
  if (!isRoot) {
    const candidateEntries = entries.filter((entry) => {
      const isDir =
        typeof entry.isDirectory === 'function'
          ? entry.isDirectory()
          : Boolean(entry.isDirectory ?? !entry.isFile?.());
      const name = typeof entry.name === 'string' ? entry.name : '';
      return !(isDir && isAppBundleName(name));
    });

    const recognizedList = await Promise.all(
      candidateEntries.map(async (entry): Promise<ExecutableCandidate | null> => {
        signal?.throwIfAborted();
        const rec = await limiter.run(
          () =>
            isRecognizedExecutable(entry, currentPath, fs, targetPlatform, {
              signal,
              logger,
            }),
          signal
        );
        if (!rec.isExecutable) return null;
        const candidate: ExecutableCandidate = {
          name: entry.name,
          platform: rec.platform,
        };
        if (rec.resolvedExePath) {
          candidate.resolvedExePath = rec.resolvedExePath;
        }
        return candidate;
      })
    );
    const executableEntries = recognizedList.filter((e): e is ExecutableCandidate => e !== null);
    if (executableEntries.length > 0) {
      const preferred = pickPreferredExecutable(currentPath, executableEntries, targetPlatform);
      if (preferred) {
        directCandidate = {
          folderPath: currentPath,
          exePath: preferred.exePath,
          platform: preferred.platform,
        };
      }
    }
  }

  // 3. Resolution Matrix:
  // Case A: Multiple independent game subtrees (N >= 2)
  if (nestedCandidates.length >= 2) {
    return { candidates: nestedCandidates, hadRootError: false, unreadableDirs: nestedUnreadableDirs };
  }

  // Case B: Exactly 1 child candidate (N = 1)
  if (nestedCandidates.length === 1) {
    if (directCandidate) {
      const isNativeMacPreserved =
        targetPlatform === 'darwin' &&
        nestedCandidates[0].platform === 'macos' &&
        directCandidate.platform !== 'macos';
      if (!isNativeMacPreserved) {
        const nestedEngineExePath = nestedCandidates[0].engineExePath || nestedCandidates[0].exePath;
        return {
          candidates: [
            {
              ...directCandidate,
              engineExePath: nestedEngineExePath,
            },
          ],
          hadRootError: false,
          unreadableDirs: nestedUnreadableDirs,
        };
      }
      return { candidates: nestedCandidates, hadRootError: false, unreadableDirs: nestedUnreadableDirs };
    }
    if (
      !isRoot &&
      shouldPromoteWrapperDirectory(currentPath, nestedCandidates[0].folderPath, libraryPath, targetPlatform)
    ) {
      return {
        candidates: [
          {
            folderPath: currentPath,
            exePath: nestedCandidates[0].exePath,
            ...(nestedCandidates[0].engineExePath
              ? { engineExePath: nestedCandidates[0].engineExePath }
              : {}),
            platform: nestedCandidates[0].platform,
          },
        ],
        hadRootError: false,
        unreadableDirs: nestedUnreadableDirs,
      };
    }
    return { candidates: nestedCandidates, hadRootError: false, unreadableDirs: nestedUnreadableDirs };
  }

  // Case C: No child games (N = 0)
  if (directCandidate) {
    return { candidates: [directCandidate], hadRootError: false, unreadableDirs: nestedUnreadableDirs };
  }

  return { candidates: [], hadRootError: false, unreadableDirs: nestedUnreadableDirs };
}

export async function collectGameCandidates(
  fs: ScannerFileSystem,
  libraryPath: string,
  currentPath: string,
  depth: number,
  maxDepth: number,
  targetPlatform: NodeJS.Platform = process.platform,
  options?: ScanOptions
): Promise<CandidateGame[]> {
  return (
    await collectGameCandidatesDetailed(
      fs,
      libraryPath,
      currentPath,
      depth,
      maxDepth,
      targetPlatform,
      options
    )
  ).candidates;
}

export function dedupeCandidates(
  candidates: CandidateGame[],
  targetPlatform: NodeJS.Platform = process.platform
): CandidateGame[] {
  const unique = new Map<string, CandidateGame>();
  for (const candidate of candidates) {
    unique.set(normalizePathForComparison(candidate.folderPath, targetPlatform), candidate);
  }
  return [...unique.values()];
}
