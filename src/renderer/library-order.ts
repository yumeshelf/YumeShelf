import type { GameEntry } from './types/game';
import type { UiStorageAdapter } from './state/ui-runtime-state';
import {
  readVersionedStringList,
  writeVersionedStringList,
} from './state/versioned-string-list';

const CUSTOM_ORDER_STORAGE_KEY = 'yumeshelf_custom_order';
const LOG_PREFIX = '[LIBRARY-ORDER]';

const defaultStorage: UiStorageAdapter =
  typeof localStorage !== 'undefined'
    ? localStorage
    : {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      };

export function getGameKey(game: Partial<GameEntry> | null | undefined): string {
  if (!game) return '';
  if (game.instanceId && !Array.isArray(game.instances) && !game.primaryInstance) {
    return game.gameKey || game.instanceId || game.relativePath || game.folderName || '';
  }
  return game.gameKey || game.gameId || game.relativePath || game.folderName || '';
}

export function readStoredCustomOrder(
  storage: UiStorageAdapter = defaultStorage,
  nowProvider: () => number = Date.now
): string[] {
  return readVersionedStringList(
    storage,
    CUSTOM_ORDER_STORAGE_KEY,
    { payloadField: 'order', allowLegacyArray: true, logPrefix: LOG_PREFIX },
    nowProvider
  );
}

export function resolveCustomOrder(
  games: readonly GameEntry[],
  storedOrder: readonly string[] = readStoredCustomOrder()
): string[] {
  const rawOrder = Array.isArray(storedOrder) ? storedOrder : readStoredCustomOrder();
  const keySet = new Set(games.map((g) => getGameKey(g)).filter(Boolean));
  const aliasMatches = new Map<string, string[]>();

  for (const game of games) {
    const primaryKey = getGameKey(game);
    if (!primaryKey) continue;

    const aliases = [
      String(game.gameKey || '').trim(),
      String(game.gameId || '').trim(),
      String(game.folderName || '').trim(),
      String(game.primaryInstance?.gameKey || '').trim(),
    ].filter(Boolean);

    for (const alias of aliases) {
      const matches = aliasMatches.get(alias) || [];
      if (!matches.includes(primaryKey)) {
        matches.push(primaryKey);
      }
      aliasMatches.set(alias, matches);
    }
  }

  const migratedOrder: string[] = [];
  for (const entry of rawOrder) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (!trimmed) continue;

    if (keySet.has(trimmed)) {
      migratedOrder.push(trimmed);
      continue;
    }

    const matches = aliasMatches.get(trimmed) || [];
    if (matches.length === 1) {
      migratedOrder.push(matches[0]);
    }
  }

  const nextOrder: string[] = [];
  const seen = new Set<string>();

  for (const key of migratedOrder) {
    if (keySet.has(key) && !seen.has(key)) {
      nextOrder.push(key);
      seen.add(key);
    }
  }

  for (const game of games) {
    const key = getGameKey(game);
    if (key && !seen.has(key)) {
      nextOrder.push(key);
      seen.add(key);
    }
  }

  return nextOrder;
}

export function areStringArraysEqual(
  a?: readonly string[] | null,
  b?: readonly string[] | null
): boolean {
  if (a === b) return true;
  const aLen = a?.length ?? 0;
  const bLen = b?.length ?? 0;
  if (aLen === 0 && bLen === 0) return true;
  if (aLen !== bLen || !a || !b) return false;
  for (let i = 0; i < aLen; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function writeCustomOrder(
  order: readonly string[],
  storage: UiStorageAdapter = defaultStorage
): void {
  writeVersionedStringList(storage, CUSTOM_ORDER_STORAGE_KEY, order, {
    payloadField: 'order',
    logPrefix: LOG_PREFIX,
  });
}

export function migrateStoredCustomOrderAliases(
  games: readonly GameEntry[],
  storedOrder: readonly string[]
): string[] | null {
  if (!Array.isArray(storedOrder) || storedOrder.length === 0 || !Array.isArray(games) || games.length === 0) {
    return null;
  }

  const keySet = new Set(games.map((g) => getGameKey(g)).filter(Boolean));
  const aliasMatches = new Map<string, string[]>();

  for (const game of games) {
    const primaryKey = getGameKey(game);
    if (!primaryKey) continue;

    const aliases = [
      String(game.gameKey || '').trim(),
      String(game.gameId || '').trim(),
      String(game.folderName || '').trim(),
      String(game.primaryInstance?.gameKey || '').trim(),
    ].filter(Boolean);

    for (const alias of aliases) {
      if (alias === primaryKey) continue;
      const matches = aliasMatches.get(alias) || [];
      if (!matches.includes(primaryKey)) {
        matches.push(primaryKey);
      }
      aliasMatches.set(alias, matches);
    }
  }

  let didMutate = false;
  const migrated: string[] = [];
  const seen = new Set<string>();

  for (const entry of storedOrder) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (!trimmed) continue;

    let targetKey = trimmed;
    // 1. Canonical Key Precedence: If keySet has trimmed, strictly preserve as canonical key; NEVER remap to another game's alias
    if (keySet.has(trimmed)) {
      targetKey = trimmed;
    } else {
      // 2. Ambiguity Elimination: Remap ONLY if matches.length === 1 (unambiguous 1:1 match)
      const matches = aliasMatches.get(trimmed) || [];
      if (matches.length === 1) {
        targetKey = matches[0];
        didMutate = true;
      }
      // Ambiguous matches (> 1) and unknown keys (0, such as disconnected drives) MUST be preserved intact without modification
    }

    if (!seen.has(targetKey)) {
      migrated.push(targetKey);
      seen.add(targetKey);
    } else {
      didMutate = true;
    }
  }

  return didMutate || !areStringArraysEqual(storedOrder, migrated) ? migrated : null;
}
