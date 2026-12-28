import { afterEach, describe, expect, it, vi } from 'vitest';

const fsMocks = vi.hoisted(() => ({
  readFileOverride: null as null | ((filePath: string) => Promise<string>),
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = (await importOriginal()) as typeof import('node:fs/promises');
  return {
    ...actual,
    readFile: vi.fn((filePath: Parameters<typeof actual.readFile>[0], options?: Parameters<typeof actual.readFile>[1]) => {
      if (fsMocks.readFileOverride) {
        return fsMocks.readFileOverride(String(filePath));
      }
      return actual.readFile(filePath, options as never);
    }),
  };
});

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseAutoLaunchSetting, readInitialStartupConfig } from './startup-config';

describe('parseAutoLaunchSetting', () => {
  it.each<[unknown, { openAtLogin: boolean; args: string[]; value: 'off' | 'on' | 'minimized' }]>([
    ['minimized', { openAtLogin: true, args: ['--minimized'], value: 'minimized' }],
    ['on', { openAtLogin: true, args: [], value: 'on' }],
    ['true', { openAtLogin: true, args: [], value: 'on' }],
    [true, { openAtLogin: true, args: [], value: 'on' }],
    ['off', { openAtLogin: false, args: [], value: 'off' }],
    [false, { openAtLogin: false, args: [], value: 'off' }],
    [null, { openAtLogin: false, args: [], value: 'off' }],
    [undefined, { openAtLogin: false, args: [], value: 'off' }],
    ['unknown', { openAtLogin: false, args: [], value: 'off' }],
    ['  on  ', { openAtLogin: false, args: [], value: 'off' }],
    ['', { openAtLogin: false, args: [], value: 'off' }],
  ])('parses %j -> %j', (input, expected) => {
    expect(parseAutoLaunchSetting(input)).toEqual(expected);
  });
});

describe('readInitialStartupConfig', () => {
  const tempDirs: string[] = [];

  async function makeTempDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-startup-cfg-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    fsMocks.readFileOverride = null;
    vi.restoreAllMocks();
    await Promise.all(
      tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
    );
  });

  it('returns defaults silently when dbFilePath is omitted or file is missing (ENOENT)', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = await makeTempDir();

    await expect(readInitialStartupConfig(undefined)).resolves.toEqual({
      minimizeToTray: false,
      autoLaunch: 'off',
    });
    await expect(readInitialStartupConfig(path.join(dir, 'missing.json'))).resolves.toEqual({
      minimizeToTray: false,
      autoLaunch: 'off',
    });
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('reads config.minimizeToTray and config.autoLaunch without mutating disk', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = await makeTempDir();
    const dbFile = path.join(dir, 'library_db.json');
    const original = JSON.stringify({ config: { minimizeToTray: true, autoLaunch: 'minimized' } });
    await fs.writeFile(dbFile, original, 'utf8');
    const beforeStat = await fs.stat(dbFile);

    await expect(readInitialStartupConfig(dbFile)).resolves.toEqual({
      minimizeToTray: true,
      autoLaunch: 'minimized',
    });

    const afterContent = await fs.readFile(dbFile, 'utf8');
    const afterStat = await fs.stat(dbFile);
    expect(afterContent).toBe(original);
    expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('preserves legacy top-level autoLaunch fallback and requires strict boolean true for minimizeToTray', async () => {
    const dir = await makeTempDir();
    const dbFile = path.join(dir, 'legacy.json');
    await fs.writeFile(
      dbFile,
      JSON.stringify({ autoLaunch: 'on', config: { minimizeToTray: 'true' } }),
      'utf8'
    );

    await expect(readInitialStartupConfig(dbFile)).resolves.toEqual({
      minimizeToTray: false,
      autoLaunch: 'on',
    });
  });

  it('prefers config.autoLaunch over top-level autoLaunch when config.autoLaunch is defined', async () => {
    const dir = await makeTempDir();
    const dbFile = path.join(dir, 'precedence.json');
    await fs.writeFile(
      dbFile,
      JSON.stringify({ autoLaunch: 'on', config: { autoLaunch: 'off', minimizeToTray: false } }),
      'utf8'
    );

    await expect(readInitialStartupConfig(dbFile)).resolves.toEqual({
      minimizeToTray: false,
      autoLaunch: 'off',
    });
  });

  it('safely returns defaults for JSON null and array roots without throwing or warning', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = await makeTempDir();

    for (const [name, content] of [
      ['null.json', 'null'],
      ['array.json', '[]'],
    ] as const) {
      const dbFile = path.join(dir, name);
      await fs.writeFile(dbFile, content, 'utf8');
      await expect(readInitialStartupConfig(dbFile)).resolves.toEqual({
        minimizeToTray: false,
        autoLaunch: 'off',
      });
    }
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('logs a sanitized warning and returns defaults on malformed JSON and non-ENOENT read errors (EISDIR)', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = await makeTempDir();

    const corruptFile = path.join(dir, 'corrupt.json');
    await fs.writeFile(corruptFile, '{not valid json api_key=leak123', 'utf8');
    await expect(readInitialStartupConfig(corruptFile)).resolves.toEqual({
      minimizeToTray: false,
      autoLaunch: 'off',
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const corruptLogged = JSON.stringify(warnSpy.mock.calls[0]);
    expect(corruptLogged).not.toContain('leak123');

    warnSpy.mockClear();
    await expect(readInitialStartupConfig(dir)).resolves.toEqual({
      minimizeToTray: false,
      autoLaunch: 'off',
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const dirLogged = JSON.stringify(warnSpy.mock.calls[0]);
    expect(dirLogged).toMatch(/EISDIR|directory/i);
  });

  it('redacts secrets and user paths when readFile rejects with a sensitive error', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fsMocks.readFileOverride = async () => {
      throw new Error('EACCES at C:\\Users\\alice\\library_db.json Authorization: Bearer topsecret99');
    };

    await expect(readInitialStartupConfig('C:\\Users\\alice\\library_db.json')).resolves.toEqual({
      minimizeToTray: false,
      autoLaunch: 'off',
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(warnSpy.mock.calls[0]);
    expect(logged).toContain('<USER_DIR>');
    expect(logged).toContain('[REDACTED]');
    expect(logged).not.toContain('alice');
    expect(logged).not.toContain('topsecret99');
  });
});
