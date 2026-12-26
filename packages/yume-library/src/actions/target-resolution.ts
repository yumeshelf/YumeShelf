import {
  buildLogicalGameId,
  choosePrimaryRecord,
  compareLogicalRecordDepth,
} from '../catalog/continuity.js';
import { isPlainObject, isSafeRecordKey, type PlatformInput } from '../identity/index.js';
import { safeLog, type LibraryLogger } from '../logger.js';
import type {
  CategoryStatePort,
  LibraryDatabase,
  StoredGameRecord,
} from '../schema/types.js';
import type { ILibraryFileSystem } from '../vfs.js';

export interface LibraryActionContext {
  readonly categoryState?: CategoryStatePort | null;
  readonly fs?: ILibraryFileSystem | null;
  readonly targetPlatform?: PlatformInput;
  readonly logger?: LibraryLogger;
  readonly loadDB: () => Promise<Readonly<LibraryDatabase>>;
  readonly saveDB: (db: LibraryDatabase) => Promise<void>;
  readonly persistDbDirectly?: (db: LibraryDatabase) => Promise<void>;
  readonly isDegraded?: () => boolean;
  readonly queue?: <T>(task: () => Promise<T>) => Promise<T>;
  readonly getLogicalGameKeys?: (logicalId: string) => readonly string[];
  readonly hasCommittedSessionId?: (sessionId: string) => boolean;
}

export type LogicalGroupKeysLookup = (logicalId: string) => readonly string[];

export function isValidGameKey(gameKey: unknown): gameKey is string {
  return (
    typeof gameKey === 'string' &&
    gameKey.trim().length > 0 &&
    isSafeRecordKey(gameKey) &&
    isSafeRecordKey(gameKey.trim())
  );
}

export function readStoredGames(
  db: Readonly<LibraryDatabase>
): Readonly<Record<string, StoredGameRecord>> {
  return isPlainObject(db.games) ? (db.games as Readonly<Record<string, StoredGameRecord>>) : {};
}

export function assertNotDegraded(
  context: Pick<LibraryActionContext, 'isDegraded' | 'logger'>,
  actionTag: string,
  gameKey: string
): void {
  if (context.isDegraded?.() === true) {
    safeLog(
      context.logger,
      'warn',
      `[LIBRARY_STATE][${actionTag}] Operation aborted: database is in DEGRADED state`,
      () => ({ gameKey })
    );
    throw new Error('Database is in degraded state');
  }
}

export async function persistWithFallback(
  context: Pick<LibraryActionContext, 'saveDB' | 'persistDbDirectly'>,
  db: LibraryDatabase
): Promise<void> {
  const persistFn = context.persistDbDirectly ?? context.saveDB;
  await persistFn(db);
}

export function choosePrimaryEntryDeterministic<
  T extends { readonly lastPlayed?: number; readonly relativePath?: string }
>(records: readonly T[]): T {
  const preSorted = [...records].sort((a, b) =>
    compareLogicalRecordDepth(
      { relativePath: a.relativePath ?? '' },
      { relativePath: b.relativePath ?? '' }
    )
  );
  return choosePrimaryRecord(preSorted);
}

export function resolveLogicalGroupKeys(
  games: Readonly<Record<string, StoredGameRecord>>,
  gameKey: string,
  logicalGameKeysLookup?: LogicalGroupKeysLookup
): string[] {
  if (!isValidGameKey(gameKey)) {
    return [];
  }

  const targetRecord =
    Object.prototype.hasOwnProperty.call(games, gameKey) && isPlainObject(games[gameKey])
      ? games[gameKey]
      : undefined;
  const targetGameId = targetRecord
    ? buildLogicalGameId({ ...targetRecord, gameKey })
    : gameKey.startsWith('game:') || gameKey.startsWith('path:')
      ? gameKey
      : undefined;

  if (!targetGameId) {
    return [];
  }

  if (typeof logicalGameKeysLookup === 'function') {
    const indexed = logicalGameKeysLookup(targetGameId);
    if (indexed.length > 0) {
      const verified = indexed.filter(
        (k) =>
          isSafeRecordKey(k) &&
          Object.prototype.hasOwnProperty.call(games, k) &&
          isPlainObject(games[k]) &&
          buildLogicalGameId({ ...games[k], gameKey: k }) === targetGameId
      );
      if (verified.length > 0 && (!targetRecord || verified.includes(gameKey))) {
        return verified;
      }
    }
  }

  return Object.entries(games)
    .filter(
      ([k, record]) =>
        isSafeRecordKey(k) &&
        Object.prototype.hasOwnProperty.call(games, k) &&
        isPlainObject(record) &&
        buildLogicalGameId({ ...record, gameKey: k }) === targetGameId
    )
    .map(([k]) => k);
}

export function resolvePrimaryLogicalGameKey(
  games: Readonly<Record<string, StoredGameRecord>>,
  gameKey: string,
  logicalGameKeysLookup?: LogicalGroupKeysLookup
): string | null {
  if (!isValidGameKey(gameKey)) {
    return null;
  }

  if (Object.prototype.hasOwnProperty.call(games, gameKey) && isPlainObject(games[gameKey])) {
    return gameKey;
  }

  const matchedKeys = resolveLogicalGroupKeys(games, gameKey, logicalGameKeysLookup);
  if (matchedKeys.length === 0) {
    return null;
  }

  const candidates = matchedKeys.map((k) => ({
    key: k,
    lastPlayed: games[k].lastPlayed,
    relativePath: games[k].relativePath || k,
  }));
  return choosePrimaryEntryDeterministic(candidates).key;
}
