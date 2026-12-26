import { buildLogicalGameId } from '../catalog/continuity.js';
import {
  isPlainObject,
  isSafeRecordKey,
  normalizePathForPlatform,
  type PlatformInput,
} from '../identity/index.js';
import { safeLog } from '../logger.js';
import { MAX_COMMITTED_SESSION_IDS } from '../schema/migrations.js';
import type {
  ArchivedGameRecord,
  LibraryDatabase,
  StoredGameRecord,
} from '../schema/types.js';
import {
  assertNotDegraded,
  choosePrimaryEntryDeterministic,
  isValidGameKey,
  persistWithFallback,
  readStoredGames,
  resolvePrimaryLogicalGameKey,
  type LibraryActionContext,
  type LogicalGroupKeysLookup,
} from './target-resolution.js';

export async function addPlaytime(
  context: LibraryActionContext,
  gameKey: string,
  durationMs: number
): Promise<void> {
  if (!isValidGameKey(gameKey)) {
    return;
  }

  assertNotDegraded(context, 'ADD_PLAYTIME', gameKey);

  const db = await context.loadDB();

  assertNotDegraded(context, 'ADD_PLAYTIME', gameKey);

  const games = readStoredGames(db);
  const targetKey = resolvePrimaryLogicalGameKey(games, gameKey, context.getLogicalGameKeys);

  if (!targetKey || !Object.prototype.hasOwnProperty.call(games, targetKey) || !games[targetKey]) {
    return;
  }

  const safeDurationMs =
    typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
      ? durationMs
      : 0;
  const record = games[targetKey];
  const currentPlaytime =
    typeof record.playtime === 'number' && Number.isFinite(record.playtime) ? record.playtime : 0;

  const nextDb: LibraryDatabase = {
    ...db,
    games: {
      ...games,
      [targetKey]: {
        ...record,
        playtime: currentPlaytime + safeDurationMs,
      },
    },
  };

  try {
    await persistWithFallback(context, nextDb);
  } catch (err: unknown) {
    safeLog(context.logger, 'error', '[LIBRARY_STATE][ADD_PLAYTIME] Failed to persist mutation:', () => ({
      gameKey,
      error: err,
    }));
    throw err;
  }
}

export interface FinalizeTrackedSessionResult {
  committed: boolean;
  alreadyCommitted?: boolean;
  targetKey?: string;
  targetBucket?: 'games' | 'archivedGames';
  reason?: 'degraded' | 'game-not-found';
}

function resolveSessionTargetInBucket<T extends StoredGameRecord>(
  bucket: unknown,
  gameKey: string,
  normGameKey: string,
  normExePath: string,
  targetPlatform?: PlatformInput,
  logicalGameKeysLookup?: LogicalGroupKeysLookup
): { targetKey: string; record: T } | null {
  if (!isPlainObject(bucket)) {
    return null;
  }
  const recordBucket = bucket as Readonly<Record<string, T>>;

  if (Object.prototype.hasOwnProperty.call(recordBucket, gameKey) && isPlainObject(recordBucket[gameKey])) {
    return { targetKey: gameKey, record: recordBucket[gameKey] };
  }

  const safeEntries = Object.entries(recordBucket).filter(
    ([k, record]) => isSafeRecordKey(k) && isPlainObject(record)
  );

  if (normGameKey) {
    for (const [k, record] of safeEntries) {
      const normK = normalizePathForPlatform(k, targetPlatform);
      if (normK && normK === normGameKey) {
        return { targetKey: k, record };
      }
    }
  }

  if (normExePath) {
    for (const [k, record] of safeEntries) {
      const rawRecordExe = typeof record.exePath === 'string' ? record.exePath.trim() : '';
      const normRecordExe = rawRecordExe
        ? normalizePathForPlatform(rawRecordExe, targetPlatform)
        : '';
      if (normRecordExe && normRecordExe === normExePath) {
        return { targetKey: k, record };
      }
    }
  }

  if (normGameKey) {
    for (const [k, record] of safeEntries) {
      const rawFolder = typeof record.folderPath === 'string' ? record.folderPath.trim() : '';
      const normFolder = rawFolder ? normalizePathForPlatform(rawFolder, targetPlatform) : '';
      if (normFolder && normFolder === normGameKey) {
        return { targetKey: k, record };
      }
    }
  }

  let logicalMatches: Array<[string, T]> = [];
  if (typeof logicalGameKeysLookup === 'function') {
    const indexed = logicalGameKeysLookup(gameKey);
    if (indexed.length > 0) {
      logicalMatches = indexed
        .filter(
          (k) =>
            isSafeRecordKey(k) &&
            Object.prototype.hasOwnProperty.call(recordBucket, k) &&
            isPlainObject(recordBucket[k]) &&
            buildLogicalGameId({ ...recordBucket[k], gameKey: k }) === gameKey
        )
        .map((k) => [k, recordBucket[k]]);
    }
  }
  if (logicalMatches.length === 0) {
    logicalMatches = safeEntries.filter(
      ([k, record]) => buildLogicalGameId({ ...record, gameKey: k }) === gameKey
    );
  }

  if (logicalMatches.length > 0) {
    if (normExePath) {
      const exeMatched = logicalMatches.find(([, record]) => {
        const rawRecordExe = typeof record.exePath === 'string' ? record.exePath.trim() : '';
        const normRecordExe = rawRecordExe
          ? normalizePathForPlatform(rawRecordExe, targetPlatform)
          : '';
        return normRecordExe && normRecordExe === normExePath;
      });
      if (exeMatched) {
        return { targetKey: exeMatched[0], record: exeMatched[1] };
      }
    }

    const primary = choosePrimaryEntryDeterministic(
      logicalMatches.map(([k, record]) => ({
        key: k,
        record,
        lastPlayed: record.lastPlayed,
        relativePath: record.relativePath || k,
      }))
    );
    return { targetKey: primary.key, record: primary.record };
  }

  return null;
}

export async function finalizeTrackedSession(
  context: LibraryActionContext,
  gameKey: string,
  durationMs: number,
  endedAt: number,
  exePath?: string,
  sessionId?: string
): Promise<FinalizeTrackedSessionResult> {
  if (!isValidGameKey(gameKey)) {
    return { committed: false, reason: 'game-not-found' };
  }

  assertNotDegraded(context, 'FINALIZE_TRACKED_SESSION', gameKey);

  const db = await context.loadDB();

  assertNotDegraded(context, 'FINALIZE_TRACKED_SESSION', gameKey);

  const existingCommittedIds: string[] = Array.isArray(db.committedSessionIds)
    ? db.committedSessionIds.filter(
        (id): id is string => typeof id === 'string' && id.length > 0
      )
    : [];
  const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (normalizedSessionId) {
    const alreadyCommitted =
      typeof context.hasCommittedSessionId === 'function'
        ? context.hasCommittedSessionId(normalizedSessionId)
        : new Set(existingCommittedIds).has(normalizedSessionId);
    if (alreadyCommitted) {
      return { committed: false, alreadyCommitted: true };
    }
  }

  const targetPlatform = context.targetPlatform;
  const normGameKey = normalizePathForPlatform(gameKey, targetPlatform);
  const normExePath =
    typeof exePath === 'string' && exePath.trim()
      ? normalizePathForPlatform(exePath.trim(), targetPlatform)
      : '';

  let targetBucket: 'games' | 'archivedGames' = 'games';
  let resolved: { targetKey: string; record: StoredGameRecord } | null =
    resolveSessionTargetInBucket<StoredGameRecord>(
      db.games,
      gameKey,
      normGameKey,
      normExePath,
      targetPlatform,
      context.getLogicalGameKeys
    );
  if (!resolved) {
    const archivedResolved = resolveSessionTargetInBucket<ArchivedGameRecord>(
      db.archivedGames,
      gameKey,
      normGameKey,
      normExePath,
      targetPlatform
    );
    if (archivedResolved) {
      resolved = archivedResolved;
      targetBucket = 'archivedGames';
    }
  }

  if (!resolved) {
    return { committed: false, reason: 'game-not-found' };
  }

  const { targetKey, record: targetRecord } = resolved;
  const safeDurationMs =
    typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
      ? durationMs
      : 0;
  const safeEndedAt =
    typeof endedAt === 'number' && Number.isFinite(endedAt) && endedAt > 0 ? endedAt : Date.now();

  const currentPlaytime =
    typeof targetRecord.playtime === 'number' && Number.isFinite(targetRecord.playtime)
      ? targetRecord.playtime
      : 0;
  const currentLastPlayed =
    typeof targetRecord.lastPlayed === 'number' && Number.isFinite(targetRecord.lastPlayed)
      ? targetRecord.lastPlayed
      : 0;

  const nextCommittedIds = normalizedSessionId
    ? (() => {
        const appended = [...existingCommittedIds, normalizedSessionId];
        return appended.length > MAX_COMMITTED_SESSION_IDS
          ? appended.slice(-MAX_COMMITTED_SESSION_IDS)
          : appended;
      })()
    : db.committedSessionIds;

  const nextDb: LibraryDatabase =
    targetBucket === 'games'
      ? {
          ...db,
          games: {
            ...readStoredGames(db),
            [targetKey]: {
              ...targetRecord,
              playtime: currentPlaytime + safeDurationMs,
              lastPlayed: Math.max(currentLastPlayed, safeEndedAt),
            },
          },
          ...(normalizedSessionId ? { committedSessionIds: nextCommittedIds } : {}),
        }
      : {
          ...db,
          archivedGames: {
            ...(isPlainObject(db.archivedGames) ? db.archivedGames : {}),
            [targetKey]: {
              ...(targetRecord as ArchivedGameRecord),
              playtime: currentPlaytime + safeDurationMs,
              lastPlayed: Math.max(currentLastPlayed, safeEndedAt),
            },
          },
          ...(normalizedSessionId ? { committedSessionIds: nextCommittedIds } : {}),
        };

  try {
    await persistWithFallback(context, nextDb);
  } catch (err: unknown) {
    safeLog(
      context.logger,
      'error',
      '[LIBRARY_STATE][FINALIZE_TRACKED_SESSION] Failed to persist mutation:',
      () => ({
        gameKey,
        error: err,
      })
    );
    throw err;
  }

  return {
    committed: true,
    targetKey,
    targetBucket,
  };
}
