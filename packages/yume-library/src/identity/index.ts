import {
  DANGEROUS_RECORD_KEYS,
  isPlainObject,
  isSafeRecordKey,
} from './object-guards.js';
import {
  buildGameKey,
  fileUrlToPlatformPath,
  getFolderBaseName,
  getParentDirForPlatform,
  isSubsumedBy,
  normalizePathForPlatform,
  normalizePlatformInput,
  reorderLibraryPathsWithSubsumption,
  resolvePlatform,
  subsumeLibraryPaths,
  tokenizePathSegments,
  type PlatformInput,
} from './path-subsumption.js';

export {
  DANGEROUS_RECORD_KEYS,
  isPlainObject,
  isSafeRecordKey,
  buildGameKey,
  fileUrlToPlatformPath,
  getFolderBaseName,
  getParentDirForPlatform,
  isSubsumedBy,
  normalizePathForPlatform,
  normalizePlatformInput,
  reorderLibraryPathsWithSubsumption,
  resolvePlatform,
  subsumeLibraryPaths,
  tokenizePathSegments,
  type PlatformInput,
};

declare const gameKeyBrand: unique symbol;
declare const logicalGameIdBrand: unique symbol;
declare const instanceIdBrand: unique symbol;

export type GameKey = string & { readonly [gameKeyBrand]: true };
export type LogicalGameId = string & { readonly [logicalGameIdBrand]: true };
export type InstanceId = string & { readonly [instanceIdBrand]: true };

export function parseGameKey(raw: unknown): GameKey | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!isSafeRecordKey(trimmed)) return null;
  return trimmed as GameKey;
}

export function parseLogicalGameId(raw: unknown): LogicalGameId | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!isSafeRecordKey(trimmed)) return null;
  return trimmed as LogicalGameId;
}

export function parseInstanceId(raw: unknown): InstanceId | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!isSafeRecordKey(trimmed)) return null;
  return trimmed as InstanceId;
}

export const DLSITE_PRODUCT_CODE_RE =
  /(?<![A-Za-z0-9])(?:RJ|VJ|BJ|RE)\d{6,8}(?!\d)|\b\d{6,8}\b/i;

/** Strictly for `.replace()` / `.matchAll()`; use non-global `DLSITE_PRODUCT_CODE_RE` for `.exec()` / `.test()`. */
export const DLSITE_PRODUCT_CODE_GLOBAL_RE =
  /(?<![A-Za-z0-9])(?:RJ|VJ|BJ|RE)\d{6,8}(?!\d)|\b\d{6,8}\b/gi;

export function normalizeComparableText(value: unknown): string {
  return String(value ?? '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(DLSITE_PRODUCT_CODE_GLOBAL_RE, ' ')
    .replace(/\bv?\d+(?:\.\d+)+(?:\s*[a-z]+)?\b/gi, ' ')
    .replace(/[_-]+/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function getExecutableStem(exePath: string): string {
  const normalized = String(exePath ?? '').replace(/[\\/]+/g, '/');
  const baseName = normalized.split('/').pop() || '';
  return baseName.replace(/\.(exe|x86_64|x86|appimage|sh|app)$/i, '');
}

export interface ContinuitySignatureInput {
  readonly folderName?: string | null;
  readonly folderPath?: string | null;
  readonly exePath?: string | null;
}

export function buildContinuitySignature(
  record: ContinuitySignatureInput | null | undefined
): string | null {
  if (!record) return null;
  const folderName = record.folderName || getFolderBaseName(record.folderPath ?? '');
  const signatureSource = `${folderName} ${record.exePath || ''}`;
  const idMatch = DLSITE_PRODUCT_CODE_RE.exec(signatureSource);
  if (idMatch) {
    return `id:${idMatch[0].toUpperCase()}`;
  }

  const normalizedFolderName = normalizeComparableText(folderName);
  const normalizedExeStem = normalizeComparableText(getExecutableStem(record.exePath ?? ''));
  const minFolderLength = /\P{ASCII}/u.test(normalizedFolderName) ? 2 : 4;
  const minExeLength = /\P{ASCII}/u.test(normalizedExeStem) ? 2 : 3;
  if (
    !normalizedFolderName ||
    normalizedFolderName.length < minFolderLength ||
    !normalizedExeStem ||
    normalizedExeStem.length < minExeLength
  ) {
    return null;
  }

  return `folder:${normalizedFolderName}|exe:${normalizedExeStem}`;
}

export interface DuplicateSignatureInput {
  readonly duplicateSignature?: string | null;
  readonly name?: string | null;
  readonly folderName?: string | null;
  readonly exePath?: string | null;
}

export function buildDuplicateSignature(
  game: DuplicateSignatureInput | null | undefined
): string | null {
  if (!game) return null;
  if (game.duplicateSignature) {
    return game.duplicateSignature;
  }
  const signatureSource = `${game.name || ''} ${game.folderName || ''} ${game.exePath || ''}`;
  const idMatch = DLSITE_PRODUCT_CODE_RE.exec(signatureSource);
  if (idMatch) {
    return `id:${idMatch[0].toUpperCase()}`;
  }

  const normalizedName = normalizeComparableText(game.name || game.folderName);
  const normalizedExeStem = normalizeComparableText(getExecutableStem(game.exePath ?? ''));
  const minNameLength = /\P{ASCII}/u.test(normalizedName) ? 2 : 4;
  const minExeLength = /\P{ASCII}/u.test(normalizedExeStem) ? 2 : 3;
  if (
    !normalizedName ||
    normalizedName.length < minNameLength ||
    !normalizedExeStem ||
    normalizedExeStem.length < minExeLength
  ) {
    return null;
  }

  return `name:${normalizedName}|exe:${normalizedExeStem}`;
}

export const LOCATION_DISPLAY_MODES = {
  FULL: 'full',
  PARENT: 'parent',
} as const;

export type LocationDisplayMode =
  (typeof LOCATION_DISPLAY_MODES)[keyof typeof LOCATION_DISPLAY_MODES];

export type LibraryPathsInput =
  | string
  | string[]
  | { readonly libraryPath?: string; readonly libraryPaths?: string[] }
  | null
  | undefined;

export interface AnnotatableGameRecord {
  gameKey?: string;
  folderName?: string;
  folderPath?: string;
  relativePath?: string;
  relativePathDisplay?: string;
  relativePathFullDisplay?: string;
  fullLocationLabel?: string;
  locationLabel?: string;
  parentLocationLabel?: string;
  instances?: AnnotatableGameRecord[];
  primaryInstance?: AnnotatableGameRecord;
}

function normalizePathSegment(value: unknown): string {
  let s = String(value || '').replaceAll('\\', '/').replace(/\/+/g, '/');
  if (s.startsWith('/')) s = s.slice(1);
  if (s.endsWith('/')) s = s.slice(0, -1);
  return s;
}

function getLibraryRootName(libraryPath: string): string {
  const normalized = normalizePathSegment(libraryPath);
  const parts = normalized.split('/').filter(Boolean);
  return parts.at(-1) ?? '';
}

function getParentLocationLabel(relativePathDisplay: string): string {
  const normalized = normalizePathSegment(relativePathDisplay);
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  return parts.slice(0, -1).join('/');
}

const WINDOWS_DRIVE_PREFIX_RE = /^[A-Za-z]:[\\/]/;

function resolveAnnotationPlatform(
  candidatePath: string,
  targetPlatform?: PlatformInput
): PlatformInput | undefined {
  if (targetPlatform !== undefined) {
    return targetPlatform;
  }
  if (WINDOWS_DRIVE_PREFIX_RE.test(candidatePath)) {
    return 'win32';
  }
  return undefined;
}

export function annotateGamesForDisplay<T extends AnnotatableGameRecord | null | undefined>(
  games: T[],
  libraryPathsInput: LibraryPathsInput = '',
  locationDisplayMode: LocationDisplayMode = LOCATION_DISPLAY_MODES.PARENT,
  targetPlatform?: PlatformInput
): T[] {
  if (!Array.isArray(games)) return [];

  const rawPaths = Array.isArray(libraryPathsInput)
    ? libraryPathsInput
    : typeof libraryPathsInput === 'string'
      ? [libraryPathsInput]
      : libraryPathsInput?.libraryPaths || [libraryPathsInput?.libraryPath || ''];

  const candidatePaths = rawPaths
    .filter((p): p is string => typeof p === 'string' && p.trim() !== '')
    .sort((a, b) => normalizePathSegment(b).length - normalizePathSegment(a).length);

  function annotateRecord<R extends AnnotatableGameRecord>(game: R): R {
    if (game == null) return game;

    const rawGameFolder = game.folderPath || game.relativePath || game.gameKey || game.folderName || '';
    const effectivePlatform = resolveAnnotationPlatform(rawGameFolder, targetPlatform);
    const normGameFolder = normalizePathForPlatform(rawGameFolder, effectivePlatform);

    const owningLibPath =
      candidatePaths.find((candidate) => {
        const normCandidate = normalizePathForPlatform(
          candidate,
          resolveAnnotationPlatform(candidate, effectivePlatform)
        );
        if (!normCandidate) return false;
        return normGameFolder === normCandidate || normGameFolder.startsWith(`${normCandidate}/`);
      }) ||
      candidatePaths[0] ||
      '';

    const rootPlatform = resolveAnnotationPlatform(owningLibPath, effectivePlatform);
    const rootName = getLibraryRootName(owningLibPath);
    const relativePath = normalizePathSegment(game.relativePath || game.gameKey || game.folderName);

    const normRelative = normalizePathForPlatform(relativePath, rootPlatform);
    const normRoot = normalizePathForPlatform(rootName, rootPlatform);

    let displayPath = '';
    if (normRoot && (normRelative === normRoot || normRelative.startsWith(`${normRoot}/`))) {
      displayPath = relativePath;
    } else {
      displayPath = normalizePathSegment([rootName, relativePath].filter(Boolean).join('/'));
    }

    const parentLocationLabel = getParentLocationLabel(displayPath);
    const fullLocationLabel = displayPath;
    const useFullLocation = locationDisplayMode === LOCATION_DISPLAY_MODES.FULL;
    const relativePathDisplay = useFullLocation ? fullLocationLabel : parentLocationLabel;
    const locationLabel = useFullLocation ? fullLocationLabel : parentLocationLabel;

    return {
      ...game,
      fullLocationLabel,
      locationLabel,
      parentLocationLabel,
      relativePathDisplay: relativePathDisplay ? `/${relativePathDisplay}` : '/',
      relativePathFullDisplay: fullLocationLabel ? `/${fullLocationLabel}` : '/',
    };
  }

  return games.map((game) => {
    if (game == null) return game;
    const base = annotateRecord(game);
    return {
      ...base,
      instances: Array.isArray(game.instances) ? game.instances.map(annotateRecord) : game.instances,
      primaryInstance: game.primaryInstance ? annotateRecord(game.primaryInstance) : game.primaryInstance,
    } as T;
  });
}

export function buildDuplicateChipLabel(duplicateCount?: number): string | null {
  return duplicateCount && duplicateCount > 1 ? `${duplicateCount}x` : null;
}

export function buildPathSubtitle(game: { readonly relativePathDisplay?: string }): string {
  return game.relativePathDisplay || '';
}
