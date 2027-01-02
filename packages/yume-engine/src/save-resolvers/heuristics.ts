import type { FileSystemProvider, ResolvedSaveLocation } from '../types.js';
import { isDeniedAppDataName } from './app-data-denylist.js';
import { collectAppDataRoots, type OsRootEntry } from './os-roots.js';
import {
  baseName,
  isStrictlyContained,
  joinPaths,
  normalizeForSearch,
  normalizePath,
  normalizeUnicodeExact,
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
  scoreBonus?: number;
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
      const score = baseScore + populatedBonus + fileBonus + (cand.scoreBonus ?? 0);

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

type MatchKind = 'exact-unicode' | 'exact-ascii' | 'substring';

const MATCH_SCORE_BONUS: Record<MatchKind, number> = {
  'exact-unicode': 30,
  'exact-ascii': 20,
  substring: 0,
};

const ROAMING_STRONG_SAVE_EXT_RE =
  /\.(sav|save|es3|rpgsave|rmmvsave|rmmzsave|rvdata2|rvdata|rxdata|lsd|sol|ksd|asd|bytes)$/i;
const ROAMING_WEAK_SAVE_EXT_RE = /\.(json|dat|bin)$/i;
const ROAMING_SAVE_CUE_RE =
  /(^|[-_.\s])(save|savedata|slot|auto[-_]?save|quick[-_]?save|progress|profile(?=$|[-_.\s0-9])|checkpoint|game[-_]?data|player[-_]?data)/i;
const ROAMING_SCAN_PATTERN =
  /\.(sav|save|es3|rpgsave|rmmvsave|rmmzsave|rvdata2|rvdata|rxdata|lsd|sol|ksd|asd|bytes|json|dat|bin)$/i;

interface AppDataRootSpec {
  readonly roots: readonly OsRootEntry[];
  readonly depth: 1 | 2;
  readonly suffix?: readonly string[];
  readonly matchedStrategy: 'unity' | 'unreal-sav' | 'generic-appdata';
  readonly requireRoamingEvidence: boolean;
}

function hasRoamingSaveFileEvidence(files: string[]): boolean {
  return files.some(
    (file) =>
      ROAMING_STRONG_SAVE_EXT_RE.test(file) ||
      (ROAMING_WEAK_SAVE_EXT_RE.test(file) && ROAMING_SAVE_CUE_RE.test(file))
  );
}

function matchStemScore(
  entryName: string,
  effectiveStem: string,
  unicodeExactStem: string
): MatchKind | null {
  if (isDeniedAppDataName(entryName)) return null;

  const normUnicode = normalizeUnicodeExact(entryName);
  if (
    unicodeExactStem.length >= 2 &&
    !GENERIC_STEMS.has(unicodeExactStem) &&
    !GENERIC_STEMS.has(normUnicode) &&
    normUnicode === unicodeExactStem
  ) {
    return 'exact-unicode';
  }

  const normAscii = normalizeForSearch(entryName);
  if (
    effectiveStem.length >= 3 &&
    !GENERIC_STEMS.has(effectiveStem) &&
    !GENERIC_STEMS.has(normAscii) &&
    normAscii === effectiveStem
  ) {
    return 'exact-ascii';
  }

  if (
    effectiveStem.length >= 5 &&
    normAscii.length >= 5 &&
    !GENERIC_STEMS.has(effectiveStem) &&
    !GENERIC_STEMS.has(normAscii) &&
    (normAscii.includes(effectiveStem) || effectiveStem.includes(normAscii))
  ) {
    return 'substring';
  }

  return null;
}

export async function appDataFuzzyMatch(
  exeDir: string,
  exeStem: string,
  fs: FileSystemProvider
): Promise<ResolvedSaveLocation | null> {
  const parentFolder = baseName(exeDir);

  const pickAsciiStem = (raw: string): string => {
    const norm = normalizeForSearch(raw);
    if (
      !norm ||
      norm.length < 3 ||
      GENERIC_STEMS.has(norm) ||
      isDeniedAppDataName(raw) ||
      isDeniedAppDataName(norm)
    ) {
      return '';
    }
    return norm;
  };

  const pickUnicodeStem = (raw: string): string => {
    const norm = normalizeUnicodeExact(raw);
    if (
      !norm ||
      norm.length < 2 ||
      GENERIC_STEMS.has(norm) ||
      isDeniedAppDataName(raw) ||
      isDeniedAppDataName(norm)
    ) {
      return '';
    }
    return norm;
  };

  const effectiveStem = pickAsciiStem(exeStem) || pickAsciiStem(parentFolder);
  const unicodeExactStem = pickUnicodeStem(exeStem) || pickUnicodeStem(parentFolder);
  if (!effectiveStem && !unicodeExactStem) return null;

  const appDataRoots = await collectAppDataRoots(exeDir, fs);
  const excludedDirs = [
    fs.getMacApplicationSupportHome?.(),
    fs.getMacPreferencesHome?.(),
  ].filter((d): d is string => Boolean(d));

  const isContainedAndAllowed = (
    candidate: string,
    baseRoot: string,
    depth: 1 | 2
  ): boolean => {
    const normRoot = normalizePath(baseRoot);
    const caseSensitive = !/^[a-zA-Z]:\//.test(normRoot) && !normRoot.startsWith('//');
    if (!isStrictlyContained(candidate, baseRoot, excludedDirs, caseSensitive)) {
      return false;
    }
    const normCandidate = normalizePath(candidate);
    const cmpRoot = caseSensitive ? normRoot : normRoot.toLowerCase();
    const cmpCandidate = caseSensitive ? normCandidate : normCandidate.toLowerCase();
    const cmpRootPrefix = cmpRoot.endsWith('/') ? cmpRoot : `${cmpRoot}/`;
    if (!cmpCandidate.startsWith(cmpRootPrefix)) {
      return false;
    }
    const relSegments = cmpCandidate.slice(cmpRootPrefix.length).split('/').filter(Boolean);
    if (relSegments.length === 0 || isDeniedAppDataName(relSegments[0])) {
      return false;
    }
    if (depth === 2 && (relSegments.length < 2 || isDeniedAppDataName(relSegments[1]))) {
      return false;
    }
    return true;
  };

  const rootSpecs: readonly AppDataRootSpec[] = [
    {
      roots: appDataRoots.unity,
      depth: 2,
      matchedStrategy: 'unity',
      requireRoamingEvidence: false,
    },
    {
      roots: appDataRoots.unreal,
      depth: 1,
      suffix: ['Saved', 'SaveGames'],
      matchedStrategy: 'unreal-sav',
      requireRoamingEvidence: false,
    },
    {
      roots: appDataRoots.roaming,
      depth: 1,
      matchedStrategy: 'generic-appdata',
      requireRoamingEvidence: true,
    },
  ];

  const candidates: SaveCandidate[] = [];

  for (const spec of rootSpecs) {
    for (const root of spec.roots) {
      try {
        if (!(await fs.exists(root.path))) continue;

        let effectiveRoot = root.path;
        if (fs.realpath) {
          effectiveRoot = await fs.realpath(root.path);
        }

        const parentDirs =
          spec.depth === 2
            ? (await fs.readdir(root.path))
                .filter((company) => !isDeniedAppDataName(company))
                .map((company) => joinPaths(root.path, company))
            : [root.path];

        for (const parentDir of parentDirs) {
          try {
            if (spec.depth === 2 && !(await isDirectory(parentDir, fs))) continue;
            const entries = await fs.readdir(parentDir);
            for (const entryName of entries) {
              const matchKind = matchStemScore(entryName, effectiveStem, unicodeExactStem);
              if (!matchKind) continue;

              const matchedPath = spec.suffix
                ? joinPaths(parentDir, entryName, ...spec.suffix)
                : joinPaths(parentDir, entryName);

              if (!isContainedAndAllowed(matchedPath, root.path, spec.depth)) {
                continue;
              }

              if (fs.realpath) {
                let realCandidate: string;
                try {
                  realCandidate = await fs.realpath(matchedPath);
                } catch {
                  continue;
                }
                if (!isContainedAndAllowed(realCandidate, effectiveRoot, spec.depth)) {
                  continue;
                }
              }

              if (!(await isDirectory(matchedPath, fs))) continue;

              const scanPattern = spec.requireRoamingEvidence
                ? ROAMING_SCAN_PATTERN
                : GENERIC_SAVE_EXTENSIONS;
              const files = await scanDirectoryForSaveFiles(matchedPath, fs, scanPattern);
              if (spec.requireRoamingEvidence && !hasRoamingSaveFileEvidence(files)) {
                continue;
              }

              candidates.push({
                path: matchedPath,
                confidence: files.length > 0 ? 'medium' : 'low',
                source: root.source,
                matchedStrategy: spec.matchedStrategy,
                saveFilePattern: spec.requireRoamingEvidence ? ROAMING_SCAN_PATTERN : undefined,
                files,
                scoreBonus: MATCH_SCORE_BONUS[matchKind],
              });
            }
          } catch {
            continue;
          }
        }
      } catch {
        continue;
      }
    }
  }

  return rankSaveCandidates(candidates, fs);
}
