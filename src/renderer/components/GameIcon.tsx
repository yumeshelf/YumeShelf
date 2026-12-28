import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { sanitizeUserPaths } from '../../shared/path-sanitizer';
import type { GameEntry } from '../types/game';
import type { ElectronAPI, IpcIconPayload } from '../../shared/types/ipc';

interface CachedIconEntry {
  readonly dataUrl: string;
  readonly fit: 'contain' | 'cover';
  readonly source: string;
}

export const MAX_ICON_CACHE_ENTRIES = 250;

const iconUrlCache = new Map<string, CachedIconEntry>();
let iconCacheGeneration = 0;

function setCachedIconEntry(key: string, entry: CachedIconEntry): void {
  iconUrlCache.delete(key);
  iconUrlCache.set(key, entry);
  while (iconUrlCache.size > MAX_ICON_CACHE_ENTRIES) {
    const oldestKey = iconUrlCache.keys().next().value;
    if (oldestKey === undefined) break;
    iconUrlCache.delete(oldestKey);
  }
}

export function clearIconUrlCache(): void {
  iconCacheGeneration += 1;
  iconUrlCache.clear();
}

export interface GameIconProps {
  readonly game: Pick<GameEntry, 'name' | 'exePath' | 'iconUrl' | 'iconSource'> & {
    readonly iconData?: string;
    readonly iconFit?: 'contain' | 'cover' | string;
  };
  readonly className?: string;
  readonly electronAPI?: ElectronAPI;
}

function normalizeFit(fit: unknown): 'contain' | 'cover' {
  return fit === 'cover' ? 'cover' : 'contain';
}

function extractIconPayload(
  result: IpcIconPayload | null,
  fallbackFit: 'contain' | 'cover',
  fallbackSource: string
): CachedIconEntry | null {
  if (!result || !result.dataUrl) {
    return null;
  }
  return {
    dataUrl: result.dataUrl,
    fit: result.fit !== undefined ? normalizeFit(result.fit) : fallbackFit,
    source: result.source ? result.source : fallbackSource,
  };
}

export const GameIcon = React.memo(function GameIcon({
  game,
  className = 'game-icon',
  electronAPI,
}: GameIconProps): React.ReactElement {
  const defaultFit = normalizeFit(game.iconFit);
  const defaultSource = game.iconSource || 'game-icon';
  const directUrl = game.iconUrl || game.iconData;
  const cached = game.exePath ? iconUrlCache.get(game.exePath) : undefined;

  const [resolvedUrl, setResolvedUrl] = useState<string | null>(
    directUrl || cached?.dataUrl || null
  );
  const [resolvedFit, setResolvedFit] = useState<'contain' | 'cover'>(
    directUrl ? defaultFit : cached?.fit ?? defaultFit
  );
  const [resolvedSource, setResolvedSource] = useState<string>(
    directUrl ? defaultSource : cached?.source ?? defaultSource
  );
  const [hasError, setHasError] = useState(false);
  const [isLoaded, setIsLoaded] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    setHasError(false);
    setIsLoaded(false);

    const direct = game.iconUrl || game.iconData;
    const fit = normalizeFit(game.iconFit);
    const source = game.iconSource || 'game-icon';

    if (direct) {
      setResolvedUrl(direct);
      setResolvedFit(fit);
      setResolvedSource(source);
      if (game.exePath) {
        setCachedIconEntry(game.exePath, { dataUrl: direct, fit, source });
      }
      return;
    }

    if (!game.exePath) {
      setResolvedUrl(null);
      return;
    }

    const cachedEntry = iconUrlCache.get(game.exePath);
    if (cachedEntry) {
      setCachedIconEntry(game.exePath, cachedEntry);
      setResolvedUrl(cachedEntry.dataUrl);
      setResolvedFit(game.iconFit ? fit : cachedEntry.fit);
      setResolvedSource(game.iconSource ? source : cachedEntry.source);
      return;
    }

    const api = electronAPI ?? (typeof window !== 'undefined' ? window.electronAPI : undefined);
    if (!api) {
      setResolvedUrl(null);
      return;
    }
    if (typeof api.getIcon !== 'function') {
      const protocolUrl = `game-icon://app?path=${encodeURIComponent(game.exePath)}`;
      setResolvedUrl(protocolUrl);
      setResolvedFit(fit);
      setResolvedSource(source);
      return;
    }

    const exePath = game.exePath;
    const requestGeneration = iconCacheGeneration;
    let cancelled = false;
    void Promise.resolve(api.getIcon(exePath))
      .then((result: IpcIconPayload | null) => {
        if (cancelled || requestGeneration !== iconCacheGeneration) return;
        const payload = extractIconPayload(result, fit, source);
        if (payload) {
          setCachedIconEntry(exePath, payload);
          setResolvedUrl(payload.dataUrl);
          setResolvedFit(payload.fit);
          setResolvedSource(payload.source);
        }
      })
      .catch((err: unknown) => {
        if (cancelled || requestGeneration !== iconCacheGeneration) return;
        console.warn('[GameIcon] Failed to load game icon:', {
          exePath: sanitizeUserPaths(exePath),
          error: sanitizeUserPaths(err instanceof Error ? err.message : String(err)),
          stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
        });
        setHasError(true);
      });

    return () => {
      cancelled = true;
    };
  }, [game.iconUrl, game.iconData, game.iconFit, game.iconSource, game.exePath, electronAPI]);

  useLayoutEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      setIsLoaded(true);
    }
  }, [resolvedUrl]);

  if (resolvedUrl && !hasError) {
    return (
      <div className={className}>
        <img
          ref={imgRef}
          src={resolvedUrl}
          alt=""
          loading="lazy"
          draggable={false}
          data-icon-fit={resolvedFit}
          data-icon-source={resolvedSource}
          className={`fade-in-icon ${isLoaded ? 'loaded' : ''}`.trim()}
          style={{
            width: '100%',
            height: '100%',
            objectFit: resolvedFit,
            pointerEvents: 'none',
          }}
          onLoad={() => setIsLoaded(true)}
          onError={() => setHasError(true)}
        />
      </div>
    );
  }

  return (
    <div className={`${className} game-icon-fallback`} aria-hidden="true">
      🎮
    </div>
  );
});
