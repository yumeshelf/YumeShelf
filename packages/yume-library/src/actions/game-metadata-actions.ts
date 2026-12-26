import { redactErrorCause, redactSecrets } from '@yumeshelf/translator';
import { isSafeRecordKey } from '../identity/index.js';
import { safeLog } from '../logger.js';
import type { LibraryDatabase, StoredGameRecord } from '../schema/types.js';
import {
  assertNotDegraded,
  isValidGameKey,
  persistWithFallback,
  readStoredGames,
  resolveLogicalGroupKeys,
  resolvePrimaryLogicalGameKey,
  type LibraryActionContext,
} from './target-resolution.js';

export async function renameGame(
  context: LibraryActionContext,
  gameKey: string,
  newName: string
): Promise<boolean> {
  if (!isValidGameKey(gameKey)) {
    return false;
  }

  assertNotDegraded(context, 'RENAME_GAME', gameKey);

  const db = await context.loadDB();

  assertNotDegraded(context, 'RENAME_GAME', gameKey);

  const games = readStoredGames(db);
  const matchedKeys = resolveLogicalGroupKeys(games, gameKey, context.getLogicalGameKeys);
  if (matchedKeys.length === 0) {
    return false;
  }

  const nextGames: Record<string, StoredGameRecord> = { ...games };
  for (const k of matchedKeys) {
    if (isSafeRecordKey(k) && Object.prototype.hasOwnProperty.call(games, k) && games[k]) {
      nextGames[k] = {
        ...games[k],
        name: newName,
        customName: true,
      };
    }
  }

  const nextDb: LibraryDatabase = {
    ...db,
    games: nextGames,
  };

  try {
    await persistWithFallback(context, nextDb);
    return true;
  } catch (err: unknown) {
    safeLog(context.logger, 'error', '[LIBRARY_STATE][RENAME_GAME] Failed to persist mutation:', () => ({
      gameKey,
      error: err,
    }));
    throw err;
  }
}

export async function toggleFavorite(
  context: LibraryActionContext,
  gameKey: string,
  targetFavorite?: boolean
): Promise<boolean> {
  if (!isValidGameKey(gameKey)) {
    throw new Error(`Game not found: ${gameKey}`);
  }

  assertNotDegraded(context, 'TOGGLE_FAVORITE', gameKey);

  const db = await context.loadDB();

  assertNotDegraded(context, 'TOGGLE_FAVORITE', gameKey);

  const games = readStoredGames(db);
  const matchedKeys = resolveLogicalGroupKeys(games, gameKey, context.getLogicalGameKeys);

  if (matchedKeys.length === 0) {
    throw new Error(`Game not found: ${gameKey}`);
  }

  const currentFavorite = matchedKeys.some((k) => Boolean(games[k]?.favorite));
  const nextFavorite = typeof targetFavorite === 'boolean' ? targetFavorite : !currentFavorite;

  const nextGames: Record<string, StoredGameRecord> = { ...games };
  for (const k of matchedKeys) {
    if (isSafeRecordKey(k) && Object.prototype.hasOwnProperty.call(games, k) && games[k]) {
      nextGames[k] = {
        ...games[k],
        favorite: nextFavorite,
      };
    }
  }

  const nextDb: LibraryDatabase = {
    ...db,
    games: nextGames,
  };

  try {
    await persistWithFallback(context, nextDb);
    return nextFavorite;
  } catch (err: unknown) {
    safeLog(
      context.logger,
      'error',
      '[LIBRARY_STATE][TOGGLE_FAVORITE] Failed to persist favorite toggle:',
      () => ({
        gameKey,
        targetFavorite,
        error: err,
      })
    );
    throw err;
  }
}

export async function getGameRecord(
  context: Pick<LibraryActionContext, 'loadDB' | 'getLogicalGameKeys'>,
  gameKey: string
): Promise<StoredGameRecord | null> {
  if (!isValidGameKey(gameKey)) {
    return null;
  }

  const db = await context.loadDB();
  const games = readStoredGames(db);
  const targetKey = resolvePrimaryLogicalGameKey(games, gameKey, context.getLogicalGameKeys);

  if (!targetKey) {
    return null;
  }

  return { ...games[targetKey] };
}

export async function setSaveFolderOverride(
  context: LibraryActionContext,
  gameKey: string,
  folderPath: string
): Promise<{ ok: true; saveFolderOverride: string | null } | null> {
  if (!isValidGameKey(gameKey)) {
    return null;
  }

  assertNotDegraded(context, 'SET_SAVE_FOLDER_OVERRIDE', gameKey);

  const db = await context.loadDB();

  assertNotDegraded(context, 'SET_SAVE_FOLDER_OVERRIDE', gameKey);

  const games = readStoredGames(db);
  const targetKey = resolvePrimaryLogicalGameKey(games, gameKey, context.getLogicalGameKeys);

  if (!targetKey || !Object.prototype.hasOwnProperty.call(games, targetKey) || !games[targetKey]) {
    return null;
  }

  const nextOverride = folderPath || undefined;
  const nextRecord: StoredGameRecord = { ...games[targetKey] };
  if (nextOverride !== undefined) {
    nextRecord.saveFolderOverride = nextOverride;
  } else {
    delete nextRecord.saveFolderOverride;
  }

  const nextDb: LibraryDatabase = {
    ...db,
    games: {
      ...games,
      [targetKey]: nextRecord,
    },
  };

  try {
    await persistWithFallback(context, nextDb);
    return { ok: true, saveFolderOverride: nextOverride || null };
  } catch (err: unknown) {
    safeLog(
      context.logger,
      'error',
      '[LIBRARY_STATE][SET_SAVE_FOLDER_OVERRIDE] Failed to persist mutation:',
      () => ({
        gameKey,
        ...(folderPath ? { folderPath } : {}),
        error: err,
      })
    );
    throw err;
  }
}

export async function getGameEs3Password(
  context: Pick<LibraryActionContext, 'loadDB' | 'getLogicalGameKeys'>,
  gameKey: string
): Promise<string | null> {
  if (!isValidGameKey(gameKey)) {
    return null;
  }
  const record = await getGameRecord(context, gameKey);
  if (typeof record?.es3Password === 'string' && record.es3Password.trim()) {
    return record.es3Password.trim();
  }
  return null;
}

export async function setGameEs3Password(
  context: LibraryActionContext,
  gameKey: string,
  password: string | null
): Promise<{ ok: boolean; hasEs3Password: boolean } | null> {
  if (!isValidGameKey(gameKey)) {
    return null;
  }

  assertNotDegraded(context, 'SET_ES3_PASSWORD', gameKey);

  const db = await context.loadDB();

  assertNotDegraded(context, 'SET_ES3_PASSWORD', gameKey);

  const games = readStoredGames(db);
  const targetKey = resolvePrimaryLogicalGameKey(games, gameKey, context.getLogicalGameKeys);

  if (!targetKey || !Object.prototype.hasOwnProperty.call(games, targetKey) || !games[targetKey]) {
    return null;
  }

  const normalizedPassword =
    typeof password === 'string' && password.trim() ? password.trim() : undefined;
  const previousPassword = games[targetKey].es3Password;

  const nextRecord: StoredGameRecord = { ...games[targetKey] };
  if (normalizedPassword !== undefined) {
    nextRecord.es3Password = normalizedPassword;
  } else {
    delete nextRecord.es3Password;
  }

  const nextDb: LibraryDatabase = {
    ...db,
    games: {
      ...games,
      [targetKey]: nextRecord,
    },
  };

  try {
    await persistWithFallback(context, nextDb);
  } catch (err: unknown) {
    const secrets = [normalizedPassword, previousPassword].filter(
      (value): value is string => typeof value === 'string'
    );
    const sanitizedError = redactErrorCause(err, secrets);
    safeLog(
      context.logger,
      'error',
      '[LIBRARY_STATE][SET_ES3_PASSWORD] Failed to persist ES3 password:',
      () => ({
        gameKey,
        error:
          sanitizedError instanceof Error
            ? sanitizedError.message
            : redactSecrets(String(err), secrets),
        ...(sanitizedError instanceof Error && sanitizedError.stack
          ? { stack: sanitizedError.stack }
          : {}),
        ...(sanitizedError instanceof Error &&
        'cause' in sanitizedError &&
        sanitizedError.cause !== undefined
          ? { cause: sanitizedError.cause }
          : {}),
      })
    );
    throw err;
  }

  return { ok: true, hasEs3Password: normalizedPassword !== undefined };
}
