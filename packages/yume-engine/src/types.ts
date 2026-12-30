/// <reference types="node" />
/**
 * Core types and interfaces for YumeEngine (@yumeshelf/engine)
 */

export type PlatformType = 'windows' | 'linux' | 'macos';

export type SaveEngineFamily =
  | 'unity'
  | 'unreal'
  | 'wolf-rpg'
  | 'renpy'
  | 'rpg-maker'
  | 'bakin'
  | 'flash'
  | 'other';

export interface MachOInspectionResult {
  magic: number;
  arch: 'x64' | 'arm64' | 'x86' | 'fat' | 'unknown';
  is64Bit: boolean;
  isLittleEndian: boolean;
  isFat: boolean;
  fatArchitectures?: Array<{ cputype: number; cpusubtype: number; offset: number; size: number }>;
}

export interface AppBundleInspectionResult {
  bundlePath: string;
  executablePath: string | null;
  executableName: string | null;
  bundleIdentifier: string | null;
  bundleName: string | null;
  displayName: string | null;
  profile?: GameEngineProfile;
}

export interface IFileHandle {
  read(offset: number, length: number): Promise<Buffer>;
  close(): Promise<void>;
}

export interface IFileSystem {
  open(path: string): Promise<IFileHandle>;
  readFile(path: string, encoding?: BufferEncoding): Promise<string | Buffer>;
  stat(path: string): Promise<{ size: number; isDirectory(): boolean; isFile(): boolean; mtimeMs?: number }>;
  readdir(path: string): Promise<string[]>;
  exists(path: string): Promise<boolean>;
  realpath?(path: string): Promise<string>;
}

export interface IWritableFileHandle {
  writeFile(data: string | Uint8Array, encoding?: BufferEncoding): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

export interface IWritableFileSystem extends IFileSystem {
  mkdir(dirPath: string, options?: { recursive?: boolean }): Promise<void>;
  copyFile(src: string, dest: string): Promise<void>;
  unlink(filePath: string): Promise<void>;
  openWrite(filePath: string, flags?: string): Promise<IWritableFileHandle>;
  rename(src: string, dest: string): Promise<void>;
  chmod?(filePath: string, mode: number): Promise<void>;
  readdirWithTypes?(
    dirPath: string
  ): Promise<Array<{ name: string; isFile(): boolean; isDirectory(): boolean; isSymbolicLink?(): boolean }>>;
}

export interface DirectorySizeResult {
  sizeBytes: number;
  fileCount: number;
  mtimeMs: number;
}

export interface IEnvironmentPaths {
  getHomeDir(): string;
  getAppData(): string;
  getLocalAppData(): string;
  getDocuments(): string;
  getSavedGames(): string;
  /**
   * Returns canonical Wine/Proton prefix root directories (`<prefix>`, never `<prefix>/drive_c`).
   */
  getWinePrefixes?(exeDir?: string): Promise<string[]> | string[];
  getAppSupportDir(): string;
  getCachesDir(): string;
  getPreferencesDir(): string;

  getAppDataPath(): string;
  getLocalAppDataPath(): string;
  getUserProfilePath(): string;
  getDocumentsPath(): string;
  getSavedGamesPath(): string;
  /**
   * Returns canonical Wine/Proton prefix root directories (`<prefix>`, never `<prefix>/drive_c`).
   */
  getWinePrefixRoots?(exeDir?: string): Promise<string[]> | string[];
  /**
   * Resolves `<prefix>/drive_c/users/<user>/AppData/{Roaming,Local,LocalLow}` from canonical `<prefix>` roots
   * (never `<prefix>/drive_c`), skipping system users (`public`, `default`, `all users`, `default user`).
   */
  getWineAppDataPaths?(prefix: string, type?: 'Roaming' | 'Local' | 'LocalLow'): Promise<string[]> | string[];
  getXdgDataHome?(): string;
  getXdgConfigHome?(): string;
  getMacApplicationSupportHome?(): string;
  getMacPreferencesHome?(): string;
}

export interface FileSystemProvider extends IFileSystem, IEnvironmentPaths {}

export type F95EngineTag =
  | 'Unity'
  | 'RPGM'
  | "Ren'Py"
  | 'Wolf RPG'
  | 'Unreal Engine'
  | 'Godot'
  | 'Flash'
  | 'HTML'
  | 'Java'
  | 'QSP'
  | 'RAGS'
  | 'ADRIFT'
  | 'Tads'
  | 'Others';

export interface GameEngineProfile {
  tag: F95EngineTag;
  family:
    | 'unity'
    | 'rpg-maker'
    | 'wolf-rpg'
    | 'renpy'
    | 'godot'
    | 'unreal'
    | 'flash'
    | 'java'
    | 'qsp'
    | 'rags'
    | 'adrift'
    | 'tads'
    | 'html-webgl'
    | 'gamemaker'
    | 'kirikiri'
    | 'tyranobuilder'
    | 'bgi-ethornell'
    | 'catsystem'
    | 'siglus-reallive'
    | 'nitroplus'
    | 'majiro'
    | 'nscripter'
    | 'artemis'
    | 'lilim'
    | 'livemaker'
    | 'advplayer'
    | 'silky'
    | 'system-nnn'
    | 'circus'
    | 'emote'
    | 'native'
    | 'unknown';
  variant?: 'mono' | 'il2cpp' | 'mv' | 'mz' | 'vx-ace' | 'vx' | 'xp' | '2000-2003' | 'ue4-ue5' | 'studio' | 'xp3' | 'standard' | string;
  arch: 'x64' | 'arm64' | 'x86' | 'fat' | 'unknown';
  runtime:
    | 'native'
    | 'nwjs'
    | 'electron'
    | 'python'
    | 'mono'
    | 'flash'
    | 'jvm'
    | 'qsp-runtime'
    | 'dotnet-rags'
    | 'adrift-runner'
    | 'tads-vm'
    | 'webgl-browser';
  saveStrategy:
    | 'rpg-maker-mv-mz'
    | 'rpg-maker-rgss'
    | 'wolf-sav'
    | 'renpy-pickle'
    | 'godot'
    | 'unreal-sav'
    | 'gamemaker-appdata'
    | 'qsp-savedgame'
    | 'rags-save'
    | 'adrift-save'
    | 'tads-save'
    | 'unity-appsupport-playerprefs'
    | 'rpgmaker-bundle-data'
    | 'renpy-appsupport-saves'
    | 'godot-appsupport-user'
    | 'custom'
    | 'unknown';
  detectedBy: string;
}

export interface ResolvedSaveLocation {
  path: string | null;
  confidence: 'high' | 'medium' | 'low' | 'none';
  source: 'override' | 'deterministic' | 'heuristic' | 'appdata' | 'user-profile' | 'wine' | 'none';
  matchedStrategy?: string;
  files?: string[];
  overrideMissing?: boolean;
}

export type ProgressUnit = 'bytes' | 'items' | 'percent';

export interface CodecProgressUpdate {
  current: number;
  total: number;
  percent: number;
  unit: ProgressUnit | string;
  pos?: number;
  totalBytes?: number;
  iterations?: number;
}

export interface SaveMetadataItemDto {
  name?: string;
  description?: string;
  iconIndex?: number;
}

export interface SaveMetadataDto {
  variables?: Array<string | null> | Record<string | number, string | null>;
  switches?: Array<string | null> | Record<string | number, string | null>;
  items?: Record<string | number, SaveMetadataItemDto | string | null>;
  weapons?: Record<string | number, SaveMetadataItemDto | string | null>;
  armors?: Record<string | number, SaveMetadataItemDto | string | null>;
  gameTitle?: string;
  [key: string]: unknown;
}

export interface EngineLogger {
  debug?(message: string, context?: Record<string, unknown>): void;
  info?(message: string, context?: Record<string, unknown>): void;
  warn?(message: string, context?: Record<string, unknown>): void;
  error?(message: string, context?: Record<string, unknown>): void;
}

export type AddSaveFieldFn = (
  tabId: string,
  key: string,
  rawVal: unknown,
  defaultScalar: number | string | boolean,
  defaultType: 'number' | 'string' | 'boolean',
  customLabel?: string,
  readOnly?: boolean,
  fallbackLabel?: string,
  contextLabel?: string
) => void;

/**
 * Registers a human-readable display label for a tab ID.
 * Schema-extraction `VALID_TAB_ID_REGEX = /^[a-zA-Z0-9_-]+$/` in
 * `packages/yume-engine/src/save-codecs/schema/generic-json.ts` and `unity-es3.ts`
 * remains intentionally stricter separately from `parseSaveUpdateKey`.
 */
export type SetSaveTabLabelFn = (tabId: string, label: string) => void;

export interface JsonDialectVisitOptions {
  readonly maxNodeVisits?: number;
  readonly allowLargeSaves?: boolean;
}

export interface JsonDialectExtractContext extends JsonDialectVisitOptions {
  readonly addField: AddSaveFieldFn;
  /**
   * Schema-extraction `VALID_TAB_ID_REGEX = /^[a-zA-Z0-9_-]+$/` remains
   * intentionally stricter separately from `parseSaveUpdateKey`.
   */
  readonly setTabLabel: SetSaveTabLabelFn;
  /** When returning true, dialects MUST throw SaveCodecError('Save schema extraction cancelled by user', 'PARSE_FAILED') rather than returning partial fields. */
  readonly shouldCancel?: () => boolean;
  readonly logger?: EngineLogger;
}

export interface JsonSchemaDeltaEntry {
  readonly tabId: string;
  readonly key: string;
  readonly rawVal: unknown;
}

export interface JsonSchemaDialect {
  readonly id: string;
  match(root: Record<string, unknown>, options?: GenericJsonDeltaOptions): boolean;
  extract(root: Record<string, unknown>, ctx: JsonDialectExtractContext): void;
  applyDelta(
    root: Record<string, unknown>,
    tabId: string,
    key: string,
    rawVal: unknown,
    logger?: EngineLogger,
    options?: GenericJsonDeltaOptions
  ): void;
  applyDeltas?(
    root: Record<string, unknown>,
    entries: readonly JsonSchemaDeltaEntry[],
    logger?: EngineLogger,
    options?: GenericJsonDeltaOptions
  ): void;
}

export interface SlotDescriptor {
  readonly rootKey: string;
  readonly index: number;
}

export interface GenericJsonExtractOptions extends JsonDialectVisitOptions {
  readonly excludedRootKeys?: ReadonlySet<string>;
  /** Reserves dialect-owned non-fallback tab IDs (e.g. 'save-info', 'flow_*'); do not include built-in tabs 'variables' or 'switches' without also excluding their source root keys via excludedRootKeys. */
  readonly reservedTabIds?: ReadonlySet<string>;
  readonly initialVisits?: number;
  readonly slotDescriptors?: ReadonlyMap<string, SlotDescriptor>;
}

export interface GenericJsonDeltaOptions extends JsonDialectVisitOptions {
  readonly excludedRootKeys?: ReadonlySet<string>;
  /** Reserves dialect-owned non-fallback tab IDs (e.g. 'save-info', 'flow_*'); do not include built-in tabs 'variables' or 'switches' without also excluding their source root keys via excludedRootKeys. */
  readonly reservedTabIds?: ReadonlySet<string>;
  readonly slotDescriptors?: ReadonlyMap<string, SlotDescriptor>;
}

export interface SaveSchemaOptions {
  stalenessTimeoutMs?: number;
  stalenessTracker?: import('./utils/staleness-tracker.js').StalenessTracker;
  earlyExit?: boolean;
  earlyExitRoots?: boolean;
  onProgress?: (progress: CodecProgressUpdate) => void;
  shouldCancel?: () => boolean;
  gameKey?: string;
  fileName?: string;
  metadata?: SaveMetadataDto;
  logger?: EngineLogger;
  maxBufferSizeBytes?: number;
  allowLargeSaves?: boolean;
  readonly maxNodeVisits?: number;
  readonly dialects?: readonly JsonSchemaDialect[];
}

export interface SaveCodecOptions {
  stalenessTimeoutMs?: number;
  stalenessTracker?: import('./utils/staleness-tracker.js').StalenessTracker;
  earlyExit?: boolean;
  earlyExitRoots?: boolean;
  onProgress?: (progress: CodecProgressUpdate) => void;
  shouldCancel?: () => boolean;
  gameKey?: string;
  fileName?: string;
  metadata?: SaveMetadataDto;
  logger?: EngineLogger; // BYO-Logger seam defaulting to zero-allocation no-op
  maxBufferSizeBytes?: number;
  allowLargeSaves?: boolean;
  readonly maxNodeVisits?: number;
  readonly dialects?: readonly JsonSchemaDialect[];
  readonly slotDescriptors?: ReadonlyMap<string, SlotDescriptor>;
  savePath?: string;
  originalBuffer?: Buffer;
  wrapInZip?: boolean;
  rawPlaintextFields?: string[] | Set<string>;
  outerKey?: string | Buffer;
  outerIv?: string | Buffer;
  innerKey?: string | Buffer;
  innerIv?: string | Buffer;
  key?: string;
  password?: string;
  engine?: string;
  /** @deprecated Legacy `.NET` driver option; pure-TS MS-NRBF codec ignores this field. */
  converterPath?: string;
  /** @deprecated Legacy `.NET` driver option; pure-TS MS-NRBF codec ignores this field. */
  assemblyPath?: string;
  /** @deprecated Legacy `.NET` driver option; pure-TS MS-NRBF codec ignores this field. */
  baseArgs?: string[];
  /** @deprecated Legacy `.NET` driver option; pure-TS MS-NRBF codec ignores this field. */
  runnerOptions?: import('./process/types.js').ProcessRunOptions;
  /** @deprecated Legacy `.NET` driver option; pure-TS MS-NRBF codec ignores this field. */
  originalBinPath?: string;
  /** @deprecated Legacy `.NET` driver option; pure-TS MS-NRBF codec ignores this field. */
  originalSavePath?: string;
  exePath?: string;
  exeDir?: string;
  saveDir?: string;
  dataDir?: string;
  langDataDir?: string;
  fileSystem?: IFileSystem;
  signal?: AbortSignal;
  unityAesKey?: import('./save-codecs/unity-aes-json.js').UnityAesKeyDescriptor;
  utageCryptKey?: string;
  unityStringLiterals?: string[];
  maxUnityAesDiscoveryMs?: number;
  onUnityAesKeyMatched?: (
    descriptor: import('./save-codecs/unity-aes-json.js').UnityAesKeyDescriptor
  ) => void;
  paths?: {
    exeDir?: string;
    saveDir?: string;
    dataDir?: string;
    langDataDir?: string;
  };
}

export interface SaveWorkspaceGamePaths {
  readonly exeDir: string;
  readonly saveDir: string;
  readonly dataDir: string;
  readonly langDataDir: string | null;
  readonly engine?: string;
  readonly exePath?: string;
}

export type SaveWorkspaceLoadOptions = SaveCodecOptions & {
  readonly manualPassword?: string;
  readonly maxDecompressedBytes?: number;
  readonly resolveEs3Candidates?: (signal?: AbortSignal) => Promise<string[]>;
  readonly onEs3CandidateMatched?: (password: string) => void;
  readonly shouldCancel?: () => boolean;
};

export interface SaveFormatOverride {
  readonly match?: (
    fileName: string,
    rawData?: Buffer,
    jsonData?: unknown,
    options?: SaveCodecOptions
  ) => boolean;
  decode(
    rawData: Buffer,
    paths: SaveWorkspaceGamePaths,
    fileName: string
  ): Promise<unknown>;
  encode(
    jsonData: unknown,
    paths: SaveWorkspaceGamePaths,
    fileName: string
  ): Promise<Buffer>;
  metadata?(
    jsonData: unknown,
    paths: SaveWorkspaceGamePaths,
    fileName: string,
    options?: SaveWorkspaceLoadOptions
  ): Promise<SaveMetadataDto>;
}

export type CanonicalSaveStrategy =
  | 'renpy-pickle'
  | 'tinc-double-aes-json'
  | 'wolf-sav'
  | 'unity-binary-formatter'
  | 'rpg-maker-mv'
  | 'rpg-maker-mz'
  | 'rpg-maker-rgss'
  | 'bakin-sgs'
  | 'pure-json'
  | 'keyed-json'
  | 'flash-sol'
  | 'unity-es3'
  | 'unity-aes-json'
  | 'unity-utage'
  | 'unreal-gvas';

export type ShorthandSaveStrategy =
  | 'renpy'
  | 'tinc'
  | 'chrono-ecstasy'
  | 'wolf'
  | 'unity-mono'
  | 'unity-mono-bin'
  | 'binary-formatter'
  | 'modern-save-converter'
  | 'bakin'
  | 'sgs'
  | 'rpgmaker'
  | 'rpgsave'
  | 'rmmzsave'
  | 'rpg-maker-mv-mz'
  | 'lz-string'
  | 'rgss'
  | 'rpg-maker-xp'
  | 'rpg-maker-vx'
  | 'rpg-maker-vx-ace'
  | 'rxdata'
  | 'rvdata'
  | 'rvdata2'
  | 'marshal'
  | 'json'
  | 'pure-json'
  | 'keyed-json'
  | 'simple-keyed'
  | 'simple-keyed-json'
  | 'sol'
  | 'flash'
  | 'es3'
  | 'unity-aes'
  | 'utage'
  | 'gvas'
  | 'unreal-sav'
  | 'generic';

export type SupportedSaveStrategy = CanonicalSaveStrategy | ShorthandSaveStrategy;

export type SaveFieldScalar = number | string | boolean | null;
export type SaveUpdatesPayload = Record<string, SaveFieldScalar>;

export interface SaveFieldDto {
  id: string; // Qualified key: `${tabId}:${key}` (e.g. "variables:1", "switches:1")
  tabId: string;
  key: string;
  label: string;
  /** Optional translatable object/row name prefix extracted from a sibling `name` field (excludes the key suffix). */
  contextLabel?: string;
  value: number | string | boolean;
  type: 'number' | 'string' | 'boolean';
  readOnly?: boolean;
}

export interface SaveTabDto {
  id: string;
  label: string;
  readonly count?: number;
  readonly loaded?: boolean;
  readonly kind?: 'root' | 'array-slot';
  readonly slotRoot?: string;
  readonly slotIndex?: number;
}

export interface NormalizedSaveDto {
  gameKey: string;
  fileName: string;
  strategy: SupportedSaveStrategy;
  tabs: SaveTabDto[];
  fields: SaveFieldDto[];
  readonly lazyTabs?: boolean;
}

export const DEFAULT_MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024; // 64 MB

export interface SaveCodecContext {
  fileName?: string;
  gameTitle?: string;
  gameKey?: string;
  password?: string;
  engine?: string;
  options?: SaveCodecOptions;
  /** @deprecated Legacy `.NET` driver field; pure-TS MS-NRBF codec runs in-memory without `IProcessRunner`. */
  runner?: import('./process/types.js').IProcessRunner;
  /** @deprecated Legacy `.NET` driver field; pure-TS MS-NRBF codec ignores this field. */
  assemblyPath?: string;
  /** @deprecated Legacy `.NET` driver field; pure-TS MS-NRBF codec ignores this field. */
  converterPath?: string;
}

export {
  StalenessTracker,
  StalenessError,
  defaultStalenessErrorMessage,
  type StalenessTrackerOptions,
} from './utils/staleness-tracker.js';
export type { SaveCodecErrorCode, SaveVisitLimitMeta } from './saves/errors.js';
export {
  SaveCodecError,
  formatSaveVisitLimitError,
  parseSaveVisitLimitError,
} from './saves/errors.js';
export type {
  IProcessRunner,
  ProcessRunOptions,
  ProcessRunResult,
} from './process/types.js';
export {
  DEFAULT_PROCESS_TIMEOUT_MS,
  DEFAULT_GRACE_PERIOD_MS,
  DEFAULT_MAX_BUFFER_BYTES,
} from './process/types.js';

export const DEFAULT_MAX_ARTWORK_SIZE = 32 * 1024 * 1024; // 32 MB
export { DEFAULT_MAX_RSRC_SIZE } from './pe/types.js';
export type { ExtractedPeIcon, PeResourceSection, PeVersionMetadata, PeResourceDecoderOptions } from './pe/types.js';
export type { WithTimeoutOptions } from './utils/index.js';
export type { DesktopEntryOptions, FindAppBundleIconOptions, AppBundleIconResult } from './bundle/index.js';
export type { LocalGameImageResult, ExtractedGameIcon, ExtractIconOptions } from './icon/index.js';

