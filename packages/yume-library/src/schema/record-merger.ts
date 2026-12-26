import { mergeGameAddons, normalizeGameAddons } from '../catalog/continuity.js';
import type { StoredGameRecord } from './types.js';

export type StoredGameMergeStrategy = 'canonical' | 'existing-wins' | 'overlay';

export interface MergeStoredGameRecordOptions {
  readonly canonicalGameKey?: string;
  readonly relativePath?: string;
  readonly folderPath?: string;
  readonly folderName?: string;
  readonly strategy?: StoredGameMergeStrategy;
  readonly now?: number;
}

function applyOptionalField<K extends keyof StoredGameRecord>(
  target: StoredGameRecord,
  key: K,
  value: StoredGameRecord[K] | undefined
): void {
  if (value !== undefined) {
    target[key] = value;
  } else {
    delete target[key];
  }
}

export function mergeStoredGameRecords(
  existing: StoredGameRecord | undefined,
  incoming: StoredGameRecord,
  options: MergeStoredGameRecordOptions = {}
): StoredGameRecord {
  const strategy: StoredGameMergeStrategy = options.strategy ?? 'canonical';
  const now = options.now ?? Date.now();

  if (!existing) {
    const created: StoredGameRecord = { ...incoming };
    if (options.canonicalGameKey !== undefined) {
      created.gameKey = options.canonicalGameKey;
    }
    if (options.relativePath !== undefined) {
      created.relativePath = options.relativePath;
    } else if (options.canonicalGameKey !== undefined) {
      created.relativePath = options.canonicalGameKey;
    }
    if (options.folderPath !== undefined) {
      created.folderPath = options.folderPath;
    }
    if (options.folderName !== undefined) {
      created.folderName = options.folderName;
    }
    const normalizedCreatedAddons = normalizeGameAddons(incoming.addons);
    if (normalizedCreatedAddons) {
      created.addons = normalizedCreatedAddons;
    } else {
      delete created.addons;
    }
    return created;
  }

  const mergedName = existing.customName
    ? existing.name
    : incoming.customName
      ? incoming.name
      : existing.name || incoming.name;
  const mergedSaveFolderOverride = existing.saveFolderOverride || incoming.saveFolderOverride;
  const mergedEs3Password = existing.es3Password || incoming.es3Password;
  const mergedRunnerConfig = existing.runnerConfig || incoming.runnerConfig;
  const mergedDateAdded = Math.min(existing.dateAdded || now, incoming.dateAdded || now);
  const mergedAddons = mergeGameAddons(existing.addons, incoming.addons);

  if (strategy === 'existing-wins') {
    const merged: StoredGameRecord = {
      ...existing,
      playtime: Math.max(existing.playtime || 0, incoming.playtime || 0),
      lastPlayed: Math.max(existing.lastPlayed || 0, incoming.lastPlayed || 0),
      favorite: Boolean(existing.favorite || incoming.favorite),
      customName: Boolean(existing.customName || incoming.customName),
      name: mergedName,
      dateAdded: mergedDateAdded,
    };
    applyOptionalField(merged, 'saveFolderOverride', mergedSaveFolderOverride);
    applyOptionalField(merged, 'es3Password', mergedEs3Password);
    applyOptionalField(merged, 'runnerConfig', mergedRunnerConfig);
    if (mergedAddons) {
      merged.addons = mergedAddons;
    } else {
      delete merged.addons;
    }
    return merged;
  }

  if (strategy === 'overlay') {
    const merged: StoredGameRecord = {
      ...existing,
      ...incoming,
      playtime: Math.max(existing.playtime || 0, incoming.playtime || 0),
      lastPlayed: Math.max(existing.lastPlayed || 0, incoming.lastPlayed || 0),
      favorite: Boolean(existing.favorite || incoming.favorite),
      manual: Boolean(existing.manual || incoming.manual),
      customName: Boolean(existing.customName || incoming.customName),
      name: mergedName,
      dateAdded: mergedDateAdded,
    };
    applyOptionalField(merged, 'saveFolderOverride', mergedSaveFolderOverride);
    applyOptionalField(merged, 'es3Password', mergedEs3Password);
    applyOptionalField(merged, 'runnerConfig', mergedRunnerConfig);
    if (mergedAddons) {
      merged.addons = mergedAddons;
    } else {
      delete merged.addons;
    }
    return merged;
  }

  const exeWinner = existing.manual
    ? existing
    : incoming.manual
      ? incoming
      : existing.exePath
        ? existing
        : incoming;
  const engineSource = exeWinner.manual ? exeWinner : existing.engine ? existing : incoming;

  const merged: StoredGameRecord = {
    ...existing,
    ...incoming,
    favorite: Boolean(existing.favorite || incoming.favorite),
    manual: Boolean(existing.manual || incoming.manual),
    engine: engineSource.engine ?? null,
    exePath: exeWinner.exePath,
    folderPath: options.folderPath ?? (existing.folderPath || incoming.folderPath),
    playtime: Math.max(existing.playtime || 0, incoming.playtime || 0),
    lastPlayed: Math.max(existing.lastPlayed || 0, incoming.lastPlayed || 0),
    name: mergedName,
    customName: Boolean(existing.customName || incoming.customName),
    dateAdded: mergedDateAdded,
  };

  if (options.canonicalGameKey !== undefined) {
    merged.gameKey = options.canonicalGameKey;
  }
  if (options.relativePath !== undefined) {
    merged.relativePath = options.relativePath;
  } else if (options.canonicalGameKey !== undefined) {
    merged.relativePath = options.canonicalGameKey;
  }
  const mergedFolderName = options.folderName ?? (existing.folderName || incoming.folderName);
  applyOptionalField(merged, 'folderName', mergedFolderName);
  applyOptionalField(merged, 'platform', existing.platform || incoming.platform);
  applyOptionalField(
    merged,
    'sizeBytes',
    typeof existing.sizeBytes === 'number' ? existing.sizeBytes : incoming.sizeBytes
  );
  applyOptionalField(
    merged,
    'sizeMtime',
    typeof existing.sizeMtime === 'number' ? existing.sizeMtime : incoming.sizeMtime
  );
  applyOptionalField(merged, 'saveFolderOverride', mergedSaveFolderOverride);
  applyOptionalField(merged, 'es3Password', mergedEs3Password);
  applyOptionalField(merged, 'runnerConfig', mergedRunnerConfig);

  if (typeof engineSource.engineExePath === 'string' && engineSource.engineExePath.trim()) {
    merged.engineExePath = engineSource.engineExePath.trim();
  } else {
    delete merged.engineExePath;
  }
  if (typeof engineSource.engineRulesVersion === 'number') {
    merged.engineRulesVersion = engineSource.engineRulesVersion;
  } else {
    delete merged.engineRulesVersion;
  }
  if (mergedAddons) {
    merged.addons = mergedAddons;
  } else {
    delete merged.addons;
  }
  return merged;
}
