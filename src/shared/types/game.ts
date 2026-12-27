import type {
  AppUpdatesMode,
  GamePlatform,
  GameRunnerConfig,
  LanguagePackUpdatesMode,
  LibraryConfig,
} from '@yumeshelf/library';
import type { SaveEditorTranslationConfig } from '@yumeshelf/translator/types';
import type {
  AddonCleanOnExitGlobalMode,
  GameAddonCleanOnExitOverride,
  GameAddonConfig,
} from '@yumeshelf/addons';

export type {
  AddonCleanOnExitGlobalMode,
  AppUpdatesMode,
  GameAddonCleanOnExitOverride,
  GameAddonConfig,
  GamePlatform,
  GameRunnerConfig,
  LanguagePackUpdatesMode,
  LibraryConfig,
  SaveEditorTranslationConfig,
};

export interface GameEntry {
  gameKey: string;
  gameId?: string;
  name: string;
  title?: string;
  exePath?: string;
  folderPath?: string;
  folderName?: string;
  relativePath?: string;
  instanceId?: string;
  primaryInstance?: GameEntry;
  favorite?: boolean;
  playtime?: number;
  basePlaytime?: number;
  lastPlayed?: number;
  dateAdded?: number;
  categoryIds?: string[];
  iconUrl?: string;
  iconFit?: 'contain' | 'cover';
  iconSource?: string;
  isRunning?: boolean;
  engine?: string | null;
  sizeBytes?: number;
  sizeMtime?: number;
  manual?: boolean;
  platform?: GamePlatform;
  runnerConfig?: GameRunnerConfig;
  addons?: GameAddonConfig[];
  saveFolderOverride?: string | null;
  duplicateCount?: number;
  duplicateSignature?: string;
  instances?: GameEntry[];
  locationLabel?: string;
  parentLocationLabel?: string;
  relativePathDisplay?: string;
  fullLocationLabel?: string;
  relativePathFullDisplay?: string;
}

export interface LibraryPathConfig {
  libraryPaths?: string[];
  libraryPath?: string;
}

export type LibraryPathsInput = string | string[] | LibraryPathConfig;
