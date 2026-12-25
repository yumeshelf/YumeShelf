/// <reference types="node" />
import * as nodeFsPromises from 'node:fs/promises';
import * as path from 'node:path';
import { WRAPPER_DIRECTORY_NAMES } from '../scanner/executable-scanner.js';
import type { EngineLogger, IFileSystem } from '../types.js';
import { NOOP_LOGGER } from '../utils/noop-logger.js';
import { isGenericOrEmptyTitle } from './blocklist.js';
import { collectCandidateDirectories, resolveTitlePlatform } from './directory-explorer.js';
import { resolveRpgMakerTitle } from './rpg-maker-resolver.js';
import {
  DistributionSourceRule,
  LanguageTagRule,
  ProductCodeRule,
  TitleCleaningPipeline,
  VersionTagRule,
  WhitespaceNormalizationRule,
  type TitleCleaningRule,
} from './title-cleaning.js';
import type { TitleResolverDirEntry, TitleResolverFileSystem } from './types.js';
import { resolveUnityTitle } from './unity-resolver.js';

export interface TitleResolutionContext {
  folderPath: string;
  exePath: string;
  preferredLocale?: string;
  titleDisplayMode?: 'metadata' | 'legacy_folder';
  displayProductCodes?: boolean;
  targetPlatform?: NodeJS.Platform;
  logger?: EngineLogger;
  fs?: TitleResolverFileSystem | IFileSystem;
}

export function extractExeStem(
  exePath: string,
  targetPlatform?: NodeJS.Platform
): string | null {
  if (!exePath) return null;
  const resolvedPlatform = resolveTitlePlatform(targetPlatform, exePath);
  const pathImpl = resolvedPlatform === 'win32' ? path.win32 : path.posix;
  const base = pathImpl.basename(exePath, pathImpl.extname(exePath));
  if (isGenericOrEmptyTitle(base) || WRAPPER_DIRECTORY_NAMES.has(base.toLowerCase())) {
    return null;
  }
  const cleaned = TitleCleaningPipeline.cleanFolderName(base);
  return isGenericOrEmptyTitle(cleaned) ? null : cleaned;
}

export function extractMeaningfulFolderName(
  folderPath: string,
  exePath: string,
  targetPlatform?: NodeJS.Platform
): string {
  const resolvedPlatform = resolveTitlePlatform(targetPlatform, folderPath, exePath);
  const pathImpl = resolvedPlatform === 'win32' ? path.win32 : path.posix;
  let current = folderPath;
  while (current && WRAPPER_DIRECTORY_NAMES.has(pathImpl.basename(current).toLowerCase())) {
    const parent = pathImpl.dirname(current);
    if (!parent || parent === current) break;
    current = parent;
  }
  const cleaned = TitleCleaningPipeline.cleanFolderName(pathImpl.basename(current));
  if (cleaned && !isGenericOrEmptyTitle(cleaned)) return cleaned;

  const exeStem = extractExeStem(exePath, resolvedPlatform);
  if (exeStem) return exeStem;

  const topFolder = pathImpl.basename(folderPath);
  const topCleaned = TitleCleaningPipeline.cleanFolderName(topFolder);
  if (topCleaned && !isGenericOrEmptyTitle(topCleaned)) return topCleaned;

  return '';
}

function formatWithProductCode(id: string | null, title: string): string {
  if (id && title) return `[${id}] ${title}`;
  if (id) return `[${id}]`;
  return title;
}

export async function resolveGameTitle(context: TitleResolutionContext): Promise<string> {
  const {
    folderPath,
    exePath,
    preferredLocale,
    titleDisplayMode = 'metadata',
    displayProductCodes = false,
    targetPlatform,
    logger = NOOP_LOGGER,
    fs: injectedFs,
  } = context;

  const resolvedPlatform = resolveTitlePlatform(targetPlatform, folderPath, exePath);
  const pathImpl = resolvedPlatform === 'win32' ? path.win32 : path.posix;
  const fsImpl: TitleResolverFileSystem | IFileSystem = injectedFs ?? {
    readdir: (dirPath, options) =>
      options?.withFileTypes
        ? nodeFsPromises.readdir(dirPath, { withFileTypes: true })
        : nodeFsPromises.readdir(dirPath),
    readFile: (filePath, encoding) =>
      encoding ? nodeFsPromises.readFile(filePath, encoding) : nodeFsPromises.readFile(filePath),
    realpath: (targetPath) => nodeFsPromises.realpath(targetPath),
  };
  const rawId =
    TitleCleaningPipeline.extractProductCode(exePath) ||
    TitleCleaningPipeline.extractProductCode(folderPath);
  const id = displayProductCodes ? rawId : null;

  // 1. If user explicitly requested legacy folder mode, bypass metadata extraction
  if (titleDisplayMode === 'legacy_folder') {
    const folderName = extractMeaningfulFolderName(folderPath, exePath, resolvedPlatform);
    return (
      formatWithProductCode(id, folderName) ||
      (rawId ? `[${rawId}]` : pathImpl.basename(folderPath))
    );
  }

  // Collect dynamic candidate directory tree (climbing upwards from exePath to folderPath & exploring children)
  const candidateDirs = await collectCandidateDirectories(
    folderPath,
    exePath,
    fsImpl,
    resolvedPlatform,
    logger
  );

  // 2. Try Engine Manifest Tier: RPG Maker MV/MZ
  try {
    const rpgMakerTitle = await resolveRpgMakerTitle(
      candidateDirs,
      preferredLocale,
      fsImpl,
      resolvedPlatform,
      logger
    );
    if (rpgMakerTitle && !isGenericOrEmptyTitle(rpgMakerTitle)) {
      return formatWithProductCode(id, rpgMakerTitle);
    }
  } catch (error) {
    logger.debug?.('title_resolver_probe_failed', { resolver: 'rpg-maker', error });
  }

  // 3. Try Engine Manifest Tier: Unity (app.info)
  try {
    const unityTitle = await resolveUnityTitle(candidateDirs, fsImpl, resolvedPlatform, logger);
    if (unityTitle && !isGenericOrEmptyTitle(unityTitle)) {
      return formatWithProductCode(id, unityTitle);
    }
  } catch (error) {
    logger.debug?.('title_resolver_probe_failed', { resolver: 'unity', error });
  }

  // 4. Try Executable Stem Tier (for custom binaries / Unity compiled)
  const exeStem = extractExeStem(exePath, resolvedPlatform);
  if (exeStem && !isGenericOrEmptyTitle(exeStem)) {
    return formatWithProductCode(id, exeStem);
  }

  // 5. Fallback to Rule-Cleaned Meaningful Folder Name
  const meaningfulFolder = extractMeaningfulFolderName(folderPath, exePath, resolvedPlatform);
  return (
    formatWithProductCode(id, meaningfulFolder) ||
    (rawId ? `[${rawId}]` : pathImpl.basename(folderPath))
  );
}

export {
  DistributionSourceRule,
  LanguageTagRule,
  ProductCodeRule,
  TitleCleaningPipeline,
  VersionTagRule,
  WhitespaceNormalizationRule,
  collectCandidateDirectories,
  isGenericOrEmptyTitle,
  resolveRpgMakerTitle,
  resolveUnityTitle,
  type TitleCleaningRule,
  type TitleResolverDirEntry,
  type TitleResolverFileSystem,
};
