import { isPlainObject, isSafeRecordKey } from '../identity/index.js';
import type {
  HiddenGameReason,
  HiddenGameRecord,
  LibraryDatabase,
  StoredGameRecord,
} from '../schema/types.js';
import {
  assertNotDegraded,
  isValidGameKey,
  persistWithFallback,
  readStoredGames,
  resolvePrimaryLogicalGameKey,
  type LibraryActionContext,
} from './target-resolution.js';

export interface HiddenGameSummary {
  gameKey: string;
  name: string;
  exePath: string;
  folderPath: string;
  hiddenAt: number;
  hiddenReason: HiddenGameReason;
}

export async function hideGame(
  context: LibraryActionContext,
  gameKey: string
): Promise<{ ok: boolean; hiddenCount?: number; error?: string }> {
  if (!isValidGameKey(gameKey)) {
    return { ok: false, error: 'Invalid game key' };
  }

  assertNotDegraded(context, 'HIDE_GAME', gameKey);

  const db = await context.loadDB();

  assertNotDegraded(context, 'HIDE_GAME', gameKey);

  const games = readStoredGames(db);
  const targetKey = resolvePrimaryLogicalGameKey(games, gameKey, context.getLogicalGameKeys);

  if (!targetKey || !Object.prototype.hasOwnProperty.call(games, targetKey) || !games[targetKey]) {
    return { ok: false, error: 'Game not found' };
  }

  const prevRecord = games[targetKey];
  const existingHidden = isPlainObject(db.hiddenGames)
    ? (db.hiddenGames as Readonly<Record<string, HiddenGameRecord>>)
    : {};
  const nextHidden: Record<string, HiddenGameRecord> = {
    ...existingHidden,
    [targetKey]: {
      ...prevRecord,
      hiddenAt: Date.now(),
      hiddenReason: 'manual',
      hiddenFromKey: targetKey,
    },
  };

  const nextGames: Record<string, StoredGameRecord> = { ...games };
  delete nextGames[targetKey];

  const nextDb: LibraryDatabase = {
    ...db,
    games: nextGames,
    hiddenGames: nextHidden,
  };
  if (Array.isArray(db.unhiddenGameKeys)) {
    nextDb.unhiddenGameKeys = db.unhiddenGameKeys.filter(
      (k) => k !== targetKey && k !== gameKey
    );
  }

  await persistWithFallback(context, nextDb);
  return { ok: true, hiddenCount: Object.keys(nextHidden).length };
}

export async function unhideGame(
  context: LibraryActionContext,
  gameKey: string
): Promise<{ ok: boolean; gameKey?: string; error?: string }> {
  if (!isValidGameKey(gameKey)) {
    return { ok: false, error: 'Invalid game key' };
  }

  assertNotDegraded(context, 'UNHIDE_GAME', gameKey);

  const db = await context.loadDB();

  assertNotDegraded(context, 'UNHIDE_GAME', gameKey);

  const hiddenGames = isPlainObject(db.hiddenGames)
    ? (db.hiddenGames as Readonly<Record<string, HiddenGameRecord>>)
    : {};

  if (!Object.prototype.hasOwnProperty.call(hiddenGames, gameKey) || !hiddenGames[gameKey]) {
    return { ok: false, error: 'Hidden item not found' };
  }

  const prevHiddenRecord = hiddenGames[gameKey];
  const {
    hiddenAt: _hiddenAt,
    hiddenReason,
    hiddenFromKey: _hiddenFromKey,
    ...restoredRecord
  } = prevHiddenRecord;

  const games = readStoredGames(db);
  const nextGames: Record<string, StoredGameRecord> = { ...games };
  if (!Object.prototype.hasOwnProperty.call(nextGames, gameKey)) {
    nextGames[gameKey] = { ...restoredRecord };
  }

  const nextHidden: Record<string, HiddenGameRecord> = { ...hiddenGames };
  delete nextHidden[gameKey];

  const nextDb: LibraryDatabase = {
    ...db,
    games: nextGames,
    hiddenGames: nextHidden,
  };

  if (hiddenReason === 'auto') {
    const nextUnhidden = new Set<string>(
      Array.isArray(db.unhiddenGameKeys)
        ? db.unhiddenGameKeys.filter(
            (k): k is string => typeof k === 'string' && isSafeRecordKey(k)
          )
        : []
    );
    nextUnhidden.add(gameKey);
    nextDb.unhiddenGameKeys = Array.from(nextUnhidden);
  }

  await persistWithFallback(context, nextDb);
  return { ok: true, gameKey };
}

export async function listHiddenGames(
  context: Pick<LibraryActionContext, 'loadDB'>
): Promise<HiddenGameSummary[]> {
  const db = await context.loadDB();
  const hiddenGames = isPlainObject(db.hiddenGames)
    ? (db.hiddenGames as Readonly<Record<string, HiddenGameRecord>>)
    : {};
  const items: HiddenGameSummary[] = [];

  for (const [gameKey, record] of Object.entries(hiddenGames)) {
    if (!isSafeRecordKey(gameKey) || !isPlainObject(record)) continue;
    items.push({
      gameKey,
      name:
        typeof record.name === 'string' && record.name.trim()
          ? record.name
          : typeof record.folderName === 'string' && record.folderName
            ? record.folderName
            : gameKey,
      exePath: typeof record.exePath === 'string' ? record.exePath : '',
      folderPath: typeof record.folderPath === 'string' ? record.folderPath : '',
      hiddenAt: typeof record.hiddenAt === 'number' ? record.hiddenAt : 0,
      hiddenReason: record.hiddenReason === 'auto' ? 'auto' : 'manual',
    });
  }

  items.sort((a, b) => b.hiddenAt - a.hiddenAt);
  return [...items];
}
