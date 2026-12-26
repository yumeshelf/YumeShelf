import type { GameAddonConfig } from '@yumeshelf/addons';
import { normalizePathForComparison } from '@yumeshelf/engine';
import {
  buildContinuitySignature,
  buildGameKey,
  getExecutableStem,
  getFolderBaseName,
  isPlainObject,
  isSafeRecordKey,
  normalizeComparableText,
  resolvePlatform,
  type PlatformInput,
} from '../identity/index.js';
import type {
  ArchivedGameRecord,
  LogicalGame,
  LogicalGameInstance,
  NormalizedGameRecord,
  StoredGameRecord,
} from '../schema/types.js';

export { buildContinuitySignature, getExecutableStem, normalizeComparableText };

export function normalizeRelativeGameKey(relativePath: string): string {
  let str = String(relativePath || '')
    .replace(/[\\/]+/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '');
  while (str.endsWith('/')) {
    str = str.slice(0, -1);
  }
  return str;
}

export function normalizeGameAddons(raw: unknown): GameAddonConfig[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const normalized: GameAddonConfig[] = [];
  const seenAddonIds = new Set<string>();

  for (const entry of raw) {
    if (
      !isPlainObject(entry) ||
      typeof entry.addonId !== 'string' ||
      entry.addonId.trim().length === 0 ||
      !isSafeRecordKey(entry.addonId) ||
      !isSafeRecordKey(entry.addonId.trim()) ||
      typeof entry.enabled !== 'boolean'
    ) {
      continue;
    }
    if (seenAddonIds.has(entry.addonId)) {
      continue;
    }
    seenAddonIds.add(entry.addonId);

    const cleanOnExit = typeof entry.cleanOnExit === 'boolean' ? entry.cleanOnExit : undefined;
    if (isPlainObject(entry.settings)) {
      const cleanSettings: Record<string, string | number | boolean> = {};
      for (const [k, v] of Object.entries(entry.settings)) {
        if (!isSafeRecordKey(k) || !isSafeRecordKey(k.trim())) {
          continue;
        }
        if (
          typeof v === 'string' ||
          typeof v === 'boolean' ||
          (typeof v === 'number' && Number.isFinite(v))
        ) {
          cleanSettings[k] = v;
        }
      }
      normalized.push({
        addonId: entry.addonId,
        enabled: entry.enabled,
        settings: cleanSettings,
        ...(cleanOnExit !== undefined ? { cleanOnExit } : {}),
      });
    } else {
      normalized.push({
        addonId: entry.addonId,
        enabled: entry.enabled,
        ...(cleanOnExit !== undefined ? { cleanOnExit } : {}),
      });
    }
  }

  return normalized.length > 0 ? normalized : undefined;
}

export function mergeGameAddons(...sources: unknown[]): GameAddonConfig[] | undefined {
  const combined: unknown[] = [];
  for (const src of sources) {
    if (Array.isArray(src)) {
      combined.push(...src);
    }
  }
  return combined.length > 0 ? normalizeGameAddons(combined) : undefined;
}

export interface StoredGameWithKey extends StoredGameRecord {
  gameKey: string;
}

export function mapStoredGamesByFolderPath(
  storedGames: Readonly<Record<string, StoredGameRecord>>,
  targetPlatform?: PlatformInput
): Map<string, StoredGameWithKey> {
  const resolvedPlatform = resolvePlatform(targetPlatform);
  const result = new Map<string, StoredGameWithKey>();
  for (const [gameKey, record] of Object.entries(storedGames)) {
    if (!record || typeof record.folderPath !== 'string') continue;
    result.set(normalizePathForComparison(record.folderPath, resolvedPlatform), {
      ...record,
      gameKey,
    });
  }
  return result;
}

export interface MoveMigrationCandidate {
  readonly folderPath: string;
  readonly exePath: string;
}

export interface MoveMigrationOptions {
  readonly candidates: readonly MoveMigrationCandidate[];
  readonly libraryPath: string;
  readonly storedGames: Readonly<Record<string, StoredGameRecord>>;
  readonly targetPlatform?: PlatformInput;
}

export function buildMoveMigrationMap({
  candidates,
  libraryPath,
  storedGames,
  targetPlatform,
}: MoveMigrationOptions): Map<string, StoredGameWithKey> {
  const resolvedPlatform = resolvePlatform(targetPlatform);
  const candidateGameKeys = new Set(
    candidates.map((candidate) => buildGameKey(libraryPath, candidate.folderPath, targetPlatform))
  );
  const candidateFolderPaths = new Set(
    candidates.map((candidate) => normalizePathForComparison(candidate.folderPath, resolvedPlatform))
  );
  const orphanedRecordsBySignature = new Map<string, StoredGameWithKey[]>();
  const unmatchedCandidatesBySignature = new Map<string, MoveMigrationCandidate[]>();

  for (const [gameKey, record] of Object.entries(storedGames)) {
    if (!record || typeof record.folderPath !== 'string' || typeof record.exePath !== 'string') {
      continue;
    }
    if (candidateGameKeys.has(gameKey)) continue;
    if (candidateFolderPaths.has(normalizePathForComparison(record.folderPath, resolvedPlatform))) {
      continue;
    }

    const signature = buildContinuitySignature({ ...record, folderName: record.folderName || getFolderBaseName(record.folderPath) });
    if (!signature) continue;
    const nextGroup = orphanedRecordsBySignature.get(signature) || [];
    nextGroup.push({ ...record, gameKey });
    orphanedRecordsBySignature.set(signature, nextGroup);
  }

  for (const candidate of candidates) {
    const signature = buildContinuitySignature({
      exePath: candidate.exePath,
      folderName: getFolderBaseName(candidate.folderPath),
      folderPath: candidate.folderPath,
    });
    if (!signature) continue;
    const nextGroup = unmatchedCandidatesBySignature.get(signature) || [];
    nextGroup.push(candidate);
    unmatchedCandidatesBySignature.set(signature, nextGroup);
  }

  const migrationMap = new Map<string, StoredGameWithKey>();
  for (const [signature, records] of orphanedRecordsBySignature.entries()) {
    const candidatesForSignature = unmatchedCandidatesBySignature.get(signature) || [];
    if (records.length !== 1 || candidatesForSignature.length !== 1) continue;
    migrationMap.set(
      normalizePathForComparison(candidatesForSignature[0].folderPath, resolvedPlatform),
      records[0]
    );
  }

  return migrationMap;
}

export interface ArchiveRestoreOptions {
  readonly candidates: readonly MoveMigrationCandidate[];
  readonly archivedGames: Readonly<Record<string, ArchivedGameRecord>> | undefined | null;
  readonly targetPlatform?: PlatformInput;
}

export interface ArchiveRestoreMatch {
  readonly archiveKey: string;
  readonly record: ArchivedGameRecord;
}

export function buildArchiveRestoreMap({
  candidates,
  archivedGames,
  targetPlatform,
}: ArchiveRestoreOptions): Map<string, ArchiveRestoreMatch> {
  if (!isPlainObject(archivedGames) || !Array.isArray(candidates) || candidates.length === 0) {
    return new Map();
  }

  const resolvedPlatform = resolvePlatform(targetPlatform);
  const archivedByFolderPath = new Map<string, ArchiveRestoreMatch>();
  const archivedBySignature = new Map<string, ArchiveRestoreMatch[]>();

  for (const [archiveKey, record] of Object.entries(archivedGames)) {
    if (!isSafeRecordKey(archiveKey) || !isPlainObject(record)) continue;
    const typedRecord = record as ArchivedGameRecord;
    const entry: ArchiveRestoreMatch = { archiveKey, record: typedRecord };
    if (typeof typedRecord.folderPath === 'string' && typedRecord.folderPath.trim()) {
      archivedByFolderPath.set(
        normalizePathForComparison(typedRecord.folderPath, resolvedPlatform),
        entry
      );
    }
    const signature = buildContinuitySignature({
      folderName: typedRecord.folderName || getFolderBaseName(typedRecord.folderPath),
      folderPath: typedRecord.folderPath,
      exePath: typedRecord.exePath,
    });
    if (signature) {
      const group = archivedBySignature.get(signature) || [];
      group.push(entry);
      archivedBySignature.set(signature, group);
    }
  }

  const restoreMap = new Map<string, ArchiveRestoreMatch>();
  const matchedArchiveKeys = new Set<string>();
  const unmatchedCandidatesBySignature = new Map<
    string,
    Array<{ normFolder: string; candidate: MoveMigrationCandidate }>
  >();

  for (const candidate of candidates) {
    if (!candidate || typeof candidate.folderPath !== 'string') continue;
    const normFolder = normalizePathForComparison(candidate.folderPath, resolvedPlatform);
    const exactFolderMatch = archivedByFolderPath.get(normFolder);
    if (exactFolderMatch) {
      restoreMap.set(normFolder, exactFolderMatch);
      matchedArchiveKeys.add(exactFolderMatch.archiveKey);
      continue;
    }

    const signature = buildContinuitySignature({
      exePath: candidate.exePath,
      folderName: getFolderBaseName(candidate.folderPath),
      folderPath: candidate.folderPath,
    });
    if (!signature) continue;
    const group = unmatchedCandidatesBySignature.get(signature) || [];
    group.push({ normFolder, candidate });
    unmatchedCandidatesBySignature.set(signature, group);
  }

  for (const [signature, candidateGroup] of unmatchedCandidatesBySignature.entries()) {
    if (candidateGroup.length !== 1) continue;
    const archiveGroup = (archivedBySignature.get(signature) || []).filter(
      (item) => !matchedArchiveKeys.has(item.archiveKey)
    );
    if (archiveGroup.length !== 1) continue;
    restoreMap.set(candidateGroup[0].normFolder, archiveGroup[0]);
  }

  return restoreMap;
}

export function normalizeGameRecord(
  gameKey: string,
  record: Readonly<StoredGameRecord>
): NormalizedGameRecord {
  const {
    es3Password: _omitEs3Password,
    addons: rawAddons,
    engineExePath: rawEngineExePath,
    ...safeRecord
  } = record ?? ({} as StoredGameRecord);
  const normalizedAddons = normalizeGameAddons(rawAddons);
  const normalizedEngineExePath =
    typeof rawEngineExePath === 'string' ? rawEngineExePath.trim() : '';
  return {
    ...safeRecord,
    ...(normalizedEngineExePath ? { engineExePath: normalizedEngineExePath } : {}),
    ...(normalizedAddons ? { addons: normalizedAddons } : {}),
    engine:
      typeof record.engine === 'string'
        ? record.engine
        : record.engine === null
          ? null
          : undefined,
    folderName: record.folderName || getFolderBaseName(record.folderPath),
    gameKey,
    relativePath: record.relativePath || gameKey,
    sizeBytes: typeof record.sizeBytes === 'number' ? record.sizeBytes : undefined,
    sizeMtime: typeof record.sizeMtime === 'number' ? record.sizeMtime : undefined,
  };
}

export interface LogicalGameIdentityInput {
  readonly folderName?: string | null;
  readonly folderPath?: string | null;
  readonly exePath?: string | null;
  readonly relativePath?: string | null;
  readonly gameKey?: string | null;
}

export function buildLogicalGameId(record: LogicalGameIdentityInput | null | undefined): string {
  const signature = buildContinuitySignature(record);
  if (signature) {
    return `game:${signature}`;
  }
  const relativePath = normalizeRelativeGameKey(
    record?.relativePath || record?.gameKey || record?.folderName || ''
  );
  return `path:${relativePath}`;
}

export function buildInstanceId(
  record: Pick<LogicalGameIdentityInput, 'gameKey' | 'relativePath' | 'folderName'> | null | undefined
): string {
  return `inst:${normalizeRelativeGameKey(
    record?.gameKey || record?.relativePath || record?.folderName || ''
  )}`;
}

export function compareLogicalRecordDepth(
  a: Pick<NormalizedGameRecord, 'relativePath'>,
  b: Pick<NormalizedGameRecord, 'relativePath'>
): number {
  const depthA = String(a.relativePath || '').split(/[\\/]+/).filter(Boolean).length;
  const depthB = String(b.relativePath || '').split(/[\\/]+/).filter(Boolean).length;
  if (depthA !== depthB) return depthA - depthB;
  return String(a.relativePath || '').localeCompare(String(b.relativePath || ''));
}

export function choosePrimaryRecord<T extends { readonly lastPlayed?: number; readonly relativePath?: string }>(
  records: readonly T[]
): T {
  const recents = records
    .filter((record) => (record.lastPlayed || 0) > 0)
    .sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0));
  if (recents.length > 0) {
    return recents[0];
  }
  return [...records].sort((a, b) =>
    compareLogicalRecordDepth(
      { relativePath: a.relativePath || '' },
      { relativePath: b.relativePath || '' }
    )
  )[0];
}

export function buildLogicalGames(
  records: readonly NormalizedGameRecord[],
  assignments: Readonly<Record<string, readonly string[]>> = {}
): LogicalGame[] {
  const grouped = new Map<string, NormalizedGameRecord[]>();

  for (const record of records) {
    const gameId = buildLogicalGameId(record);
    const nextGroup = grouped.get(gameId) || [];
    nextGroup.push(record);
    grouped.set(gameId, nextGroup);
  }

  return [...grouped.entries()].map(([gameId, groupRecords]) => {
    const orderedRecords = [...groupRecords].sort(compareLogicalRecordDepth);
    const primaryRecord = choosePrimaryRecord(orderedRecords);
    const continuitySignature = buildContinuitySignature(primaryRecord);
    const duplicateSignature =
      orderedRecords.length > 1 && continuitySignature ? continuitySignature : null;
    const rawAssigned = Object.prototype.hasOwnProperty.call(assignments, gameId)
      ? assignments[gameId]
      : undefined;
    const categoryIds = Array.isArray(rawAssigned) ? [...rawAssigned] : [];

    const instances: LogicalGameInstance[] = orderedRecords.map((record) => {
      const { addons: rawInstanceAddons, ...restInstance } = record;
      const normalizedInstanceAddons = normalizeGameAddons(rawInstanceAddons);
      return {
        ...restInstance,
        ...(normalizedInstanceAddons ? { addons: normalizedInstanceAddons } : {}),
        categoryIds,
        gameId,
        instanceId: buildInstanceId(record),
      };
    });
    const primaryInstance =
      instances.find((instance) => instance.gameKey === primaryRecord.gameKey) || instances[0];
    const { addons: _omitPrimaryAddons, ...restPrimaryRecord } = primaryRecord;
    const mergedAddons = mergeGameAddons(
      primaryRecord.addons,
      ...orderedRecords.map((record) => record.addons)
    );

    const now = Date.now();
    return {
      ...restPrimaryRecord,
      ...(mergedAddons ? { addons: mergedAddons } : {}),
      categoryIds,
      dateAdded: orderedRecords.reduce(
        (min, record) => Math.min(min, record.dateAdded || min),
        primaryRecord.dateAdded || now
      ),
      duplicateCount: orderedRecords.length > 1 ? orderedRecords.length : 0,
      duplicateSignature,
      engine:
        typeof primaryRecord.engine === 'string'
          ? primaryRecord.engine
          : primaryRecord.engine === null
            ? null
            : undefined,
      exePath: primaryRecord.exePath,
      favorite: orderedRecords.some((record) => Boolean(record.favorite)),
      folderName: primaryRecord.folderName,
      folderPath: primaryRecord.folderPath,
      gameId,
      gameKey: primaryRecord.gameKey,
      instances,
      lastPlayed: orderedRecords.reduce(
        (max, record) => Math.max(max, record.lastPlayed || 0),
        0
      ),
      name: primaryRecord.name,
      playtime: orderedRecords.reduce((sum, record) => sum + (record.playtime || 0), 0),
      primaryInstance,
      relativePath: primaryRecord.relativePath,
      sizeBytes: typeof primaryRecord.sizeBytes === 'number' ? primaryRecord.sizeBytes : undefined,
      sizeMtime: typeof primaryRecord.sizeMtime === 'number' ? primaryRecord.sizeMtime : undefined,
    };
  });
}
