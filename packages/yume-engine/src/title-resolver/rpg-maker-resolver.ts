/// <reference types="node" />
import * as path from 'node:path';
import { isDescendantPath } from '../scanner/executable-scanner.js';
import type { EngineLogger, IFileSystem } from '../types.js';
import { isGenericOrEmptyTitle } from './blocklist.js';
import { resolveTitlePlatform } from './directory-explorer.js';
import type { TitleResolverFileSystem } from './types.js';

const SAFE_LOCALE_SEGMENT_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

function safeParseJsonRecord(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

export async function resolveRpgMakerTitle(
  candidateDirs: string[],
  preferredLocale: string | undefined,
  fs: TitleResolverFileSystem | IFileSystem,
  targetPlatform?: NodeJS.Platform,
  logger?: EngineLogger
): Promise<string | null> {
  const resolvedPlatform = resolveTitlePlatform(targetPlatform, candidateDirs[0]);
  const pathImpl = resolvedPlatform === 'win32' ? path.win32 : path.posix;
  const candidatePaths: string[] = [];

  const trimmedLocale = typeof preferredLocale === 'string' ? preferredLocale.trim() : '';
  const normLocale =
    trimmedLocale.length > 0 &&
    trimmedLocale.length <= 35 &&
    SAFE_LOCALE_SEGMENT_RE.test(trimmedLocale)
      ? trimmedLocale.toUpperCase()
      : null;

  if (trimmedLocale.length > 0 && !normLocale) {
    logger?.debug?.('invalid_preferred_locale', { reason: 'rejected-locale-segment' });
  }

  const pushIfContained = (list: string[], baseDir: string, ...segments: string[]): void => {
    const candidatePath = pathImpl.join(baseDir, ...segments);
    if (isDescendantPath(baseDir, candidatePath, resolvedPlatform)) {
      list.push(candidatePath);
    }
  };

  for (const dir of candidateDirs) {
    if (normLocale) {
      pushIfContained(candidatePaths, dir, 'data', normLocale, 'System.json');
      pushIfContained(candidatePaths, dir, 'www', 'data', normLocale, 'System.json');
      if (normLocale === 'VI') {
        pushIfContained(candidatePaths, dir, 'data', 'VN', 'System.json');
        pushIfContained(candidatePaths, dir, 'www', 'data', 'VN', 'System.json');
      } else if (normLocale === 'JA') {
        pushIfContained(candidatePaths, dir, 'data', 'JP', 'System.json');
        pushIfContained(candidatePaths, dir, 'www', 'data', 'JP', 'System.json');
      } else if (normLocale === 'ZH') {
        pushIfContained(candidatePaths, dir, 'data', 'CN', 'System.json');
        pushIfContained(candidatePaths, dir, 'www', 'data', 'CN', 'System.json');
      }
    }

    pushIfContained(candidatePaths, dir, 'data', 'EN', 'System.json');
    pushIfContained(candidatePaths, dir, 'data', 'en', 'system.json');
    pushIfContained(candidatePaths, dir, 'www', 'data', 'EN', 'System.json');
    pushIfContained(candidatePaths, dir, 'www', 'data', 'en', 'system.json');
    pushIfContained(candidatePaths, dir, 'data', 'System.json');
    pushIfContained(candidatePaths, dir, 'data', 'system.json');
    pushIfContained(candidatePaths, dir, 'Data', 'System.json');
    pushIfContained(candidatePaths, dir, 'Data', 'system.json');
    pushIfContained(candidatePaths, dir, 'www', 'data', 'System.json');
    pushIfContained(candidatePaths, dir, 'www', 'data', 'system.json');
    pushIfContained(candidatePaths, dir, 'www', 'Data', 'System.json');
    pushIfContained(candidatePaths, dir, 'www', 'Data', 'system.json');
  }

  for (const sysPath of candidatePaths) {
    try {
      const raw = await fs.readFile(sysPath, 'utf8');
      const text = typeof raw === 'string' ? raw : raw.toString('utf8');
      const data = safeParseJsonRecord(text);
      if (
        data &&
        Object.hasOwn(data, 'gameTitle') &&
        typeof data.gameTitle === 'string' &&
        !isGenericOrEmptyTitle(data.gameTitle)
      ) {
        return data.gameTitle.trim();
      }
    } catch {
      // Continue
    }
  }

  const pkgPaths: string[] = [];
  for (const dir of candidateDirs) {
    pushIfContained(pkgPaths, dir, 'package.json');
    pushIfContained(pkgPaths, dir, 'www', 'package.json');
  }

  for (const pkgPath of pkgPaths) {
    try {
      const raw = await fs.readFile(pkgPath, 'utf8');
      const text = typeof raw === 'string' ? raw : raw.toString('utf8');
      const data = safeParseJsonRecord(text);
      if (data) {
        let windowTitle: unknown;
        if (
          Object.hasOwn(data, 'window') &&
          typeof data.window === 'object' &&
          data.window !== null &&
          !Array.isArray(data.window) &&
          Object.hasOwn(data.window, 'title')
        ) {
          windowTitle = (data.window as Record<string, unknown>).title;
        }
        const rawTitle =
          (typeof windowTitle === 'string' && windowTitle) ||
          (Object.hasOwn(data, 'title') && typeof data.title === 'string' && data.title) ||
          (Object.hasOwn(data, 'name') && typeof data.name === 'string' && data.name) ||
          '';
        if (rawTitle && !isGenericOrEmptyTitle(rawTitle)) {
          return rawTitle.trim();
        }
      }
    } catch {
      // Continue
    }
  }

  return null;
}
