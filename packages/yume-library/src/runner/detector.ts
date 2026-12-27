import * as path from 'node:path';
import { StandardEnvironmentPaths, type IEnvironmentPaths } from '@yumeshelf/engine';
import type { LibraryLogger } from '../logger.js';
import type { ILibraryFileSystem } from '../vfs.js';
import type { DetectedRunner } from './types.js';

export interface DetectInstalledRunnersOptions {
  readonly fs?: ILibraryFileSystem;
  readonly envPaths?: IEnvironmentPaths;
  readonly targetPlatform?: NodeJS.Platform;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly signal?: AbortSignal;
  readonly logger?: LibraryLogger;
}

function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { name?: unknown }).name === 'AbortError'
  );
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

async function safeReaddir(
  fs: ILibraryFileSystem | undefined,
  dirPath: string,
  signal?: AbortSignal
): Promise<string[]> {
  signal?.throwIfAborted();
  if (!fs || typeof fs.readdir !== 'function' || !dirPath) {
    return [];
  }
  try {
    const entries = await fs.readdir(dirPath);
    signal?.throwIfAborted();
    return entries.map((entry) => (typeof entry === 'string' ? entry : entry.name));
  } catch (err) {
    signal?.throwIfAborted();
    if (isAbortError(err)) {
      throw err;
    }
    return [];
  }
}

function sanitizeIdSegment(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
}

export async function detectInstalledRunners(
  options: DetectInstalledRunnersOptions = {}
): Promise<DetectedRunner[]> {
  const { fs, signal } = options;
  signal?.throwIfAborted();

  const targetPlatform: NodeJS.Platform = options.targetPlatform ?? process.platform;
  const env: Readonly<Record<string, string | undefined>> = options.env ?? process.env;
  const envPaths: IEnvironmentPaths =
    options.envPaths ??
    new StandardEnvironmentPaths({
      platform: targetPlatform,
      env: options.env ? { ...options.env } : process.env,
    });

  const runners: DetectedRunner[] = [];

  if (targetPlatform === 'win32') {
    runners.push({
      id: 'native-windows',
      name: 'Native Windows Executable',
      mode: 'native',
      path: '',
      isDefault: true,
    });
    return runners;
  }

  const home = envPaths.getHomeDir();
  const xdgDataHome =
    envPaths.getXdgDataHome?.() ||
    env.XDG_DATA_HOME ||
    (home ? path.posix.join(home, '.local', 'share') : '');
  const xdgConfigHome =
    envPaths.getXdgConfigHome?.() ||
    env.XDG_CONFIG_HOME ||
    (home ? path.posix.join(home, '.config') : '');
  const macAppSupport =
    envPaths.getMacApplicationSupportHome?.() ||
    envPaths.getAppSupportDir();

  const pathEnv = env.PATH || '';
  const pathDirs = pathEnv.split(':').filter(Boolean);

  if (targetPlatform === 'darwin') {
    runners.push({
      id: 'native-macos',
      name: 'Native macOS Binary / App Bundle',
      mode: 'native',
      path: '',
      isDefault: true,
    });

    const macWineCandidates: Array<{ idPrefix: string; label: string; bin: string }> = [];
    if (macAppSupport) {
      macWineCandidates.push(
        {
          idPrefix: 'wine-whisky',
          label: 'Whisky Wine',
          bin: path.posix.join(
            macAppSupport,
            'com.isaacmarovitz.Whisky',
            'Libraries',
            'Wine',
            'bin',
            'wine64'
          ),
        },
        {
          idPrefix: 'wine-whisky',
          label: 'Whisky Wine',
          bin: path.posix.join(
            macAppSupport,
            'com.isaacmarovitz.Whisky',
            'Libraries',
            'Wine',
            'bin',
            'wine'
          ),
        }
      );
    }
    macWineCandidates.push(
      {
        idPrefix: 'wine-whisky-app',
        label: 'Whisky Wine',
        bin: '/Applications/Whisky.app/Contents/Resources/Libraries/Wine/bin/wine64',
      },
      {
        idPrefix: 'wine-crossover',
        label: 'CrossOver Wine',
        bin: '/Applications/CrossOver.app/Contents/SharedSupport/CrossOver/bin/wine',
      },
      {
        idPrefix: 'wine-crossover',
        label: 'CrossOver Wine',
        bin: '/Applications/CrossOver.app/Contents/SharedSupport/CrossOver/bin/wine64',
      },
      {
        idPrefix: 'wine-crossover-loader',
        label: 'CrossOver Wine',
        bin: '/Applications/CrossOver.app/Contents/SharedSupport/CrossOver/CrossOver-Hosted Application/wineloader',
      },
      {
        idPrefix: 'wine-homebrew',
        label: 'Homebrew Wine',
        bin: '/opt/homebrew/bin/wine64',
      },
      {
        idPrefix: 'wine-homebrew',
        label: 'Homebrew Wine',
        bin: '/opt/homebrew/bin/wine',
      },
      {
        idPrefix: 'wine-homebrew',
        label: 'Homebrew Wine',
        bin: '/usr/local/bin/wine64',
      },
      {
        idPrefix: 'wine-homebrew',
        label: 'Homebrew Wine',
        bin: '/usr/local/bin/wine',
      },
      ...pathDirs.map((dir) => ({
        idPrefix: 'wine-path',
        label: 'System Wine',
        bin: path.posix.join(dir, 'wine64'),
      })),
      ...pathDirs.map((dir) => ({
        idPrefix: 'wine-path',
        label: 'System Wine',
        bin: path.posix.join(dir, 'wine'),
      }))
    );

    const seenMacWine = new Set<string>();
    for (const candidate of macWineCandidates) {
      if (seenMacWine.has(candidate.bin)) {
        continue;
      }
      if (await safeExists(fs, candidate.bin, signal)) {
        seenMacWine.add(candidate.bin);
        const hasWine = runners.some((r) => r.mode === 'wine');
        runners.push({
          id: `${candidate.idPrefix}-${path.posix.basename(candidate.bin)}`,
          name: `${candidate.label} (${candidate.bin})`,
          mode: 'wine',
          path: candidate.bin,
          isDefault: !hasWine,
        });
      }
    }

    return runners;
  }

  // Linux runner detection
  runners.push({
    id: 'native-linux',
    name: 'Native Linux Binary / Script',
    mode: 'native',
    path: '',
    isDefault: true,
  });

  // 1. System Wine detection
  const wineCandidates = [
    ...pathDirs.map((dir) => path.posix.join(dir, 'wine')),
    ...pathDirs.map((dir) => path.posix.join(dir, 'wine64')),
    ...(home ? [path.posix.join(home, '.local', 'bin', 'wine')] : []),
    ...(home ? [path.posix.join(home, '.local', 'bin', 'wine64')] : []),
    '/usr/bin/wine',
    '/usr/local/bin/wine',
    '/usr/bin/wine64',
    '/usr/local/bin/wine64',
  ];

  const seenWinePaths = new Set<string>();
  for (const cand of wineCandidates) {
    if (seenWinePaths.has(cand)) {
      continue;
    }
    if (await safeExists(fs, cand, signal)) {
      seenWinePaths.add(cand);
      runners.push({
        id: `wine-${path.posix.basename(cand)}`,
        name: `System Wine (${cand})`,
        mode: 'wine',
        path: cand,
        isDefault: !runners.some((r) => r.mode === 'wine'),
      });
      break;
    }
  }

  // 2. Steam Proton detection
  const protonScanDirs = [
    ...(home ? [path.posix.join(home, '.steam', 'root', 'compatibilitytools.d')] : []),
    ...(xdgDataHome ? [path.posix.join(xdgDataHome, 'Steam', 'compatibilitytools.d')] : []),
    ...(home
      ? [
          path.posix.join(
            home,
            '.var',
            'app',
            'com.valvesoftware.Steam',
            '.local',
            'share',
            'Steam',
            'compatibilitytools.d'
          ),
          path.posix.join(
            home,
            '.var',
            'app',
            'com.valvesoftware.Steam',
            '.steam',
            'root',
            'compatibilitytools.d'
          ),
        ]
      : []),
    ...(xdgDataHome ? [path.posix.join(xdgDataHome, 'Steam', 'steamapps', 'common')] : []),
    ...(home ? [path.posix.join(home, '.steam', 'steam', 'steamapps', 'common')] : []),
    ...(home
      ? [
          path.posix.join(
            home,
            '.var',
            'app',
            'com.valvesoftware.Steam',
            '.local',
            'share',
            'Steam',
            'steamapps',
            'common'
          ),
        ]
      : []),
  ];

  const seenScanDirs = new Set<string>();
  const seenProtonPaths = new Set<string>();
  for (const scanDir of protonScanDirs) {
    if (!scanDir || seenScanDirs.has(scanDir)) {
      continue;
    }
    seenScanDirs.add(scanDir);
    if (!(await safeExists(fs, scanDir, signal))) {
      continue;
    }
    const entries = await safeReaddir(fs, scanDir, signal);
    for (const entry of entries) {
      const protonExecutable = path.posix.join(scanDir, entry, 'proton');
      if (
        !seenProtonPaths.has(protonExecutable) &&
        (await safeExists(fs, protonExecutable, signal))
      ) {
        seenProtonPaths.add(protonExecutable);
        runners.push({
          id: `proton-${sanitizeIdSegment(entry)}`,
          name: `Steam Proton (${entry})`,
          mode: 'proton',
          path: protonExecutable,
          version: entry,
        });
      }
    }
  }

  // 3. UMU Launcher detection
  const umuCandidates = [
    ...pathDirs.map((dir) => path.posix.join(dir, 'umu-run')),
    ...(home ? [path.posix.join(home, '.local', 'bin', 'umu-run')] : []),
    '/usr/bin/umu-run',
    '/usr/local/bin/umu-run',
  ];

  const seenUmu = new Set<string>();
  for (const cand of umuCandidates) {
    if (seenUmu.has(cand)) {
      continue;
    }
    seenUmu.add(cand);
    if (await safeExists(fs, cand, signal)) {
      runners.push({
        id: 'umu-launcher',
        name: `UMU Launcher (${cand})`,
        mode: 'umu',
        path: cand,
      });
      break;
    }
  }

  // 4. Bottles, Lutris & Heroic runners detection
  const runnerDirs = [
    ...(xdgDataHome ? [path.posix.join(xdgDataHome, 'bottles', 'runners')] : []),
    ...(home
      ? [
          path.posix.join(
            home,
            '.var',
            'app',
            'com.usebottles.bottles',
            'data',
            'bottles',
            'runners'
          ),
        ]
      : []),
    ...(xdgDataHome ? [path.posix.join(xdgDataHome, 'lutris', 'runners', 'wine')] : []),
    ...(home
      ? [
          path.posix.join(
            home,
            '.var',
            'app',
            'net.lutris.Lutris',
            'data',
            'lutris',
            'runners',
            'wine'
          ),
        ]
      : []),
    ...(xdgConfigHome
      ? [
          path.posix.join(xdgConfigHome, 'heroic', 'tools', 'wine'),
          path.posix.join(xdgConfigHome, 'heroic', 'tools', 'proton'),
        ]
      : []),
    ...(home
      ? [
          path.posix.join(
            home,
            '.var',
            'app',
            'com.heroicgameslauncher.hgl',
            'config',
            'heroic',
            'tools',
            'wine'
          ),
          path.posix.join(
            home,
            '.var',
            'app',
            'com.heroicgameslauncher.hgl',
            'config',
            'heroic',
            'tools',
            'proton'
          ),
        ]
      : []),
  ];

  const seenRunnerDirs = new Set<string>();
  for (const runnersDir of runnerDirs) {
    if (!runnersDir || seenRunnerDirs.has(runnersDir)) {
      continue;
    }
    seenRunnerDirs.add(runnersDir);
    if (!(await safeExists(fs, runnersDir, signal))) {
      continue;
    }
    const entries = await safeReaddir(fs, runnersDir, signal);
    for (const entry of entries) {
      const binCandidates = [
        path.posix.join(runnersDir, entry, 'bin', 'wine'),
        path.posix.join(runnersDir, entry, 'bin', 'wine64'),
        path.posix.join(runnersDir, entry, 'proton'),
      ];
      for (const bin of binCandidates) {
        if (
          !seenWinePaths.has(bin) &&
          !seenProtonPaths.has(bin) &&
          (await safeExists(fs, bin, signal))
        ) {
          const isProton = bin.endsWith('proton');
          if (isProton) {
            seenProtonPaths.add(bin);
            runners.push({
              id: `custom-proton-${sanitizeIdSegment(entry)}`,
              name: `Custom Proton (${entry})`,
              mode: 'proton',
              path: bin,
              version: entry,
            });
          } else {
            seenWinePaths.add(bin);
            runners.push({
              id: `custom-wine-${sanitizeIdSegment(entry)}`,
              name: `Wine Runner (${entry})`,
              mode: 'wine',
              path: bin,
              version: entry,
            });
          }
          break;
        }
      }
    }
  }

  return runners;
}
