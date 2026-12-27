import { StandardEnvironmentPaths, type IEnvironmentPaths } from '@yumeshelf/engine';
import type { LibraryLogger } from '../logger.js';
import type { ILibraryFileSystem } from '../vfs.js';
import { detectInstalledRunners } from './detector.js';
import { resolveGameLaunch } from './resolver.js';
import {
  DEFAULT_GLOBAL_RUNNER_SETTINGS,
  normalizeGlobalRunnerSettings,
  type DetectedRunner,
  type GameRunnerConfig,
  type GameRunnerServiceOptions,
  type GlobalRunnerSettings,
  type ResolvedLaunchParameters,
  type RunnerSettingsPersistencePort,
} from './types.js';

function cloneRunners(runners: readonly DetectedRunner[]): DetectedRunner[] {
  return runners.map((runner) => ({ ...runner }));
}

function cloneSettings(settings: GlobalRunnerSettings): GlobalRunnerSettings {
  return {
    ...settings,
    customRunners: cloneRunners(settings.customRunners),
  };
}

function customRunnersEqual(
  a: readonly DetectedRunner[],
  b: readonly DetectedRunner[]
): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      left.id !== right.id ||
      left.name !== right.name ||
      left.mode !== right.mode ||
      left.path !== right.path ||
      left.version !== right.version ||
      left.isDefault !== right.isDefault
    ) {
      return false;
    }
  }
  return true;
}

export class GameRunnerService {
  private settings: GlobalRunnerSettings;
  private cachedRunners: DetectedRunner[] | null = null;
  private hydrated = false;
  private hydrationPromise: Promise<void> | null = null;
  private settingsVersion = 0;

  private readonly fs?: ILibraryFileSystem;
  private readonly envPaths: IEnvironmentPaths;
  private readonly targetPlatform: NodeJS.Platform;
  private readonly env: Readonly<Record<string, string | undefined>>;
  private readonly logger?: LibraryLogger;
  private readonly persistence?: RunnerSettingsPersistencePort;

  constructor(options: GameRunnerServiceOptions = {}) {
    this.fs = options.fs;
    this.targetPlatform = options.targetPlatform ?? process.platform;
    this.env = options.env ?? process.env;
    this.envPaths =
      options.envPaths ??
      new StandardEnvironmentPaths({
        platform: this.targetPlatform,
        env: options.env ? { ...options.env } : process.env,
      });
    this.logger = options.logger;
    this.persistence = options.persistence;
    this.settings = options.initialSettings
      ? normalizeGlobalRunnerSettings(
          { ...DEFAULT_GLOBAL_RUNNER_SETTINGS, ...options.initialSettings },
          this.logger
        )
      : cloneSettings(DEFAULT_GLOBAL_RUNNER_SETTINGS);
  }

  private async ensureHydrated(): Promise<void> {
    if (this.hydrated) {
      return;
    }
    if (typeof this.persistence?.loadSettings !== 'function') {
      this.hydrated = true;
      return;
    }
    if (this.hydrationPromise) {
      return this.hydrationPromise;
    }

    const versionAtStart = this.settingsVersion;
    const task = (async () => {
      try {
        const loaded = await this.persistence!.loadSettings!();
        if (versionAtStart === this.settingsVersion) {
          if (loaded !== undefined) {
            const normalized = normalizeGlobalRunnerSettings(
              { ...DEFAULT_GLOBAL_RUNNER_SETTINGS, ...loaded },
              this.logger
            );
            const runnersChanged = !customRunnersEqual(
              this.settings.customRunners,
              normalized.customRunners
            );
            this.settings = normalized;
            if (runnersChanged) {
              this.cachedRunners = null;
            }
          }
          this.hydrated = true;
        }
      } finally {
        this.hydrationPromise = null;
      }
    })();

    this.hydrationPromise = task;
    return task;
  }

  async getDetectedRunners(
    forceRefresh = false,
    signal?: AbortSignal
  ): Promise<DetectedRunner[]> {
    await this.ensureHydrated();
    if (this.cachedRunners === null || forceRefresh) {
      const versionAtScan = this.settingsVersion;
      const detected = await detectInstalledRunners({
        fs: this.fs,
        envPaths: this.envPaths,
        targetPlatform: this.targetPlatform,
        env: this.env,
        signal,
        logger: this.logger,
      });
      const merged = [...detected, ...cloneRunners(this.settings.customRunners)];
      if (versionAtScan === this.settingsVersion) {
        this.cachedRunners = merged;
      }
      return cloneRunners(merged);
    }
    return cloneRunners(this.cachedRunners);
  }

  getSettings(): GlobalRunnerSettings {
    return cloneSettings(this.settings);
  }

  /**
   * Merges `{ ...this.settings, ...next }` (against `DEFAULT_GLOBAL_RUNNER_SETTINGS` if
   * called prior to hydration or `syncSettings`), normalizes via `normalizeGlobalRunnerSettings`,
   * and persists the full normalized snapshot via `persistence.saveSettings` (when configured)
   * BEFORE mutating in-memory state or invalidating `cachedRunners`. Failed persistence writes
   * leave `this.settings`, `this.cachedRunners`, and `this.hydrated` intact. Uses monotonic
   * `settingsVersion` so stale async writes never clobber newer state: on a winning commit
   * (`versionAtStart === this.settingsVersion` after `persistence.saveSettings` resolves, or
   * synchronously when no `saveSettings` port is configured), increments `this.settingsVersion += 1`,
   * commits state, sets `this.hydrated = true` (so subsequent `ensureHydrated()` never overwrites
   * committed writes with stale `persistence.loadSettings()` data), and invalidates `cachedRunners`
   * if `customRunners` changed structurally; a superseded write leaves `this.settings`,
   * `this.cachedRunners`, and `this.hydrated` untouched and returns `this.getSettings()`.
   */
  async updateSettings(next: Partial<GlobalRunnerSettings>): Promise<GlobalRunnerSettings> {
    const versionAtStart = this.settingsVersion;
    const candidate = normalizeGlobalRunnerSettings(
      { ...this.settings, ...next },
      this.logger
    );

    if (typeof this.persistence?.saveSettings === 'function') {
      const saved = await this.persistence.saveSettings(cloneSettings(candidate));
      const committed =
        saved !== undefined
          ? normalizeGlobalRunnerSettings(saved, this.logger)
          : candidate;
      if (versionAtStart !== this.settingsVersion) {
        return this.getSettings();
      }
      this.settingsVersion += 1;
      const runnersChanged = !customRunnersEqual(
        this.settings.customRunners,
        committed.customRunners
      );
      this.settings = committed;
      this.hydrated = true;
      if (runnersChanged) {
        this.cachedRunners = null;
      }
      return this.getSettings();
    }

    this.settingsVersion += 1;
    const runnersChanged = !customRunnersEqual(
      this.settings.customRunners,
      candidate.customRunners
    );
    this.settings = candidate;
    this.hydrated = true;
    if (runnersChanged) {
      this.cachedRunners = null;
    }
    return this.getSettings();
  }

  /**
   * Synchronously updates in-memory settings WITHOUT calling `persistence.saveSettings`.
   * Marks hydration complete, increments `settingsVersion`, resets to cloned
   * `DEFAULT_GLOBAL_RUNNER_SETTINGS` when `next === undefined` (or merges `{ ...this.settings, ...next }`
   * and normalizes + clones `customRunners` when defined), and immediately sets
   * `this.cachedRunners = null` whenever `customRunners` changes structurally.
   */
  syncSettings(next: Partial<GlobalRunnerSettings> | undefined): GlobalRunnerSettings {
    this.settingsVersion += 1;
    const normalized =
      next === undefined
        ? cloneSettings(DEFAULT_GLOBAL_RUNNER_SETTINGS)
        : normalizeGlobalRunnerSettings({ ...this.settings, ...next }, this.logger);
    const runnersChanged = !customRunnersEqual(
      this.settings.customRunners,
      normalized.customRunners
    );
    this.settings = normalized;
    this.hydrated = true;
    if (runnersChanged) {
      this.cachedRunners = null;
    }
    return this.getSettings();
  }

  async resolveLaunch(
    game: { platform?: string; exePath: string; gameKey?: string },
    gameRunnerConfig?: GameRunnerConfig,
    signal?: AbortSignal
  ): Promise<ResolvedLaunchParameters> {
    await this.ensureHydrated();
    const detected = await this.getDetectedRunners(false, signal);
    return resolveGameLaunch(game, gameRunnerConfig, this.settings, detected, {
      fs: this.fs,
      envPaths: this.envPaths,
      targetPlatform: this.targetPlatform,
      env: this.env,
      signal,
      logger: this.logger,
    });
  }
}
