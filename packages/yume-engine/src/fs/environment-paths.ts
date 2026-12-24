/// <reference types="node" />
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs/promises';
import type { IEnvironmentPaths, IFileSystem } from '../types.js';

export type { IEnvironmentPaths };

export interface StandardEnvironmentPathsOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  fileSystem?: Pick<IFileSystem, 'exists' | 'readdir'>;
}

const SYSTEM_WINE_USERS_REGEX = /^(public|default|all users|default user)$/i;

export class StandardEnvironmentPaths implements IEnvironmentPaths {
  private readonly platform: NodeJS.Platform;
  private readonly pathApi: typeof path.posix;
  private readonly env: NodeJS.ProcessEnv;
  private readonly homeDirOverride?: string;
  private readonly fileSystem?: Pick<IFileSystem, 'exists' | 'readdir'>;

  constructor(options?: StandardEnvironmentPathsOptions) {
    this.platform = options?.platform ?? process.platform;
    this.pathApi = this.platform === 'win32' ? path.win32 : path.posix;
    this.env = options?.env ?? process.env;
    this.homeDirOverride = options?.homeDir;
    this.fileSystem = options?.fileSystem;
  }

  private async pathExists(target: string): Promise<boolean> {
    if (this.fileSystem) {
      try {
        return await this.fileSystem.exists(target);
      } catch {
        return false;
      }
    }
    try {
      await fs.access(target);
      return true;
    } catch {
      return false;
    }
  }

  private async readDirEntries(target: string): Promise<string[]> {
    if (this.fileSystem) {
      try {
        return await this.fileSystem.readdir(target);
      } catch {
        return [];
      }
    }
    try {
      return await fs.readdir(target);
    } catch {
      return [];
    }
  }

  getHomeDir(): string {
    if (this.homeDirOverride !== undefined) {
      return this.homeDirOverride;
    }
    const envHome = this.env.HOME || this.env.USERPROFILE;
    if (envHome) {
      return envHome;
    }
    if (this.env.HOME === '' && this.env.USERPROFILE === '') {
      return '';
    }
    try {
      return os.homedir() || '';
    } catch {
      return '';
    }
  }

  getAppData(): string {
    const home = this.getHomeDir();
    if (this.platform === 'win32') {
      return this.env.APPDATA || (home ? this.pathApi.join(home, 'AppData', 'Roaming') : '');
    }
    if (this.platform === 'darwin') {
      return this.getAppSupportDir();
    }
    return this.env.XDG_CONFIG_HOME || (home ? this.pathApi.join(home, '.config') : '');
  }

  getLocalAppData(): string {
    const home = this.getHomeDir();
    if (this.platform === 'win32') {
      return this.env.LOCALAPPDATA || (home ? this.pathApi.join(home, 'AppData', 'Local') : '');
    }
    if (this.platform === 'darwin') {
      return this.getCachesDir();
    }
    return this.env.XDG_DATA_HOME || (home ? this.pathApi.join(home, '.local', 'share') : '');
  }

  getDocuments(): string {
    const home = this.getHomeDir();
    return home ? this.pathApi.join(home, 'Documents') : '';
  }

  getSavedGames(): string {
    const home = this.getHomeDir();
    return home ? this.pathApi.join(home, 'Saved Games') : '';
  }

  async getWinePrefixes(exeDir?: string): Promise<string[]> {
    const roots = new Set<string>();

    // 1. Explicit WINEPREFIX (reject empty/whitespace values)
    const envPrefix = this.env.WINEPREFIX?.trim();
    if (envPrefix && (await this.pathExists(envPrefix))) {
      roots.add(this.pathApi.resolve(envPrefix));
    }

    const home = this.getHomeDir();
    if (home) {
      // 2. Default ~/.wine canonical prefix
      const defaultWineRoot = this.pathApi.join(home, '.wine');
      if (await this.pathExists(defaultWineRoot)) {
        roots.add(defaultWineRoot);
      }

      // 3. Steam / Proton / Flatpak Steam compatdata/*/pfx prefixes
      const compatRoots = new Set<string>([
        this.pathApi.join(home, '.steam', 'steam', 'steamapps', 'compatdata'),
        this.pathApi.join(home, '.local', 'share', 'Steam', 'steamapps', 'compatdata'),
        this.pathApi.join(
          home,
          '.var',
          'app',
          'com.valvesoftware.Steam',
          '.local',
          'share',
          'Steam',
          'steamapps',
          'compatdata'
        ),
      ]);
      const xdgDataHome = this.getXdgDataHome();
      if (xdgDataHome) {
        compatRoots.add(this.pathApi.join(xdgDataHome, 'Steam', 'steamapps', 'compatdata'));
      }

      for (const compatRoot of compatRoots) {
        if (await this.pathExists(compatRoot)) {
          const appDirs = await this.readDirEntries(compatRoot);
          for (const appDir of appDirs) {
            const pfx = this.pathApi.join(compatRoot, appDir, 'pfx');
            if (await this.pathExists(pfx)) {
              roots.add(pfx);
            }
          }
        }
      }
    }

    // 4. Ancestor /drive_c prefix extraction from exeDir
    if (exeDir) {
      const preNormalized = exeDir.replace(/\\/g, '/');
      const resolved = this.pathApi.resolve(preNormalized).replace(/\\/g, '/');
      const match = /\/drive_c(?:\/|$)/i.exec(resolved);
      if (match && match.index > 0) {
        const prefixSlice = resolved.substring(0, match.index);
        if (!/^[a-zA-Z]:$/.test(prefixSlice)) {
          const candidate = this.pathApi.resolve(prefixSlice);
          if (await this.pathExists(candidate)) {
            roots.add(candidate);
          }
        }
      }
    }

    return Array.from(roots);
  }

  getAppSupportDir(): string {
    const home = this.getHomeDir();
    return home ? this.pathApi.join(home, 'Library', 'Application Support') : '';
  }

  getCachesDir(): string {
    const home = this.getHomeDir();
    return home ? this.pathApi.join(home, 'Library', 'Caches') : '';
  }

  getPreferencesDir(): string {
    const home = this.getHomeDir();
    return home ? this.pathApi.join(home, 'Library', 'Preferences') : '';
  }

  getAppDataPath(): string {
    return this.getAppData();
  }

  getLocalAppDataPath(): string {
    return this.getLocalAppData();
  }

  getUserProfilePath(): string {
    return this.getHomeDir();
  }

  getDocumentsPath(): string {
    return this.getDocuments();
  }

  getSavedGamesPath(): string {
    return this.getSavedGames();
  }

  getXdgDataHome(): string {
    const home = this.getHomeDir();
    return this.env.XDG_DATA_HOME || (home ? this.pathApi.join(home, '.local', 'share') : '');
  }

  getXdgConfigHome(): string {
    const home = this.getHomeDir();
    return this.env.XDG_CONFIG_HOME || (home ? this.pathApi.join(home, '.config') : '');
  }

  getMacApplicationSupportHome(): string {
    return this.getAppSupportDir();
  }

  getMacPreferencesHome(): string {
    return this.getPreferencesDir();
  }

  async getWinePrefixRoots(exeDir?: string): Promise<string[]> {
    return this.getWinePrefixes(exeDir);
  }

  async getWineAppDataPaths(prefix: string, type: 'Roaming' | 'Local' | 'LocalLow' = 'Roaming'): Promise<string[]> {
    const paths: string[] = [];
    const usersDir = this.pathApi.join(prefix, 'drive_c', 'users');
    if (!(await this.pathExists(usersDir))) {
      return paths;
    }
    const users = await this.readDirEntries(usersDir);
    for (const u of users) {
      if (SYSTEM_WINE_USERS_REGEX.test(u)) {
        continue;
      }
      const appDataDir = this.pathApi.join(usersDir, u, 'AppData', type);
      if (await this.pathExists(appDataDir)) {
        paths.push(appDataDir);
      }
    }
    return paths;
  }
}
