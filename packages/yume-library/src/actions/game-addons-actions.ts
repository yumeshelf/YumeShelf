import type { GameAddonConfig } from '@yumeshelf/addons';
import { mergeGameAddons, normalizeGameAddons } from '../catalog/continuity.js';
import { isPlainObject, isSafeRecordKey } from '../identity/index.js';
import { safeLog } from '../logger.js';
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
  resolveLogicalGroupKeys,
  type LibraryActionContext,
} from './target-resolution.js';

function isStrictValidAddonId(addonId: unknown): addonId is string {
  return (
    typeof addonId === 'string' &&
    addonId.trim().length > 0 &&
    isSafeRecordKey(addonId) &&
    isSafeRecordKey(addonId.trim())
  );
}

function validateAndCloneAddonConfig(config: unknown): GameAddonConfig {
  if (!isPlainObject(config)) {
    throw new Error('Invalid add-on config: expected plain object');
  }
  if (!isStrictValidAddonId(config.addonId)) {
    throw new Error(`Invalid addonId: ${String(config.addonId)}`);
  }
  if (typeof config.enabled !== 'boolean') {
    throw new Error(`Invalid enabled flag for addonId "${config.addonId}": expected boolean`);
  }

  const cleanOnExit = typeof config.cleanOnExit === 'boolean' ? config.cleanOnExit : undefined;

  if (config.settings === undefined) {
    return {
      addonId: config.addonId,
      enabled: config.enabled,
      ...(cleanOnExit !== undefined ? { cleanOnExit } : {}),
    };
  }

  if (!isPlainObject(config.settings) || Object.getOwnPropertySymbols(config.settings).length > 0) {
    throw new Error(`Invalid settings for addonId "${config.addonId}": expected plain object`);
  }

  const cleanSettings: Record<string, string | number | boolean> = {};
  for (const key of Object.getOwnPropertyNames(config.settings)) {
    if (!isSafeRecordKey(key) || !isSafeRecordKey(key.trim())) {
      throw new Error(`Disallowed settings key "${key}" for addonId "${config.addonId}"`);
    }
    const val = config.settings[key];
    if (typeof val === 'string' || typeof val === 'boolean') {
      cleanSettings[key] = val;
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      cleanSettings[key] = val;
    } else {
      throw new Error(`Invalid settings value for key "${key}" on addonId "${config.addonId}"`);
    }
  }

  return {
    addonId: config.addonId,
    enabled: config.enabled,
    settings: cleanSettings,
    ...(cleanOnExit !== undefined ? { cleanOnExit } : {}),
  };
}

function cloneAddonEntry(entry: GameAddonConfig): GameAddonConfig {
  const cleanOnExit = typeof entry.cleanOnExit === 'boolean' ? entry.cleanOnExit : undefined;
  return entry.settings !== undefined
    ? {
        addonId: entry.addonId,
        enabled: entry.enabled,
        settings: { ...entry.settings },
        ...(cleanOnExit !== undefined ? { cleanOnExit } : {}),
      }
    : {
        addonId: entry.addonId,
        enabled: entry.enabled,
        ...(cleanOnExit !== undefined ? { cleanOnExit } : {}),
      };
}

function resolveLogicalGroupBaseAddons(
  games: Readonly<Record<string, StoredGameRecord>>,
  matchedKeys: readonly string[]
): GameAddonConfig[] {
  const groupRecords = matchedKeys
    .filter(
      (k) =>
        isSafeRecordKey(k) &&
        Object.prototype.hasOwnProperty.call(games, k) &&
        isPlainObject(games[k])
    )
    .map((k) => ({
      ...games[k],
      gameKey: k,
      relativePath: games[k].relativePath || k,
    }));
  if (groupRecords.length === 0) {
    return [];
  }
  const primary = choosePrimaryEntryDeterministic(groupRecords);
  return mergeGameAddons(primary?.addons, ...groupRecords.map((r) => r?.addons)) ?? [];
}

export async function setGameAddonConfig(
  context: LibraryActionContext,
  gameKey: string,
  config: GameAddonConfig
): Promise<GameAddonConfig[]> {
  if (!isValidGameKey(gameKey)) {
    throw new Error(`Invalid gameKey: ${String(gameKey)}`);
  }
  const validatedEntry = validateAndCloneAddonConfig(config);

  assertNotDegraded(context, 'SET_GAME_ADDON_CONFIG', gameKey);

  const db = await context.loadDB();

  assertNotDegraded(context, 'SET_GAME_ADDON_CONFIG', gameKey);

  const games = readStoredGames(db);
  const matchedKeys = resolveLogicalGroupKeys(games, gameKey, context.getLogicalGameKeys);
  if (matchedKeys.length === 0) {
    throw new Error(`Game not found: ${gameKey}`);
  }

  const baseAddons = resolveLogicalGroupBaseAddons(games, matchedKeys);
  const nextAddons: GameAddonConfig[] = [];
  let replaced = false;
  for (const existingEntry of baseAddons) {
    if (existingEntry.addonId === validatedEntry.addonId) {
      nextAddons.push(cloneAddonEntry(validatedEntry));
      replaced = true;
    } else {
      nextAddons.push(cloneAddonEntry(existingEntry));
    }
  }
  if (!replaced) {
    nextAddons.push(cloneAddonEntry(validatedEntry));
  }

  const nextGames: Record<string, StoredGameRecord> = { ...games };
  for (const k of matchedKeys) {
    if (isSafeRecordKey(k) && Object.prototype.hasOwnProperty.call(games, k) && games[k]) {
      nextGames[k] = {
        ...games[k],
        addons: nextAddons.map(cloneAddonEntry),
      };
    }
  }

  const nextDb: LibraryDatabase = {
    ...db,
    games: nextGames,
  };

  try {
    await persistWithFallback(context, nextDb);
    return nextAddons.map(cloneAddonEntry);
  } catch (err: unknown) {
    safeLog(
      context.logger,
      'error',
      '[LIBRARY_STATE][SET_GAME_ADDON_CONFIG] Failed to persist mutation:',
      () => ({
        gameKey,
        addonId: validatedEntry.addonId,
        error: err,
      })
    );
    throw err;
  }
}

export async function removeGameAddonConfig(
  context: LibraryActionContext,
  gameKey: string,
  addonId: string
): Promise<GameAddonConfig[]> {
  if (!isValidGameKey(gameKey)) {
    throw new Error(`Invalid gameKey: ${String(gameKey)}`);
  }
  if (!isStrictValidAddonId(addonId)) {
    throw new Error(`Invalid addonId: ${String(addonId)}`);
  }

  assertNotDegraded(context, 'REMOVE_GAME_ADDON_CONFIG', gameKey);

  const db = await context.loadDB();

  assertNotDegraded(context, 'REMOVE_GAME_ADDON_CONFIG', gameKey);

  const games = readStoredGames(db);
  const matchedKeys = resolveLogicalGroupKeys(games, gameKey, context.getLogicalGameKeys);
  if (matchedKeys.length === 0) {
    throw new Error(`Game not found: ${gameKey}`);
  }

  const baseAddons = resolveLogicalGroupBaseAddons(games, matchedKeys);
  const nextAddons = baseAddons.filter((entry) => entry.addonId !== addonId).map(cloneAddonEntry);

  const nextGames: Record<string, StoredGameRecord> = { ...games };
  for (const k of matchedKeys) {
    if (isSafeRecordKey(k) && Object.prototype.hasOwnProperty.call(games, k) && games[k]) {
      const nextRecord: StoredGameRecord = { ...games[k] };
      if (nextAddons.length > 0) {
        nextRecord.addons = nextAddons.map(cloneAddonEntry);
      } else {
        delete nextRecord.addons;
      }
      nextGames[k] = nextRecord;
    }
  }

  const nextDb: LibraryDatabase = {
    ...db,
    games: nextGames,
  };

  try {
    await persistWithFallback(context, nextDb);
    return nextAddons.map(cloneAddonEntry);
  } catch (err: unknown) {
    safeLog(
      context.logger,
      'error',
      '[LIBRARY_STATE][REMOVE_GAME_ADDON_CONFIG] Failed to persist mutation:',
      () => ({
        gameKey,
        addonId,
        error: err,
      })
    );
    throw err;
  }
}

function pruneBucketCow<T extends StoredGameRecord>(
  bucket: unknown,
  addonId: string
): { nextBucket: Record<string, T> | null; prunedCount: number } {
  if (!isPlainObject(bucket)) {
    return { nextBucket: null, prunedCount: 0 };
  }

  let nextBucket: Record<string, T> | null = null;
  let prunedCount = 0;

  for (const [key, record] of Object.entries(bucket)) {
    if (!isSafeRecordKey(key) || !isPlainObject(record) || !Array.isArray(record.addons)) {
      continue;
    }
    const hasTarget = record.addons.some(
      (entry: unknown) => isPlainObject(entry) && entry.addonId === addonId
    );
    if (!hasTarget) {
      continue;
    }

    if (nextBucket === null) {
      nextBucket = { ...(bucket as Record<string, T>) };
    }

    const remaining = normalizeGameAddons(
      record.addons.filter(
        (entry: unknown) => !(isPlainObject(entry) && entry.addonId === addonId)
      )
    );
    const nextRecord: T = { ...(record as T) };
    if (remaining && remaining.length > 0) {
      nextRecord.addons = remaining;
    } else {
      delete nextRecord.addons;
    }
    nextBucket[key] = nextRecord;
    prunedCount++;
  }

  return { nextBucket, prunedCount };
}

export async function pruneAddonFromAllGames(
  context: LibraryActionContext,
  addonId: string
): Promise<number> {
  if (!isStrictValidAddonId(addonId)) {
    throw new Error(`Invalid addonId: ${String(addonId)}`);
  }

  assertNotDegraded(context, 'PRUNE_ADDON_FROM_ALL_GAMES', addonId);

  const db = await context.loadDB();

  assertNotDegraded(context, 'PRUNE_ADDON_FROM_ALL_GAMES', addonId);

  const gamesResult = pruneBucketCow<StoredGameRecord>(db.games, addonId);
  const archivedResult = pruneBucketCow<ArchivedGameRecord>(db.archivedGames, addonId);
  const prunedCount = gamesResult.prunedCount + archivedResult.prunedCount;

  if (prunedCount === 0) {
    return 0;
  }

  const nextDb: LibraryDatabase = {
    ...db,
    ...(gamesResult.nextBucket !== null ? { games: gamesResult.nextBucket } : {}),
    ...(archivedResult.nextBucket !== null ? { archivedGames: archivedResult.nextBucket } : {}),
  };

  try {
    await persistWithFallback(context, nextDb);
    return prunedCount;
  } catch (err: unknown) {
    safeLog(
      context.logger,
      'error',
      '[LIBRARY_STATE][PRUNE_ADDON_FROM_ALL_GAMES] Failed to persist mutation:',
      () => ({
        addonId,
        error: err,
      })
    );
    throw err;
  }
}
