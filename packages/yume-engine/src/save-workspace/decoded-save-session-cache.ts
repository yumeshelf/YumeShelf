import { safeLog } from '../save-codecs/safe-log.js';
import type {
  CanonicalSaveStrategy,
  EngineLogger,
  SaveMetadataDto,
  SaveTabDto,
  SlotDescriptor,
} from '../types.js';

export interface DecodedSaveCacheEntry {
  readonly strategy: CanonicalSaveStrategy | 'generic';
  readonly decodedData: unknown;
  readonly metadata: SaveMetadataDto;
  readonly fileSize: number;
  readonly mtimeMs: number;
  cachedAt: number;
  readonly estimatedBytes: number;
  readonly allowLargeSaves: boolean;
  readonly slotDescriptors: ReadonlyMap<string, SlotDescriptor>;
  readonly tabs: readonly SaveTabDto[];
}

export interface DecodedSaveCacheEntryInput {
  readonly strategy: CanonicalSaveStrategy | 'generic';
  readonly decodedData: unknown;
  readonly metadata: SaveMetadataDto;
  readonly fileSize: number;
  readonly mtimeMs: number;
  readonly allowLargeSaves: boolean;
  readonly slotDescriptors: ReadonlyMap<string, SlotDescriptor>;
  readonly tabs: readonly SaveTabDto[];
}

export interface DecodedSaveSessionCacheOptions {
  readonly maxEntries?: number;
  readonly maxEstimatedBytes?: number;
  readonly idleTtlMs?: number;
  readonly now?: () => number;
  readonly logger?: EngineLogger;
}

export const DEFAULT_DECODED_CACHE_MAX_ENTRIES = 2;
export const DEFAULT_DECODED_CACHE_MAX_ESTIMATED_BYTES = 256 * 1024 * 1024;
export const DEFAULT_DECODED_CACHE_IDLE_TTL_MS = 5 * 60 * 1000;

export function estimateDecodedSaveBytes(fileSize: number): number {
  if (typeof fileSize !== 'number' || !Number.isFinite(fileSize) || fileSize <= 0) {
    return 0;
  }
  return Math.trunc(fileSize) * 4;
}

/**
 * Bounded LRU / TTL / byte-budget cache for decoded save payloads.
 * Uses nested maps keyed by `(gameKey, fileName)` so arbitrary keys (including
 * keys containing `\0`) cannot collide, enforces TTL lazily on access/insert
 * with zero timers or signal listeners, and estimates memory in O(1) as `fileSize * 4`.
 */
export class DecodedSaveSessionCache {
  private readonly maxEntries: number;
  private readonly maxEstimatedBytes: number;
  private readonly idleTtlMs: number;
  private readonly now: () => number;
  private readonly logger?: EngineLogger;

  private readonly byGame = new Map<string, Map<string, DecodedSaveCacheEntry>>();
  private readonly lru = new Map<DecodedSaveCacheEntry, { readonly gameKey: string; readonly fileName: string }>();
  private totalEstimatedBytes = 0;

  constructor(options?: DecodedSaveSessionCacheOptions) {
    this.maxEntries =
      typeof options?.maxEntries === 'number' && Number.isFinite(options.maxEntries) && options.maxEntries >= 0
        ? Math.trunc(options.maxEntries)
        : DEFAULT_DECODED_CACHE_MAX_ENTRIES;
    this.maxEstimatedBytes =
      typeof options?.maxEstimatedBytes === 'number' &&
      Number.isFinite(options.maxEstimatedBytes) &&
      options.maxEstimatedBytes >= 0
        ? Math.trunc(options.maxEstimatedBytes)
        : DEFAULT_DECODED_CACHE_MAX_ESTIMATED_BYTES;
    this.idleTtlMs =
      typeof options?.idleTtlMs === 'number' && Number.isFinite(options.idleTtlMs) && options.idleTtlMs >= 0
        ? options.idleTtlMs
        : DEFAULT_DECODED_CACHE_IDLE_TTL_MS;
    this.now = options?.now ?? (() => performance.now());
    this.logger = options?.logger;
  }

  get size(): number {
    return this.lru.size;
  }

  get estimatedBytes(): number {
    return this.totalEstimatedBytes;
  }

  get(
    gameKey: string,
    fileName: string,
    stat?: { size: number; mtimeMs?: number }
  ): DecodedSaveCacheEntry | null {
    const gameMap = this.byGame.get(gameKey);
    if (!gameMap) {
      return null;
    }
    const entry = gameMap.get(fileName);
    if (!entry) {
      return null;
    }

    const currentTime = this.now();
    if (this.isExpired(entry, currentTime)) {
      this.removeEntry(gameKey, fileName, entry);
      safeLog(this.logger, 'debug', '[DecodedSaveSessionCache] Evicted expired entry on read', {
        gameKey,
        fileName,
      });
      return null;
    }

    if (stat !== undefined) {
      const mtimeValid = typeof stat.mtimeMs === 'number' && Number.isFinite(stat.mtimeMs);
      if (entry.fileSize !== stat.size || !mtimeValid || entry.mtimeMs !== stat.mtimeMs) {
        this.removeEntry(gameKey, fileName, entry);
        safeLog(this.logger, 'debug', '[DecodedSaveSessionCache] Evicted stale entry on stat mismatch', {
          gameKey,
          fileName,
        });
        return null;
      }
    }

    // Touch idle timestamp and promote to MRU
    entry.cachedAt = currentTime;
    this.lru.delete(entry);
    this.lru.set(entry, { gameKey, fileName });
    return entry;
  }

  set(gameKey: string, fileName: string, input: DecodedSaveCacheEntryInput): void {
    const currentTime = this.now();
    this.pruneExpired(currentTime);

    const existing = this.byGame.get(gameKey)?.get(fileName);
    if (existing) {
      this.removeEntry(gameKey, fileName, existing);
    }

    if (this.maxEntries <= 0) {
      return;
    }
    if (typeof input.mtimeMs !== 'number' || !Number.isFinite(input.mtimeMs)) {
      return;
    }

    const estimatedBytes = estimateDecodedSaveBytes(input.fileSize);
    if (estimatedBytes > this.maxEstimatedBytes) {
      safeLog(this.logger, 'debug', '[DecodedSaveSessionCache] Skipping entry exceeding byte budget', {
        gameKey,
        fileName,
        estimatedBytes,
        maxEstimatedBytes: this.maxEstimatedBytes,
      });
      return;
    }

    while (
      this.lru.size > 0 &&
      (this.lru.size >= this.maxEntries || this.totalEstimatedBytes + estimatedBytes > this.maxEstimatedBytes)
    ) {
      const oldest = this.lru.keys().next().value;
      if (!oldest) break;
      const meta = this.lru.get(oldest)!;
      this.removeEntry(meta.gameKey, meta.fileName, oldest);
      safeLog(this.logger, 'debug', '[DecodedSaveSessionCache] Evicted LRU entry for budget', {
        gameKey: meta.gameKey,
        fileName: meta.fileName,
      });
    }

    const entry: DecodedSaveCacheEntry = {
      strategy: input.strategy,
      decodedData: input.decodedData,
      metadata: input.metadata,
      fileSize: input.fileSize,
      mtimeMs: input.mtimeMs,
      cachedAt: currentTime,
      estimatedBytes,
      allowLargeSaves: input.allowLargeSaves,
      slotDescriptors: input.slotDescriptors,
      tabs: input.tabs,
    };

    let gameMap = this.byGame.get(gameKey);
    if (!gameMap) {
      gameMap = new Map<string, DecodedSaveCacheEntry>();
      this.byGame.set(gameKey, gameMap);
    }
    gameMap.set(fileName, entry);
    this.lru.set(entry, { gameKey, fileName });
    this.totalEstimatedBytes += estimatedBytes;
  }

  evictFile(gameKey: string, fileName: string): void {
    const entry = this.byGame.get(gameKey)?.get(fileName);
    if (entry) {
      this.removeEntry(gameKey, fileName, entry);
    }
  }

  evictGame(gameKey: string): void {
    const gameMap = this.byGame.get(gameKey);
    if (!gameMap) {
      return;
    }
    for (const entry of gameMap.values()) {
      this.lru.delete(entry);
      this.totalEstimatedBytes = Math.max(0, this.totalEstimatedBytes - entry.estimatedBytes);
    }
    this.byGame.delete(gameKey);
  }

  evictOtherFilesForGame(gameKey: string, keepFileName: string): void {
    const gameMap = this.byGame.get(gameKey);
    if (!gameMap) {
      return;
    }
    for (const [fileName, entry] of [...gameMap.entries()]) {
      if (fileName !== keepFileName) {
        this.removeEntry(gameKey, fileName, entry);
      }
    }
  }

  clear(): void {
    this.byGame.clear();
    this.lru.clear();
    this.totalEstimatedBytes = 0;
  }

  private isExpired(entry: DecodedSaveCacheEntry, currentTime: number): boolean {
    if (!Number.isFinite(currentTime) || !Number.isFinite(entry.cachedAt)) {
      return true;
    }
    return currentTime - entry.cachedAt >= this.idleTtlMs;
  }

  private pruneExpired(currentTime: number): void {
    for (const [entry, meta] of [...this.lru.entries()]) {
      if (this.isExpired(entry, currentTime)) {
        this.removeEntry(meta.gameKey, meta.fileName, entry);
      }
    }
  }

  private removeEntry(gameKey: string, fileName: string, entry: DecodedSaveCacheEntry): void {
    this.lru.delete(entry);
    this.totalEstimatedBytes = Math.max(0, this.totalEstimatedBytes - entry.estimatedBytes);
    const gameMap = this.byGame.get(gameKey);
    if (gameMap) {
      gameMap.delete(fileName);
      if (gameMap.size === 0) {
        this.byGame.delete(gameKey);
      }
    }
  }
}
