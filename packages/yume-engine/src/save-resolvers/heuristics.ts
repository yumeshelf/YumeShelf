import type { FileSystemProvider, ResolvedSaveLocation } from '../types.js';
import {
  baseName,
  isStrictlyContained,
  joinPaths,
  normalizeForSearch,
  sanitizePathComponent,
} from './path-utils.js';

export const SAVE_DIR_NAMES = /^(save|saves|savedata|save_data|savefiles|saved_games|savegames)$/i;
export const GENERIC_SAVE_EXTENSIONS = /\.(sav|save|rpgsave|rmmvsave|rmmzsave|rvdata2|rvdata|rxdata|lsd|dat|sol|ksd|asd|bin|bytes|json|ini)$/i;
const MAX_HEURISTIC_DEPTH = 3;
const MAX_STAT_CONCURRENCY = 8;

/** Strictly for deterministic/heuristic non-empty checks; do not replace `hasRoamingSaveFileEvidence` in flat-Roaming discovery. */
export function hasRealSaveFiles(files?: readonly string[]): boolean {
  return Boolean(files?.some((f) => !/\.(log|ini)$/i.test(f)));
}

const GENERIC_STEMS = new Set([
  'game', 'app', 'play', 'start', 'main', 'launcher', 'client',
  'build', 'windows', 'defaultcompany', 'shipping', 'release',
  'win64', 'win32', 'x64', 'x86', 'setup', 'config'
]);

export interface SaveCandidate {
  path: string;
  confidence: 'high' | 'medium' | 'low' | 'none';
  source: 'override' | 'deterministic' | 'heuristic' | 'appdata' | 'user-profile' | 'wine' | 'none';
  matchedStrategy?: string;
  saveFilePattern?: RegExp;
  files?: string[];
  score?: number;
}

export async function isDirectory(path: string, fs: FileSystemProvider): Promise<boolean> {
  try {
    const stat = await fs.stat(path);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

export async function scanDirectoryForSaveFiles(
  dirPath: string,
  fs: FileSystemProvider,
  pattern: RegExp = GENERIC_SAVE_EXTENSIONS
): Promise<string[]> {
  try {
    if (!(await isDirectory(dirPath, fs))) return [];
    const entries = await fs.readdir(dirPath);
    const flags = pattern.flags.replace(/[gy]/g, '');
    const statelessPattern = flags === pattern.flags ? pattern : new RegExp(pattern.source, flags);
    const matched = entries.filter(
      (entry) => entry && entry === sanitizePathComponent(entry) && statelessPattern.test(entry)
    );
    if (matched.length === 0) return [];

    const isRegularFile = new Array<boolean>(matched.length).fill(false);
    let nextIndex = 0;
    const workerCount = Math.min(MAX_STAT_CONCURRENCY, matched.length);
    const workers: Promise<void>[] = [];
    for (let w = 0; w < workerCount; w++) {
      workers.push(
        (async () => {
          while (nextIndex < matched.length) {
            const idx = nextIndex++;
            const entryPath = joinPaths(dirPath, matched[idx]);
            try {
              const stat = await fs.stat(entryPath);
              isRegularFile[idx] = stat.isFile() === true;
            } catch {
              isRegularFile[idx] = false;
            }
          }
        })()
      );
    }
    await Promise.all(workers);

    return matched.filter((_, i) => isRegularFile[i]);
  } catch {
    return [];
  }
}

async function isContainedSubdir(
  candidate: string,
  foundPath: string,
  realFoundPath: string | null,
  fs: FileSystemProvider
): Promise<boolean> {
  if (!isStrictlyContained(candidate, foundPath)) return false;
  if (!(await isDirectory(candidate, fs))) return false;
  if (fs.realpath) {
    if (realFoundPath === null) return false;
    try {
      const realCandidate = await fs.realpath(candidate);
      if (!isStrictlyContained(realCandidate, realFoundPath)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

async function deepenSaveFolderInternal(
  foundPath: string | null | undefined,
  fs: FileSystemProvider,
  saveFilePattern: RegExp = GENERIC_SAVE_EXTENSIONS,
  knownRootFiles?: readonly string[]
): Promise<string | null | undefined> {
  if (!foundPath) return foundPath;
  try {
    if (!(await isDirectory(foundPath, fs))) return foundPath;

    let realFoundPath: string | null = null;
    if (fs.realpath) {
      try {
        realFoundPath = await fs.realpath(foundPath);
      } catch {
        return foundPath;
      }
    }

    const rootFiles = knownRootFiles ?? (await scanDirectoryForSaveFiles(foundPath, fs, saveFilePattern));
    const rootPopulated = rootFiles.length > 0;

    const shouldDescend = async (candidate: string): Promise<boolean> => {
      if (!(await isContainedSubdir(candidate, foundPath, realFoundPath, fs))) {
        return false;
      }
      if (!rootPopulated) {
        return true;
      }
      const subFiles = await scanDirectoryForSaveFiles(candidate, fs, saveFilePattern);
      return subFiles.length > 0;
    };

    const naniPath = joinPaths(foundPath, 'NaninovelData', 'NaniSaves');
    if (await shouldDescend(naniPath)) return naniPath;

    const subDirs = ['Save', 'Saves', 'SaveGames', 'SaveData', 'savedata', 'saves', 'game_save'];
    for (const sub of subDirs) {
      const candidate = joinPaths(foundPath, sub);
      if (await shouldDescend(candidate)) {
        return candidate;
      }
    }
  } catch {
    // ignore
  }
  return foundPath;
}

export async function deepenSaveFolder(
  foundPath: string | null | undefined,
  fs: FileSystemProvider,
  saveFilePattern: RegExp = GENERIC_SAVE_EXTENSIONS
): Promise<string | null | undefined> {
  return deepenSaveFolderInternal(foundPath, fs, saveFilePattern);
}

export async function rankSaveCandidates(
  candidates: SaveCandidate[],
  fs: FileSystemProvider,
  saveFilePattern: RegExp = GENERIC_SAVE_EXTENSIONS
): Promise<ResolvedSaveLocation | null> {
  if (!candidates || candidates.length === 0) return null;

  const evaluated: SaveCandidate[] = [];

  for (const cand of candidates) {
    if (!cand.path) continue;
    try {
      const hasPrePopulatedFiles = Array.isArray(cand.files);
      if (!(hasPrePopulatedFiles && cand.files!.length > 0)) {
        const exists = await fs.exists(cand.path);
        if (!exists) continue;

        const isDir = await isDirectory(cand.path, fs);
        if (!isDir) continue;
      }

      const candidatePattern = cand.saveFilePattern ?? saveFilePattern;
      const files = hasPrePopulatedFiles
        ? cand.files!
        : await scanDirectoryForSaveFiles(cand.path, fs, candidatePattern);
      
      let baseScore = 0;
      switch (cand.source) {
        case 'override':
          baseScore = 2000;
          break;
        case 'deterministic':
          baseScore = 500;
          break;
        case 'wine':
          baseScore = 400;
          break;
        case 'user-profile':
        case 'appdata':
          baseScore = 300;
          break;
        case 'heuristic':
          baseScore = 100;
          break;
        default:
          baseScore = 50;
      }

      // Slot files bonus: Any candidate with active save data (excluding config/log files) outranks empty or log-only folders
      const populated = hasRealSaveFiles(files);
      const populatedBonus = populated ? 500 : 0;
      const fileBonus = files.length * 20;
      const score = baseScore + populatedBonus + fileBonus;

      const confidence = cand.confidence === 'high' || files.length > 0 ? 'high' : cand.confidence;

      evaluated.push({
        ...cand,
        files,
        score,
        confidence,
      });
    } catch {
      // ignore
    }
  }

  if (evaluated.length === 0) return null;

  // Rank by score descending (stable sort preserves explicit candidate precedence on ties)
  evaluated.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

  const best = evaluated[0];
  const bestPattern = best.saveFilePattern ?? saveFilePattern;
  const deepenedPath = await deepenSaveFolderInternal(best.path, fs, bestPattern, best.files);

  let finalFiles = best.files;
  if (deepenedPath && deepenedPath !== best.path) {
    finalFiles = await scanDirectoryForSaveFiles(deepenedPath, fs, bestPattern);
  }

  return {
    path: deepenedPath || best.path,
    confidence: best.confidence,
    source: best.source,
    matchedStrategy: best.matchedStrategy,
    files: finalFiles,
  };
}

async function checkSaveCandidateDir(
  exeDir: string,
  entryName: string,
  fs: FileSystemProvider
): Promise<ResolvedSaveLocation | null> {
  const fullPath = joinPaths(exeDir, entryName);
  if (!(await isDirectory(fullPath, fs))) return null;

  if (SAVE_DIR_NAMES.test(entryName)) {
    let files = await scanDirectoryForSaveFiles(fullPath, fs);
    const match: ResolvedSaveLocation =
      files.length > 0
        ? {
            path: fullPath,
            confidence: 'high',
            source: 'heuristic',
            files,
          }
        : {
            path: fullPath,
            confidence: 'medium',
            source: 'heuristic',
            files: [],
          };
    const deepenedPath = await deepenSaveFolderInternal(fullPath, fs, GENERIC_SAVE_EXTENSIONS, files);
    if (deepenedPath && deepenedPath !== fullPath) {
      files = await scanDirectoryForSaveFiles(deepenedPath, fs, GENERIC_SAVE_EXTENSIONS);
      return {
        ...match,
        path: deepenedPath,
        confidence: files.length > 0 ? 'high' : match.confidence,
        files,
      };
    }
    return match;
  }
  return null;
}

export async function heuristicSaveScan(
  exeDir: string,
  fs: FileSystemProvider,
  depth = 0
): Promise<ResolvedSaveLocation | null> {
  if (depth > MAX_HEURISTIC_DEPTH) return null;

  try {
    const entries = await fs.readdir(exeDir);
    for (const entryName of entries) {
      const match = await checkSaveCandidateDir(exeDir, entryName, fs);
      if (match) return match;
    }

    for (const entryName of entries) {
      const fullPath = joinPaths(exeDir, entryName);
      if (!(await isDirectory(fullPath, fs))) continue;
      if (/^(node_modules|lib|www|data|img|audio|fonts|css|js|plugins|effects|locales)$/i.test(entryName)) {
        continue;
      }

      const result = await heuristicSaveScan(fullPath, fs, depth + 1);
      if (result) return result;
    }
  } catch {
    // ignore
  }
  return null;
}

export async function appDataFuzzyMatch(
  exeDir: string,
  exeStem: string,
  fs: FileSystemProvider
): Promise<ResolvedSaveLocation | null> {
  let effectiveStem = normalizeForSearch(exeStem);
  if (!effectiveStem || GENERIC_STEMS.has(effectiveStem) || effectiveStem.length < 3) {
    const parentFolder = baseName(exeDir);
    effectiveStem = normalizeForSearch(parentFolder);
  }
  if (!effectiveStem || GENERIC_STEMS.has(effectiveStem) || effectiveStem.length < 3) return null;

  const unityRoots = new Set<string>();
  const unrealRoots = new Set<string>();

  // 1. Windows standard paths
  const userProfile = fs.getUserProfilePath();
  if (userProfile) {
    unityRoots.add(joinPaths(userProfile, 'AppData', 'LocalLow'));
  }
  const localAppData = fs.getLocalAppDataPath();
  if (localAppData) {
    unrealRoots.add(localAppData);
  }

  // 2. Linux XDG paths
  if (fs.getXdgConfigHome) {
    unityRoots.add(joinPaths(fs.getXdgConfigHome(), 'unity3d'));
    unrealRoots.add(joinPaths(fs.getXdgConfigHome(), 'Epic'));
  }
  if (userProfile) {
    unityRoots.add(joinPaths(userProfile, '.config', 'unity3d'));
  }
  if (fs.getXdgDataHome) {
    unrealRoots.add(fs.getXdgDataHome());
  }

  // 3. Wine / Proton prefixes
  if (fs.getWinePrefixRoots && fs.getWineAppDataPaths) {
    try {
      const winePrefixes = await fs.getWinePrefixRoots(exeDir);
      for (const prefix of winePrefixes) {
        const localLowPaths = await fs.getWineAppDataPaths(prefix, 'LocalLow');
        for (const localLow of localLowPaths) {
          unityRoots.add(localLow);
        }
        const localPaths = await fs.getWineAppDataPaths(prefix, 'Local');
        for (const local of localPaths) {
          unrealRoots.add(local);
        }
      }
    } catch {
      // ignore prefix discovery errors
    }
  }

  // Fuzzy match Unity LocalLow
  for (const localLow of unityRoots) {
    try {
      if (!(await fs.exists(localLow))) continue;
      const companies = await fs.readdir(localLow);
      for (const company of companies) {
        const companyPath = joinPaths(localLow, company);
        try {
          if (!(await isDirectory(companyPath, fs))) continue;
          const products = await fs.readdir(companyPath);
          const match = products.find((product) => {
            const normProduct = normalizeForSearch(product);
            if (!normProduct || GENERIC_STEMS.has(normProduct) || normProduct.length < 3) return false;
            if (normProduct === effectiveStem) return true;
            if (effectiveStem.length >= 5 && normProduct.length >= 5) {
              return normProduct.includes(effectiveStem) || effectiveStem.includes(normProduct);
            }
            return false;
          });
          if (match) {
            const matchedPath = joinPaths(companyPath, match);
            const files = await scanDirectoryForSaveFiles(matchedPath, fs);
            return {
              path: matchedPath,
              confidence: files.length > 0 ? 'medium' : 'low',
              source: 'appdata',
              matchedStrategy: 'unity',
              files,
            };
          }
        } catch {
          continue;
        }
      }
    } catch {
      // ignore
    }
  }

  // Fuzzy match Unreal LocalAppData
  for (const localRoot of unrealRoots) {
    try {
      if (!(await fs.exists(localRoot))) continue;
      const entries = await fs.readdir(localRoot);
      const match = entries.find((entry) => {
        const normEntry = normalizeForSearch(entry);
        if (!normEntry || GENERIC_STEMS.has(normEntry) || normEntry.length < 3) return false;
        if (normEntry === effectiveStem) return true;
        if (effectiveStem.length >= 5 && normEntry.length >= 5) {
          return normEntry.includes(effectiveStem) || effectiveStem.includes(normEntry);
        }
        return false;
      });
      if (match) {
        const saveGames = joinPaths(localRoot, match, 'Saved', 'SaveGames');
        if (await fs.exists(saveGames)) {
          const files = await scanDirectoryForSaveFiles(saveGames, fs);
          return {
            path: saveGames,
            confidence: files.length > 0 ? 'medium' : 'low',
            source: 'appdata',
            matchedStrategy: 'unreal-sav',
            files,
          };
        }
      }
    } catch {
      // ignore
    }
  }

  return null;
}
