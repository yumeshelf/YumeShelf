import { afterEach, describe, expect, it, vi } from 'vitest';
import * as path from 'node:path';

vi.mock('electron', () => ({
  app: undefined,
}));

import { YumeEngine } from '@yumeshelf/engine';
import { SaveDataEngine } from './engine';
import { createSaveEditorService } from './index';

describe('SaveEditorService engineExePath resolution', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function makeHarness() {
    const wrapperExe = 'C:\\Games\\Wrapped\\start.exe';
    const nestedExe = 'C:\\Games\\Wrapped\\sub\\RPG_RT.EXE';
    const mtimeByPath = new Map<string, number>([
      [wrapperExe, 1111],
      [nestedExe, 2222],
    ]);

    const fsPromises: any = {
      stat: vi.fn(async (p: string) => ({
        isFile: () => true,
        isDirectory: () => false,
        mtimeMs: mtimeByPath.get(p) ?? 0,
        size: 100,
      })),
      readdir: vi.fn(async () => []),
      readFile: vi.fn(async () => '{}'),
      writeFile: vi.fn(async () => {}),
      mkdir: vi.fn(async () => {}),
      access: vi.fn(async () => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }),
    };

    const libraryState: any = {
      getGameRecord: vi.fn(async () => ({
        name: 'Wrapped',
        exePath: wrapperExe,
        engineExePath: nestedExe,
        saveFolderOverride: undefined,
      })),
      setGameEs3Password: vi.fn(async () => {}),
    };

    const saveFolderResolver: any = {
      resolveSaveFolder: vi.fn(async (exePath: string) => ({
        path: path.join(path.dirname(exePath), 'save'),
        engine: 'rpg-2000',
        confidence: 'high',
        source: 'deterministic',
      })),
    };

    const extractSpy = vi
      .spyOn(YumeEngine, 'extractEs3PasswordCandidates')
      .mockResolvedValue(['cand-1']);

    const service = createSaveEditorService({
      libraryState,
      saveFolderResolver,
      fsPromises,
      translationsDir: 'C:\\Temp\\translations',
      nowProvider: () => 1000,
    });

    return {
      wrapperExe,
      nestedExe,
      mtimeByPath,
      fsPromises,
      saveFolderResolver,
      extractSpy,
      service,
    };
  }

  it('uses engineExePath for listSaveFiles (getGamePaths), loadSaveData, and writeSaveData including mtime caches', async () => {
    const h = makeHarness();

    await h.service.listSaveFiles('wrapped');
    expect(h.saveFolderResolver.resolveSaveFolder).toHaveBeenCalledWith(h.nestedExe, undefined);

    const loadSpy = vi
      .spyOn(SaveDataEngine.prototype, 'loadSave')
      .mockImplementation(async (_gameKey: string, _fileName: string, opts: any) => {
        expect(opts.exePath).toBe(h.nestedExe);
        const candidates = await opts.resolveEs3Candidates?.();
        expect(candidates).toEqual(['cand-1']);
        opts.onEs3CandidateMatched?.('cand-1');
        opts.onUnityAesKeyMatched?.({ mode: 'cbc', key: 'k', iv: 'iv' });
        return { data: {}, fields: [], strategy: 'unity-es3' } as any;
      });

    await h.service.loadSaveData('wrapped', 'save1.es3');
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(h.extractSpy).toHaveBeenCalledWith(h.nestedExe, expect.anything(), expect.anything());
    expect(h.fsPromises.stat.mock.calls.every((c: any[]) => c[0] === h.nestedExe)).toBe(true);

    // Changing only wrapper mtime must NOT invalidate cache keyed on nestedExe mtime.
    h.mtimeByPath.set(h.wrapperExe, 9999);
    h.extractSpy.mockClear();

    const writeSpy = vi
      .spyOn(SaveDataEngine.prototype, 'writeSave')
      .mockImplementation(async (_gameKey: string, _fileName: string, _data: any, opts: any) => {
        expect(opts.exePath).toBe(h.nestedExe);
        expect(opts.password).toBe('cand-1');
        expect(opts.unityAesKey).toEqual({ mode: 'cbc', key: 'k', iv: 'iv' });
        const candidates = await opts.resolveEs3Candidates?.();
        expect(candidates).toEqual(['cand-1']);
        opts.onEs3CandidateMatched?.('cand-1');
        opts.onUnityAesKeyMatched?.({ mode: 'cbc', key: 'k', iv: 'iv' });
        return { ok: true } as any;
      });

    await h.service.writeSaveData('wrapped', 'save1.es3', {});
    expect(writeSpy).toHaveBeenCalledTimes(1);
    // Cached password should be reused without re-extracting because nestedExe mtime is unchanged.
    expect(h.extractSpy).not.toHaveBeenCalled();

    // Changing nestedExe mtime MUST invalidate cache and re-extract using nestedExe.
    h.mtimeByPath.set(h.nestedExe, 3333);
    writeSpy.mockImplementationOnce(async (_gameKey: string, _fileName: string, _data: any, opts: any) => {
      expect(opts.exePath).toBe(h.nestedExe);
      expect(opts.password).toBeUndefined();
      expect(opts.unityAesKey).toBeUndefined();
      const candidates = await opts.resolveEs3Candidates?.();
      expect(candidates).toEqual(['cand-1']);
      return { ok: true } as any;
    });

    await h.service.writeSaveData('wrapped', 'save1.es3', {});
    expect(h.extractSpy).toHaveBeenCalledWith(h.nestedExe, expect.anything(), expect.anything());
  });
});
