import type { AddonCleanOnExitGlobalMode, GameAddonConfig } from '@yumeshelf/addons';
import type { SaveEditorTranslationConfig } from '@yumeshelf/translator/types';
import type { CategoryState } from '../categories/tree-utils.js';
import type { PlatformInput } from '../identity/index.js';
import type { LibraryLogger } from '../logger.js';
import type { GameRunnerConfig, GlobalRunnerSettings } from '../runner/types.js';
import type { ILibraryFileSystem } from '../vfs.js';

export type ArchivedGameReason =
  | 'missing-on-scan'
  | 'library-path-removed'
  | 'library-path-changed'
  | 'library-setup-replaced'
  | 'manual-exe-missing';

export type HiddenGameReason = 'manual' | 'auto';

export type GamePlatform = 'macos' | 'windows' | 'linux';

export type AppUpdatesMode = 'automatic' | 'notify' | 'off';

export type LanguagePackUpdatesMode = 'automatic' | 'notify' | 'off';

export interface StoredGameRecord {
  folderPath: string;
  exePath: string;
  engineExePath?: string;
  engineRulesVersion?: number;
  name?: string;
  customName?: boolean;
  folderName?: string;
  gameKey?: string;
  relativePath?: string;
  favorite?: boolean;
  playtime?: number;
  lastPlayed?: number;
  addons?: GameAddonConfig[];
  dateAdded?: number;
  engine?: string | null;
  saveFolderOverride?: string;
  /**
   * Non-secret game-asset Easy Save 3 decryption key discoverable from game binaries.
   * Intentionally stored directly in `library_db.json` and excluded from `EncryptedJsonVault`,
   * while remaining omitted from `normalizeGameRecord` / `GameEntry` and redacted from logs.
   */
  es3Password?: string;
  runnerConfig?: GameRunnerConfig;
  manual?: boolean;
  platform?: GamePlatform;
  sizeBytes?: number;
  sizeMtime?: number;
}

export interface HiddenGameRecord extends StoredGameRecord {
  hiddenAt: number;
  hiddenReason: HiddenGameReason;
  hiddenFromKey: string;
}

export interface ArchivedGameRecord extends StoredGameRecord {
  archivedAt: number;
  archiveReason: ArchivedGameReason;
  archivedFromKey: string;
}

export interface LibraryConfig {
  libraryPaths: string[];
  libraryPath: string;
  maxDepth: number;
  autoLaunch: boolean | 'minimized';
  minimizeToTray: boolean;
  telemetryEnabled?: boolean;
  exposeBetaOptions?: boolean;
  titleDisplayMode?: 'metadata' | 'legacy_folder';
  displayProductCodes?: boolean;
  autoAllowLargeSaves?: boolean;
  preferredLocale?: string;
  folderAliases?: Record<string, string>;
  saveEditorTranslation?: SaveEditorTranslationConfig;
  addonCleanOnExitMode?: AddonCleanOnExitGlobalMode;
  addonMarketplaceAutoFilterByEngine?: boolean;
  addonShowIncompatibleByDefault?: boolean;
  appUpdatesMode?: AppUpdatesMode;
  languagePackUpdatesMode?: LanguagePackUpdatesMode;
  runnerSettings?: GlobalRunnerSettings;
}

export interface TitleResolutionConfig {
  titleDisplayMode?: string;
  displayProductCodes?: boolean;
  preferredLocale?: string;
}

export interface LibraryDatabase {
  schemaVersion: number;
  config: LibraryConfig;
  games: Record<string, StoredGameRecord>;
  archivedGames: Record<string, ArchivedGameRecord>;
  hiddenGames?: Record<string, HiddenGameRecord>;
  unhiddenGameKeys?: string[];
  committedSessionIds: string[];
  pendingMigratedAddons?: string[];
  titleResolutionConfig?: TitleResolutionConfig;
}

export interface NormalizedGameRecord extends Omit<StoredGameRecord, 'es3Password'> {
  gameKey: string;
  relativePath: string;
  folderName: string;
  engine?: string | null;
  sizeBytes?: number;
  sizeMtime?: number;
}

export interface LogicalGameInstance extends NormalizedGameRecord {
  categoryIds: string[];
  gameId: string;
  instanceId: string;
}

export interface LogicalGame extends NormalizedGameRecord {
  categoryIds: string[];
  dateAdded: number;
  duplicateCount: number;
  duplicateSignature: string | null;
  gameId: string;
  instances: LogicalGameInstance[];
  lastPlayed: number;
  playtime: number;
  primaryInstance: LogicalGameInstance;
}

export interface CategoryStatePort {
  loadCategoryState?(): Promise<CategoryState | null | undefined>;
  saveCategoryState?(state: CategoryState): Promise<void>;
  isDegraded?(): boolean;
}

export type StorageMigrationFunction = (
  db: Record<string, unknown>,
  context: MigrationContext,
  targetPlatform?: PlatformInput
) => Promise<Record<string, unknown>>;

export interface MigrationContext {
  readonly categoryState?: CategoryStatePort | null;
  readonly defaultGamesDir?: string;
  readonly fs?: ILibraryFileSystem | null;
  readonly logger?: LibraryLogger;
  readonly migrations?: Readonly<Record<number, StorageMigrationFunction>>;
}

export interface CanonicalizeOptions {
  readonly isBootstrapMigration?: boolean;
  readonly purgeOrphans?: boolean;
  readonly archiveOrphans?: boolean;
  readonly archiveReason?: ArchivedGameReason;
  readonly logger?: LibraryLogger;
}
