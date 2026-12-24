/// <reference types="node" />
import * as fs from 'node:fs/promises';
import type { FileSystemProvider, IFileHandle } from '../types.js';
import { StandardEnvironmentPaths } from './environment-paths.js';

export class NodeFileSystemProvider implements FileSystemProvider {
  private readonly envPaths: StandardEnvironmentPaths;

  constructor() {
    this.envPaths = new StandardEnvironmentPaths({ fileSystem: this });
  }

  async open(filePath: string): Promise<IFileHandle> {
    const handle = await fs.open(filePath, 'r');
    return {
      read: async (offset: number, length: number): Promise<Buffer> => {
        const buf = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buf, 0, length, offset);
        return buf.subarray(0, bytesRead);
      },
      close: async (): Promise<void> => {
        await handle.close();
      },
    };
  }

  async readFile(filePath: string, encoding?: BufferEncoding): Promise<string | Buffer> {
    if (encoding) {
      return fs.readFile(filePath, { encoding });
    }
    return fs.readFile(filePath);
  }

  async stat(filePath: string): Promise<{ size: number; isDirectory(): boolean; isFile(): boolean; mtimeMs?: number }> {
    const s = await fs.stat(filePath);
    return {
      size: s.size,
      isDirectory: () => s.isDirectory(),
      isFile: () => s.isFile(),
      mtimeMs: s.mtimeMs,
    };
  }

  async readdir(dirPath: string): Promise<string[]> {
    return fs.readdir(dirPath);
  }

  async realpath(filePath: string): Promise<string> {
    return fs.realpath(filePath);
  }

  async exists(filePath: string): Promise<boolean> {
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  getHomeDir(): string {
    return this.envPaths.getHomeDir();
  }

  getAppData(): string {
    return this.envPaths.getAppData();
  }

  getLocalAppData(): string {
    return this.envPaths.getLocalAppData();
  }

  getDocuments(): string {
    return this.envPaths.getDocuments();
  }

  getSavedGames(): string {
    return this.envPaths.getSavedGames();
  }

  async getWinePrefixes(exeDir?: string): Promise<string[]> {
    return this.envPaths.getWinePrefixes(exeDir);
  }

  getAppSupportDir(): string {
    return this.envPaths.getAppSupportDir();
  }

  getCachesDir(): string {
    return this.envPaths.getCachesDir();
  }

  getPreferencesDir(): string {
    return this.envPaths.getPreferencesDir();
  }

  getMacApplicationSupportHome(): string {
    return this.envPaths.getMacApplicationSupportHome();
  }

  getMacPreferencesHome(): string {
    return this.envPaths.getMacPreferencesHome();
  }

  getAppDataPath(): string {
    return this.envPaths.getAppDataPath();
  }

  getLocalAppDataPath(): string {
    return this.envPaths.getLocalAppDataPath();
  }

  getUserProfilePath(): string {
    return this.envPaths.getUserProfilePath();
  }

  getDocumentsPath(): string {
    return this.envPaths.getDocumentsPath();
  }

  getSavedGamesPath(): string {
    return this.envPaths.getSavedGamesPath();
  }

  getXdgDataHome(): string {
    return this.envPaths.getXdgDataHome();
  }

  getXdgConfigHome(): string {
    return this.envPaths.getXdgConfigHome();
  }

  async getWinePrefixRoots(exeDir?: string): Promise<string[]> {
    return this.envPaths.getWinePrefixRoots(exeDir);
  }

  async getWineAppDataPaths(prefix: string, type: 'Roaming' | 'Local' | 'LocalLow' = 'Roaming'): Promise<string[]> {
    return this.envPaths.getWineAppDataPaths(prefix, type);
  }
}
