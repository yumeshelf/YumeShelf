import * as crypto from 'node:crypto';
import type * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  YumeEngine,
  type SaveWorkspaceWriteOptions,
} from '@yumeshelf/engine';
import {
  createSaveEditorService,
  resolveCandidateDataDir,
  resolveEffectiveSaveEngine,
  sanitizeLoggerContext,
} from './index';

const FIXED_UNITY_KEY_LITERAL = '12345678901234567890123456789012';
const FIXED_UNITY_IV_LITERAL = 'abcdefghijklmnop';

function makeErrno(code: string, message?: string): NodeJS.ErrnoException {
  const err = new Error(message ?? `${code}: error`) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

function encodeUnityString(str: string): Buffer {
  const strBuf = Buffer.from(str, 'utf8');
  const padLen = (4 - (strBuf.length % 4)) % 4;
  const out = Buffer.alloc(4 + strBuf.length + padLen);
  out.writeUInt32LE(strBuf.length, 0);
  strBuf.copy(out, 4);
  return out;
}

function buildSyntheticIl2CppMetadata(literals: string[]): Buffer {
  const litChunks = literals.map((s) => Buffer.from(s, 'utf8'));
  const headerSize = 0x20;
  const tableSize = litChunks.length * 8;
  const dataOffset = headerSize + tableSize;
  const dataBuf = Buffer.concat(litChunks);
  const metaBuf = Buffer.alloc(dataOffset + dataBuf.length);
  metaBuf.writeUInt32LE(0xfab11baf, 0x00);
  metaBuf.writeUInt32LE(31, 0x04);
  metaBuf.writeUInt32LE(headerSize, 0x08);
  metaBuf.writeUInt32LE(tableSize, 0x0c);
  metaBuf.writeUInt32LE(dataOffset, 0x10);
  metaBuf.writeUInt32LE(dataBuf.length, 0x14);
  let cursor = 0;
  for (let i = 0; i < litChunks.length; i += 1) {
    metaBuf.writeUInt32LE(litChunks[i].length, headerSize + i * 8);
    metaBuf.writeUInt32LE(cursor, headerSize + i * 8 + 4);
    litChunks[i].copy(metaBuf, dataOffset + cursor);
    cursor += litChunks[i].length;
  }
  return metaBuf;
}

function buildSyntheticEs3Assets(strings: string[], prefixPaddingBytes = 32): Buffer {
  const header = Buffer.alloc(20);
  header.writeUInt32BE(64, 0);
  header.writeUInt32BE(256, 4);
  header.writeUInt32BE(21, 8);
  header.writeUInt32BE(20 + prefixPaddingBytes, 12);
  const pad = Buffer.alloc(prefixPaddingBytes);
  const parts: Buffer[] = [header, pad, encodeUnityString('ES3Defaults')];
  for (const s of strings) {
    parts.push(encodeUnityString(s));
  }
  return Buffer.concat(parts);
}

function encryptEs3(plainJson: string, password: string): Buffer {
  const iv = crypto.randomBytes(16);
  const key = crypto.pbkdf2Sync(Buffer.from(password, 'utf8'), iv, 100, 16, 'sha1');
  const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
  return Buffer.concat([iv, cipher.update(Buffer.from(plainJson, 'utf8')), cipher.final()]);
}

function encryptBomBase64FixedIvUnityAes(plainText: string): Buffer {
  const key = Buffer.from(FIXED_UNITY_KEY_LITERAL, 'utf8');
  const iv = Buffer.from(FIXED_UNITY_IV_LITERAL, 'utf8');
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  const enc = Buffer.concat([cipher.update(Buffer.from(plainText, 'utf8')), cipher.final()]);
  return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(enc.toString('base64'), 'utf8')]);
}

function encryptRawFixedIvUnityAes(plainText: string): Buffer {
  const key = Buffer.from(FIXED_UNITY_KEY_LITERAL, 'utf8');
  const iv = Buffer.from(FIXED_UNITY_IV_LITERAL, 'utf8');
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  return Buffer.concat([cipher.update(Buffer.from(plainText, 'utf8')), cipher.final()]);
}

function createMemoryFsPromises(
  initialFiles: Record<string, Buffer | string> = {},
  initialMtimes: Record<string, number> = {}
) {
  const files = new Map<string, Buffer>();
  const dirs = new Set<string>();
  const mtimes = new Map<string, number>();
  const modes = new Map<string, number>();

  const norm = (p: string) => path.resolve(p);

  const registerDirs = (filePath: string) => {
    let cur = path.dirname(filePath);
    while (true) {
      dirs.add(cur);
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  };

  for (const [k, v] of Object.entries(initialFiles)) {
    const key = norm(k);
    files.set(key, Buffer.isBuffer(v) ? Buffer.from(v) : Buffer.from(v, 'utf8'));
    mtimes.set(key, initialMtimes[k] ?? 1000);
    modes.set(key, 0o644);
    registerDirs(key);
  }

  const stat = vi.fn(async (targetPath: string) => {
    const key = norm(targetPath);
    if (files.has(key)) {
      const buf = files.get(key)!;
      return {
        isFile: () => true,
        isDirectory: () => false,
        size: buf.length,
        mtimeMs: mtimes.get(key) ?? 1000,
        mode: modes.get(key) ?? 0o644,
      };
    }
    if (dirs.has(key)) {
      return {
        isFile: () => false,
        isDirectory: () => true,
        size: 0,
        mtimeMs: mtimes.get(key) ?? 1000,
        mode: modes.get(key) ?? 0o755,
      };
    }
    throw makeErrno('ENOENT', `ENOENT: no such file or directory, stat '${targetPath}'`);
  });

  const chmod = vi.fn(async (targetPath: string, mode: number) => {
    const key = norm(targetPath);
    if (!files.has(key) && !dirs.has(key)) {
      throw makeErrno('ENOENT', `ENOENT: no such file or directory, chmod '${targetPath}'`);
    }
    modes.set(key, mode);
  });

  const access = vi.fn(async (targetPath: string) => {
    const key = norm(targetPath);
    if (!files.has(key) && !dirs.has(key)) {
      throw makeErrno('ENOENT', `ENOENT: no such file or directory, access '${targetPath}'`);
    }
  });

  const mkdir = vi.fn(async (dirPath: string) => {
    const key = norm(dirPath);
    dirs.add(key);
    registerDirs(key);
  });

  const readFile = vi.fn(async (targetPath: string, encoding?: BufferEncoding) => {
    const key = norm(targetPath);
    const buf = files.get(key);
    if (!buf) {
      throw makeErrno('ENOENT', `ENOENT: no such file or directory, open '${targetPath}'`);
    }
    return encoding ? buf.toString(encoding) : Buffer.from(buf);
  });

  const writeFile = vi.fn(
    async (targetPath: string, data: string | Uint8Array, encoding?: BufferEncoding) => {
      const key = norm(targetPath);
      const buf =
        typeof data === 'string'
          ? Buffer.from(data, encoding ?? 'utf8')
          : Buffer.from(data);
      files.set(key, buf);
      mtimes.set(key, Date.now());
      if (!modes.has(key)) modes.set(key, 0o644);
      registerDirs(key);
    }
  );

  const readdir = vi.fn(async (dirPath: string, options?: { withFileTypes?: boolean }) => {
    const key = norm(dirPath);
    if (!dirs.has(key)) {
      throw makeErrno('ENOENT', `ENOENT: no such file or directory, scandir '${dirPath}'`);
    }
    const prefix = key.endsWith(path.sep) ? key : key + path.sep;
    const childNames = new Map<string, boolean>();
    for (const f of files.keys()) {
      if (f.startsWith(prefix)) {
        const rest = f.slice(prefix.length);
        const sepIdx = rest.indexOf(path.sep);
        if (sepIdx === -1) {
          childNames.set(rest, false);
        } else {
          childNames.set(rest.slice(0, sepIdx), true);
        }
      }
    }
    for (const d of dirs) {
      if (d.startsWith(prefix) && d !== key) {
        const rest = d.slice(prefix.length);
        const sepIdx = rest.indexOf(path.sep);
        if (sepIdx === -1) {
          childNames.set(rest, true);
        } else {
          childNames.set(rest.slice(0, sepIdx), true);
        }
      }
    }
    if (options?.withFileTypes) {
      return [...childNames.entries()].map(([name, isDir]) => ({
        name,
        isFile: () => !isDir,
        isDirectory: () => isDir,
        isSymbolicLink: () => false,
      }));
    }
    return [...childNames.keys()];
  });

  const rename = vi.fn(async (src: string, dest: string) => {
    const srcKey = norm(src);
    const destKey = norm(dest);
    const buf = files.get(srcKey);
    if (!buf) {
      throw makeErrno('ENOENT', `ENOENT: rename '${src}' -> '${dest}'`);
    }
    files.set(destKey, buf);
    mtimes.set(destKey, mtimes.get(srcKey) ?? Date.now());
    modes.set(destKey, modes.get(srcKey) ?? 0o644);
    registerDirs(destKey);
    files.delete(srcKey);
    mtimes.delete(srcKey);
    modes.delete(srcKey);
  });

  const copyFile = vi.fn(async (src: string, dest: string) => {
    const srcKey = norm(src);
    const destKey = norm(dest);
    const buf = files.get(srcKey);
    if (!buf) {
      throw makeErrno('ENOENT', `ENOENT: copyfile '${src}' -> '${dest}'`);
    }
    files.set(destKey, Buffer.from(buf));
    mtimes.set(destKey, mtimes.get(srcKey) ?? Date.now());
    modes.set(destKey, modes.get(srcKey) ?? 0o644);
    registerDirs(destKey);
  });

  const unlink = vi.fn(async (targetPath: string) => {
    const key = norm(targetPath);
    if (!files.delete(key)) {
      throw makeErrno('ENOENT', `ENOENT: unlink '${targetPath}'`);
    }
    mtimes.delete(key);
    modes.delete(key);
  });

  const realpath = vi.fn(async (targetPath: string) => norm(targetPath));

  const open = vi.fn(async (targetPath: string, flags = 'r') => {
    const key = norm(targetPath);
    if (flags === 'r' && !files.has(key)) {
      throw makeErrno('ENOENT', `ENOENT: open '${targetPath}'`);
    }
    if ((flags.includes('w') || flags.includes('a')) && !files.has(key)) {
      files.set(key, Buffer.alloc(0));
      mtimes.set(key, Date.now());
      modes.set(key, 0o644);
      registerDirs(key);
    }
    return {
      read: async (buffer: Buffer, offset: number, length: number, position: number | null) => {
        const current = files.get(key) ?? Buffer.alloc(0);
        const start = position ?? 0;
        const end = Math.min(current.length, start + length);
        const bytesRead = Math.max(0, end - start);
        if (bytesRead > 0) {
          current.copy(buffer, offset, start, end);
        }
        return { bytesRead, buffer };
      },
      writeFile: async (data: string | Uint8Array, encoding?: BufferEncoding) => {
        const buf =
          typeof data === 'string'
            ? Buffer.from(data, encoding ?? 'utf8')
            : Buffer.from(data);
        files.set(key, buf);
        mtimes.set(key, Date.now());
        if (!modes.has(key)) modes.set(key, 0o644);
        registerDirs(key);
      },
      sync: async () => {},
      close: async () => {},
    };
  });

  const promises = {
    stat,
    chmod,
    access,
    mkdir,
    readFile,
    writeFile,
    readdir,
    rename,
    copyFile,
    unlink,
    realpath,
    open,
  } as unknown as typeof fs.promises;

  return {
    files,
    dirs,
    mtimes,
    modes,
    norm,
    stat,
    chmod,
    access,
    mkdir,
    readFile,
    writeFile,
    readdir,
    rename,
    copyFile,
    unlink,
    realpath,
    open,
    promises,
  };
}

describe('SaveEditorService host adapter', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses engineExePath for listSaveFiles, loadSaveData, and writeSaveData with real SaveWorkspaceEngine mtime-keyed auto-key cache', async () => {
    const wrapperDir = path.resolve('/games/wrapped');
    const wrapperExe = path.join(wrapperDir, 'start.exe');
    const nestedDir = path.join(wrapperDir, 'sub');
    const nestedExe = path.join(nestedDir, 'Game.exe');
    const assetsPath = path.join(nestedDir, 'Game_Data', 'resources.assets');
    const saveDir = path.join(nestedDir, 'save');
    const savePath = path.join(saveDir, 'save1.es3');
    const translationsDir = path.resolve('/tmp/yumeshelf-translations');
    const es3Password = 'auto-key-from-nested-exe-1';

    const encryptedSave = encryptEs3('{"gold":{"__type":"System.Int32","value":123}}', es3Password);
    const mem = createMemoryFsPromises(
      {
        [wrapperExe]: Buffer.from('MZ'),
        [nestedExe]: Buffer.from('MZ'),
        [assetsPath]: buildSyntheticEs3Assets([es3Password]),
        [savePath]: encryptedSave,
      },
      {
        [wrapperExe]: 1111,
        [nestedExe]: 2222,
      }
    );

    const libraryState = {
      getGameRecord: vi.fn(async () => ({
        exePath: wrapperExe,
        engineExePath: nestedExe,
        engine: 'Unity',
      })),
      setGameEs3Password: vi.fn(async () => {}),
    };

    const saveFolderResolver = {
      resolveSaveFolder: vi.fn(async (exePath: string) => ({
        path: path.join(path.dirname(exePath), 'save'),
        engine: 'unity',
      })),
    };

    const countAssetsAccess = () =>
      mem.open.mock.calls.filter(([p]) => String(p).endsWith('resources.assets')).length +
      mem.readFile.mock.calls.filter(([p]) => String(p).endsWith('resources.assets')).length;

    const service = createSaveEditorService({
      libraryState,
      saveFolderResolver,
      fsPromises: mem.promises,
      translationsDir,
      nowProvider: () => 1000,
    });

    const files = await service.listSaveFiles('wrapped');
    expect(files).toEqual(['save1.es3']);
    expect(saveFolderResolver.resolveSaveFolder).toHaveBeenCalledWith(nestedExe, undefined);

    const loaded = await service.loadSaveData('wrapped', 'save1.es3');
    expect(loaded.strategy).toBe('unity-es3');
    expect(countAssetsAccess()).toBeGreaterThanOrEqual(1);
    const initialAssetsAccess = countAssetsAccess();

    // Scoped exe-mtime stat assertion: nestedExe was stat'd; wrapperExe was NOT stat'd.
    const statPaths = mem.stat.mock.calls.map((c) => c[0]);
    expect(statPaths).toContain(nestedExe);
    expect(statPaths).not.toContain(wrapperExe);

    // Changing only wrapperExe mtime must NOT invalidate cache keyed on nestedExe mtime.
    mem.mtimes.set(mem.norm(wrapperExe), 9999);

    const writeRes = await service.writeSaveData('wrapped', 'save1.es3', {
      'variables:gold': 456,
    }, { isUpdates: true });
    expect(writeRes.ok).toBe(true);
    expect(countAssetsAccess()).toBe(initialAssetsAccess);

    // Changing nestedExe mtime MUST invalidate #autoKeyCache and re-extract using nestedExe.
    mem.mtimes.set(mem.norm(nestedExe), 3333);
    const writeRes2 = await service.writeSaveData('wrapped', 'save1.es3', {
      'variables:gold': 789,
    }, { isUpdates: true });
    expect(writeRes2.ok).toBe(true);
    expect(countAssetsAccess()).toBeGreaterThan(initialAssetsAccess);
  });

  it('caches unity-aes-json key discovery by nestedExe mtime, preserves cache across clearEs3Password, and re-reads artifact on nestedExe mtime change', async () => {
    const wrapperDir = path.resolve('/games/unity-aes-wrapped');
    const wrapperExe = path.join(wrapperDir, 'start.exe');
    const nestedDir = path.join(wrapperDir, 'sub');
    const nestedExe = path.join(nestedDir, 'MyGame.exe');
    const metadataPath = path.join(
      nestedDir,
      'MyGame_Data',
      'il2cpp_data',
      'Metadata',
      'global-metadata.dat'
    );
    const saveDir = path.join(nestedDir, 'Save');
    const savePath = path.join(saveDir, 'Save_Slot_1.sav');

    const mem = createMemoryFsPromises(
      {
        [wrapperExe]: Buffer.from('MZ'),
        [nestedExe]: Buffer.from('MZ'),
        [metadataPath]: buildSyntheticIl2CppMetadata([
          'noise_a',
          FIXED_UNITY_KEY_LITERAL,
          FIXED_UNITY_IV_LITERAL,
          'noise_b',
        ]),
        [savePath]: encryptBomBase64FixedIvUnityAes(JSON.stringify({ gold: 100 })),
      },
      {
        [wrapperExe]: 1111,
        [nestedExe]: 2222,
      }
    );

    const countArtifactAccess = () =>
      mem.open.mock.calls.filter(([p]) => String(p).endsWith('global-metadata.dat')).length +
      mem.readFile.mock.calls.filter(([p]) => String(p).endsWith('global-metadata.dat')).length;

    const setGameEs3Password = vi.fn(async () => {});
    const service = createSaveEditorService({
      libraryState: {
        getGameRecord: vi.fn(async () => ({
          exePath: wrapperExe,
          engineExePath: nestedExe,
          engine: 'Unity',
        })),
        setGameEs3Password,
      },
      saveFolderResolver: {
        resolveSaveFolder: vi.fn(async () => ({ path: saveDir, engine: 'unity' })),
      },
      fsPromises: mem.promises,
      translationsDir: path.resolve('/tmp/yumeshelf-aes-trans'),
    });

    const first = await service.loadSaveData('aes-game', 'Save_Slot_1.sav');
    expect(first.strategy).toBe('unity-aes-json');
    expect(countArtifactAccess()).toBe(1);

    // (a) Changing only wrapperExe mtime does NOT re-open/re-read artifact.
    mem.mtimes.set(mem.norm(wrapperExe), 9999);
    await service.loadSaveData('aes-game', 'Save_Slot_1.sav');
    expect(countArtifactAccess()).toBe(1);

    // (b) clearEs3Password does NOT trigger Unity AES re-extraction.
    await service.clearEs3Password('aes-game');
    expect(setGameEs3Password).toHaveBeenCalledWith('aes-game', null);
    await service.loadSaveData('aes-game', 'Save_Slot_1.sav');
    expect(countArtifactAccess()).toBe(1);

    // (c) Changing nestedExe mtime triggers re-extraction using nestedExe.
    mem.mtimes.set(mem.norm(nestedExe), 4444);
    await service.loadSaveData('aes-game', 'Save_Slot_1.sav');
    expect(countArtifactAccess()).toBe(2);
  });

  it('strips caller-supplied options.password on writeSaveData (positive and negative cases)', async () => {
    const exeDir = path.resolve('/games/es3-strip');
    const exePath = path.join(exeDir, 'Game.exe');
    const saveDir = path.join(exeDir, 'Saves');
    const positiveSave = path.join(saveDir, 'pos.es3');
    const negativeSave = path.join(saveDir, 'neg.es3');

    const mem = createMemoryFsPromises({
      [exePath]: Buffer.from('MZ'),
      [positiveSave]: encryptEs3('{"gold":{"__type":"System.Int32","value":10}}', 'record-manual-pw'),
      [negativeSave]: encryptEs3('{"gold":{"__type":"System.Int32","value":20}}', 'caller-supplied-only-pw'),
    });

    const setGameEs3Password = vi.fn(async () => {});
    const service = createSaveEditorService({
      libraryState: {
        getGameRecord: vi.fn(async (key: string) => ({
          exePath,
          engine: 'Unity',
          es3Password: key === 'pos-game' ? 'record-manual-pw' : undefined,
        })),
        setGameEs3Password,
      },
      saveFolderResolver: {
        resolveSaveFolder: vi.fn(async () => ({ path: saveDir, engine: 'unity' })),
      },
      fsPromises: mem.promises,
      translationsDir: path.resolve('/tmp/yumeshelf-strip-trans'),
    });

    // Positive: record.es3Password is used even when caller supplies wrong options.password
    const posRes = await service.writeSaveData(
      'pos-game',
      'pos.es3',
      { 'variables:gold': 99 },
      { isUpdates: true, password: 'caller-supplied-wrong-pw' } as unknown as SaveWorkspaceWriteOptions
    );
    expect(posRes.ok).toBe(true);
    expect(setGameEs3Password).not.toHaveBeenCalled();

    // Negative: caller-supplied password is stripped even when no manual password exists
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      service.writeSaveData(
        'neg-game',
        'neg.es3',
        { 'variables:gold': 99 },
        { isUpdates: true, password: 'caller-supplied-only-pw' } as unknown as SaveWorkspaceWriteOptions
      )
    ).rejects.toMatchObject({ code: 'ES3_KEY_REQUIRED' });
    expect(setGameEs3Password).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it('redacts local user paths in host logger warnings when SaveMappingLoader hits transient EBUSY', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const exeDir = path.resolve('/games/ebusy-map');
    const exePath = path.join(exeDir, 'Game.exe');
    const saveDir = path.join(exeDir, 'Saves');
    const savePath = path.join(saveDir, 'save01.json');
    const customMappingDir = path.resolve('/tmp/ebusy-mappings');
    const mappingPath = path.join(customMappingDir, 'ebusy-game.json');

    const mem = createMemoryFsPromises({
      [exePath]: Buffer.from('MZ'),
      [savePath]: JSON.stringify({ gold: 10 }),
      [mappingPath]: JSON.stringify({ schemaVersion: 1, mappings: {} }),
    });

    const origReadFile = mem.readFile.getMockImplementation()!;
    mem.readFile.mockImplementation(async (p: string, enc?: BufferEncoding) => {
      if (path.resolve(p) === mappingPath) {
        throw makeErrno('EBUSY', 'EBUSY: resource busy at C:\\Users\\alice\\busy');
      }
      return origReadFile(p, enc);
    });

    const service = createSaveEditorService({
      libraryState: {
        getGameRecord: vi.fn(async () => ({ exePath })),
        setGameEs3Password: vi.fn(async () => {}),
      },
      saveFolderResolver: {
        resolveSaveFolder: vi.fn(async () => ({ path: saveDir, engine: 'other' })),
      },
      customMappingDir,
      fsPromises: mem.promises,
      translationsDir: path.resolve('/tmp/ebusy-trans'),
    });

    await service.loadSaveData('ebusy-game', 'save01.json');
    expect(warnSpy).toHaveBeenCalled();
    const serialized = JSON.stringify(warnSpy.mock.calls);
    expect(serialized).toContain('<USER_DIR>');
    expect(serialized).not.toContain('alice');
  });

  it('uses explicit config.customMappingDir instead of translationsDir/save-mappings fallback', async () => {
    const exeDir = path.resolve('/games/custom-map-override');
    const exePath = path.join(exeDir, 'Game.exe');
    const saveDir = path.join(exeDir, 'Saves');
    const savePath = path.join(saveDir, 'save01.json');
    const translationsDir = path.resolve('/tmp/default-trans-dir');
    const explicitMappingDir = path.resolve('/tmp/explicit-mapping-dir');

    const mem = createMemoryFsPromises({
      [exePath]: Buffer.from('MZ'),
      [savePath]: JSON.stringify({ gold: 10 }),
      [path.join(explicitMappingDir, 'map-override-game.json')]: JSON.stringify({
        schemaVersion: 1,
        mappings: {},
      }),
      [path.join(translationsDir, 'save-mappings', 'map-override-game.json')]: JSON.stringify({
        schemaVersion: 1,
        mappings: {},
      }),
    });

    const service = createSaveEditorService({
      libraryState: {
        getGameRecord: vi.fn(async () => ({ exePath })),
        setGameEs3Password: vi.fn(async () => {}),
      },
      saveFolderResolver: {
        resolveSaveFolder: vi.fn(async () => ({ path: saveDir, engine: 'other' })),
      },
      translationsDir,
      customMappingDir: explicitMappingDir,
      fsPromises: mem.promises,
    });

    await service.loadSaveData('map-override-game', 'save01.json');
    const readPaths = mem.readFile.mock.calls.map((c) => path.resolve(String(c[0])));
    expect(readPaths.some((p) => p.startsWith(explicitMappingDir))).toBe(true);
    expect(
      readPaths.some((p) => p.startsWith(path.join(translationsDir, 'save-mappings')))
    ).toBe(false);
  });

  it('enforces cross-platform www/language_config.json path containment and accepts valid sibling lang packs', async () => {
    const exeDir = path.resolve('/games/lang-guard');
    const exePath = path.join(exeDir, 'Game.exe');
    const saveDir = path.join(exeDir, 'www', 'save');
    const langConfigPath = path.join(exeDir, 'www', 'language_config.json');
    const langPacksRoot = path.resolve(exeDir, 'www', 'lang_packs');
    const validLangDataDir = path.join(langPacksRoot, 'en', 'data');
    const escapedDataDir = path.resolve(exeDir, 'www', 'evil', 'data');

    const invalidPayloads: string[] = [
      JSON.stringify({ lang: '../evil' }),
      JSON.stringify({ lang: '..\\evil' }),
      JSON.stringify({ lang: 'C:evil' }),
      JSON.stringify({ lang: ' en' }),
      JSON.stringify({ lang: 'en ' }),
      JSON.stringify({ lang: path.resolve(exeDir, 'www', 'evil') }),
      JSON.stringify({ lang: 'en\0evil' }),
      JSON.stringify({ lang: 'en\nevil' }),
      JSON.stringify({ lang: '.' }),
      JSON.stringify({ lang: '..' }),
      JSON.stringify({ lang: '__proto__' }),
      JSON.stringify({ lang: 123 }),
      JSON.stringify({ lang: ['en'] }),
      'null',
      '[]',
    ];

    const mem = createMemoryFsPromises({
      [exePath]: Buffer.from('MZ'),
      [path.join(saveDir, 'save01.json')]: JSON.stringify({ gold: 5 }),
      [path.join(validLangDataDir, 'System.json')]: JSON.stringify({ gameTitle: 'Valid EN' }),
      [path.join(escapedDataDir, 'System.json')]: JSON.stringify({ gameTitle: 'Escaped' }),
    });

    const service = createSaveEditorService({
      libraryState: {
        getGameRecord: vi.fn(async () => ({ exePath })),
        setGameEs3Password: vi.fn(async () => {}),
      },
      saveFolderResolver: {
        resolveSaveFolder: vi.fn(async () => ({ path: saveDir, engine: 'rpg-maker' })),
      },
      fsPromises: mem.promises,
      translationsDir: path.resolve('/tmp/lang-guard-trans'),
    });

    for (const payload of invalidPayloads) {
      mem.files.set(mem.norm(langConfigPath), Buffer.from(payload, 'utf8'));
      mem.access.mockClear();
      mem.stat.mockClear();

      await service.listSaveFiles('lang-game');
      const probed = [
        ...mem.access.mock.calls.map((c) => path.resolve(String(c[0]))),
        ...mem.stat.mock.calls.map((c) => path.resolve(String(c[0]))),
      ];
      expect(probed.some((p) => p === escapedDataDir || p.startsWith(escapedDataDir + path.sep))).toBe(false);
    }

    // Valid sibling lang pack MUST be probed
    mem.files.set(mem.norm(langConfigPath), Buffer.from(JSON.stringify({ lang: 'en' }), 'utf8'));
    mem.access.mockClear();
    await service.listSaveFiles('lang-game');
    const validProbed = mem.access.mock.calls.map((c) => path.resolve(String(c[0])));
    expect(validProbed).toContain(validLangDataDir);
  });

  it('resolves capital Data/ for RGSS and preserves www/data for MV/MZ via resolveCandidateDataDir', async () => {
    const rgssExeDir = path.resolve('/rgss-game');
    const rgssSaveDir = path.join(rgssExeDir, 'Save');
    const mvExeDir = path.resolve('/mv-game');
    const mvSaveDir = path.join(mvExeDir, 'www', 'save');

    const mem = createMemoryFsPromises({
      [path.join(rgssExeDir, 'Data', 'System.rvdata2')]: Buffer.from('rgss'),
      [path.join(mvExeDir, 'www', 'data', 'System.json')]: '{}',
      [path.join(mvExeDir, 'Data', 'placeholder.txt')]: 'present',
    });

    expect(await resolveCandidateDataDir(rgssExeDir, rgssSaveDir, mem.promises)).toBe(
      path.join(rgssExeDir, 'Data')
    );
    expect(await resolveCandidateDataDir(mvExeDir, mvSaveDir, mem.promises)).toBe(
      path.join(mvExeDir, 'www', 'data')
    );
  });

  it('resolves effective save engine across all families and wires getGamePaths in createSaveEditorService', async () => {
    for (const fallbackSentinel of ['user-override', 'unknown', '', undefined] as const) {
      expect(resolveEffectiveSaveEngine(fallbackSentinel, 'Unity')).toBe('unity');
      expect(resolveEffectiveSaveEngine(fallbackSentinel, 'Wolf RPG')).toBe('wolf-rpg');
      expect(resolveEffectiveSaveEngine(fallbackSentinel, "Ren'Py")).toBe('renpy');
      expect(resolveEffectiveSaveEngine(fallbackSentinel, 'Unreal Engine')).toBe('unreal');
      expect(resolveEffectiveSaveEngine(fallbackSentinel, '  Godot  ')).toBe('Godot');
      expect(resolveEffectiveSaveEngine(fallbackSentinel, 'unknown')).toBe(fallbackSentinel);
      expect(resolveEffectiveSaveEngine(fallbackSentinel, '')).toBe(fallbackSentinel);
      expect(resolveEffectiveSaveEngine(fallbackSentinel, undefined)).toBe(fallbackSentinel);
      expect(resolveEffectiveSaveEngine(fallbackSentinel, 123)).toBe(fallbackSentinel);
    }
    expect(resolveEffectiveSaveEngine('unity', 'Wolf RPG')).toBe('unity');

    const saveDir = path.resolve('/game/save');
    const exePath = path.resolve('/game/MyUnityGame.exe');
    const saveFile = path.join(saveDir, 'Save_Slot_1.sav');
    const datFile = path.join(saveDir, 'Save01.dat');
    const gzippedEs3 = zlib.gzipSync(
      Buffer.from('{"hp":{"__type":"System.Int32","value":120}}', 'utf8')
    );

    for (const saveInfoEngine of ['user-override', 'unknown'] as const) {
      const mem = createMemoryFsPromises({
        [exePath]: Buffer.from('MZ', 'ascii'),
        [saveFile]: encryptBomBase64FixedIvUnityAes(JSON.stringify({ gold: 321 })),
        [datFile]: gzippedEs3,
      });

      const service = createSaveEditorService({
        libraryState: {
          getGameRecord: vi.fn(async () => ({
            exePath,
            saveFolderOverride: saveInfoEngine === 'user-override' ? saveDir : undefined,
            engine: 'Unity',
          })),
          setGameEs3Password: vi.fn(async () => {}),
        },
        saveFolderResolver: {
          resolveSaveFolder: vi.fn(async () => ({
            path: saveDir,
            engine: saveInfoEngine,
          })),
        },
        fsPromises: mem.promises,
        translationsDir: path.resolve('/tmp/effective-engine-trans'),
      });

      const loadedSav = await service.loadSaveData('g1', 'Save_Slot_1.sav', {
        unityStringLiterals: [FIXED_UNITY_KEY_LITERAL, FIXED_UNITY_IV_LITERAL],
      });
      expect(loadedSav.strategy).toBe('unity-aes-json');
      expect((loadedSav.data as Record<string, unknown>).gold).toBe(321);

      const loadedDat = await service.loadSaveData('g1', 'Save01.dat');
      expect(loadedDat.strategy).toBe('unity-es3');
      expect((loadedDat.data as { hp: { value: number } }).hp.value).toBe(120);
    }
  });

  it('redacts sensitive log keys case-insensitively including manualPassword, strips DANGEROUS_KEYS, preserves stack & sanitized causeChain, and handles circular structures', () => {
    const sanitized = sanitizeLoggerContext({
      keyHex: 'aa'.repeat(32),
      KEYHEX: 'bb'.repeat(32),
      ivHex: 'cc'.repeat(16),
      IvHex: 'dd'.repeat(16),
      outerKey: 'secret-outer-key',
      OUTERIV: 'secret-outer-iv',
      innerKey: 'secret-inner-key',
      InnerIv: 'secret-inner-iv',
      utageCryptKey: 'secret-utage',
      es3Password: 'secret-es3',
      usedPassword: 'secret-used',
      USEDPASSWORD: 'secret-used-upper',
      PASSWORD: 'secret-pass',
      manualPassword: 'secret-manual',
      MANUALPASSWORD: 'secret-manual-upper',
      nested: {
        KeyHex: 'ee'.repeat(32),
        items: [{ IvHex: 'ff'.repeat(16), safeVal: 'ok' }],
      },
    }) as Record<string, unknown>;

    for (const k of [
      'keyHex',
      'KEYHEX',
      'ivHex',
      'IvHex',
      'outerKey',
      'OUTERIV',
      'innerKey',
      'InnerIv',
      'utageCryptKey',
      'es3Password',
      'usedPassword',
      'USEDPASSWORD',
      'PASSWORD',
      'manualPassword',
      'MANUALPASSWORD',
    ]) {
      expect(sanitized[k]).toBe('[REDACTED]');
    }
    const nested = sanitized.nested as { KeyHex: string; items: Array<{ IvHex: string; safeVal: string }> };
    expect(nested.KeyHex).toBe('[REDACTED]');
    expect(nested.items[0].IvHex).toBe('[REDACTED]');
    expect(nested.items[0].safeVal).toBe('ok');

    const dangerousInput = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"x":1},"prototype":{"y":2},"safe":"ok"}'
    );
    const cleaned = sanitizeLoggerContext(dangerousInput) as Record<string, unknown>;
    expect(Object.hasOwn(cleaned, '__proto__')).toBe(false);
    expect(Object.hasOwn(cleaned, 'constructor')).toBe(false);
    expect(Object.hasOwn(cleaned, 'prototype')).toBe(false);
    expect(Object.getPrototypeOf(cleaned)).toBe(Object.prototype);
    expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();
    expect(cleaned.safe).toBe('ok');

    const rootCause = new Error('ENOENT: C:\\Users\\alice\\Games\\MyGame\\save.sav');
    const outerErr = new Error('Failed reading C:\\Users\\alice\\Games\\MyGame\\save.sav', {
      cause: rootCause,
    });
    const sanitizedErr = sanitizeLoggerContext(outerErr) as Record<string, unknown>;
    expect(sanitizedErr.name).toBe('Error');
    expect(typeof sanitizedErr.stack === 'string' && sanitizedErr.stack.length > 0).toBe(true);
    expect(sanitizedErr.causeChain).toBeDefined();
    const serializedErr = JSON.stringify(sanitizedErr);
    expect(serializedErr).not.toContain('alice');
    expect(serializedErr).toContain('<USER_DIR>');

    const circularObj: Record<string, unknown> = { label: 'root' };
    circularObj.self = circularObj;
    const circularArr: unknown[] = ['elem'];
    circularArr.push(circularArr);
    const sanitizedCircular = sanitizeLoggerContext({
      obj: circularObj,
      arr: circularArr,
    }) as { obj: Record<string, unknown>; arr: unknown[] };
    expect(sanitizedCircular.obj.self).toBe('[Circular]');
    expect(sanitizedCircular.arr[1]).toBe('[Circular]');
  });

  it('does not persist explicit ES3 password when loadSaveData recovers raw-binary Save01.dat into unity-aes-json', async () => {
    const exePath = path.resolve('/game/Il2CppGame.exe');
    const metadataPath = path.resolve(
      '/game/Il2CppGame_Data/il2cpp_data/Metadata/global-metadata.dat'
    );
    const saveDir = path.resolve('/game/save');
    const saveFile = path.join(saveDir, 'Save01.dat');
    const rawAesBuf = encryptRawFixedIvUnityAes(
      JSON.stringify({ gold: 100, customScore: 42, paddingField: 'raw-binary-unity-aes-save' })
    );

    const mem = createMemoryFsPromises({
      [exePath]: Buffer.from('MZ', 'ascii'),
      [metadataPath]: buildSyntheticIl2CppMetadata([FIXED_UNITY_KEY_LITERAL, FIXED_UNITY_IV_LITERAL]),
      [saveFile]: Buffer.from(rawAesBuf),
    });

    const setGameEs3Password = vi.fn(async () => {});
    const service = createSaveEditorService({
      libraryState: {
        getGameRecord: vi.fn(async () => ({ exePath, engine: 'Unity' })),
        setGameEs3Password,
      },
      saveFolderResolver: {
        resolveSaveFolder: vi.fn(async () => ({ path: saveDir, engine: 'unity' })),
      },
      fsPromises: mem.promises,
      translationsDir: path.resolve('/tmp/es3-nonpersist-trans'),
    });

    const loaded = await service.loadSaveData('il2cpp-game', 'Save01.dat', {
      password: 'wrong-es3-password',
    });
    expect(loaded.strategy).toBe('unity-aes-json');
    expect((loaded.data as Record<string, unknown>).gold).toBe(100);
    expect(setGameEs3Password).not.toHaveBeenCalled();
  });
});

function createMockTranslationFs(initialFiles: Record<string, string> = {}) {
  const files = new Map<string, string>();
  const dirs = new Set<string>();

  for (const [k, v] of Object.entries(initialFiles)) {
    const norm = path.resolve(k);
    files.set(norm, v);
    dirs.add(path.dirname(norm));
  }

  const mkdir = vi.fn(async (p: string) => {
    dirs.add(path.resolve(p));
  });

  const access = vi.fn(async (p: string) => {
    const norm = path.resolve(p);
    if (!files.has(norm) && !dirs.has(norm)) throw makeErrno('ENOENT');
  });

  const readFile = vi.fn(async (p: string) => {
    const norm = path.resolve(p);
    if (!files.has(norm)) throw makeErrno('ENOENT', `ENOENT: ${norm}`);
    return files.get(norm)!;
  });

  const open = vi.fn(async (p: string, flags: string) => {
    const norm = path.resolve(p);
    let written = '';
    if (flags === 'r+' && !files.has(norm)) throw makeErrno('ENOENT');
    return {
      writeFile: vi.fn(async (data: string) => {
        written = data;
      }),
      sync: vi.fn(async () => {}),
      close: vi.fn(async () => {
        if (flags === 'w') {
          files.set(norm, written);
        }
      }),
    };
  });

  const rename = vi.fn(async (src: string, dest: string) => {
    const ns = path.resolve(src);
    const nd = path.resolve(dest);
    if (!files.has(ns)) throw makeErrno('ENOENT');
    const content = files.get(ns)!;
    files.delete(ns);
    files.set(nd, content);
  });

  const unlink = vi.fn(async (p: string) => {
    const norm = path.resolve(p);
    if (!files.has(norm)) throw makeErrno('ENOENT');
    files.delete(norm);
  });

  const stat = vi.fn(async (p: string) => {
    const norm = path.resolve(p);
    if (!files.has(norm)) throw makeErrno('ENOENT');
    const content = files.get(norm)!;
    return { isFile: () => true, size: Buffer.byteLength(content, 'utf8'), mtimeMs: 0, mode: 0o644 };
  });

  const chmod = vi.fn(async () => {});
  const readdir = vi.fn(async (p: string) => {
    const norm = path.resolve(p);
    if (!dirs.has(norm)) throw makeErrno('ENOENT');
    return [...files.keys()]
      .filter((k) => path.dirname(k) === norm)
      .map((k) => path.basename(k));
  });

  const promises = {
    mkdir,
    access,
    readFile,
    open,
    rename,
    unlink,
    stat,
    chmod,
    readdir,
  } as unknown as typeof fs.promises;

  const fullFs = { promises } as unknown as typeof fs;

  return { files, dirs, promises, fullFs };
}

describe('createSaveEditorService translation lifecycle', () => {
  const fixedNow = () => 1700000000000;
  const translationsDir = path.resolve('/mock-translations');

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('falls back to os.tmpdir() when app is unavailable and translationsDir is omitted, and handles startup sweep EACCES', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { promises } = createMockTranslationFs();
    (promises.readdir as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      makeErrno('EACCES', 'EACCES: C:\\Users\\alice\\tmp')
    );

    const service = createSaveEditorService({
      libraryState: { getGameRecord: vi.fn() },
      saveFolderResolver: { resolveSaveFolder: vi.fn() },
      fsPromises: promises,
      nowProvider: fixedNow,
    });

    await vi.waitFor(() => expect(warnSpy).toHaveBeenCalled());
    expect(JSON.stringify(warnSpy.mock.calls[0])).not.toContain('alice');
    expect(await service.loadTranslations('en')).toEqual({});
  });

  it('migrates legacy unversioned dictionary via non-reentrant write-back without deadlock and degrades gracefully on read-only FS', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const enPath = path.join(translationsDir, 'save_editor_translations_en.json');
    const { files, promises } = createMockTranslationFs({
      [enPath]: JSON.stringify({ Gold: 'Coins' }),
    });

    const service = createSaveEditorService({
      libraryState: { getGameRecord: vi.fn() },
      saveFolderResolver: { resolveSaveFolder: vi.fn() },
      translationsDir,
      fsPromises: promises,
      nowProvider: fixedNow,
    });

    const loaded = await service.loadTranslations('en');
    expect(loaded).toEqual({ Gold: 'Coins' });

    const persisted = JSON.parse(files.get(path.resolve(enPath))!);
    expect(persisted).toEqual({
      schemaVersion: 2,
      entries: { Gold: { v: 'Coins', t: 1700000000000 } },
    });

    // Non-fatal degradation when write-back fails (e.g., read-only filesystem)
    const roPath = path.join(translationsDir, 'save_editor_translations_fr.json');
    files.set(path.resolve(roPath), JSON.stringify({ Vie: 'Life' }));
    (promises.open as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      makeErrno('EROFS', 'EROFS at C:\\Users\\alice\\ro')
    );

    const roLoaded = await service.loadTranslations('fr');
    expect(roLoaded).toEqual({ Vie: 'Life' });
    expect(warnSpy).toHaveBeenCalled();
  });

  it('aborts saveTranslations with FUTURE_SCHEMA_VERSION on schemaVersion > 2, strips k===v, and serializes concurrent writes', async () => {
    const futurePath = path.join(translationsDir, 'save_editor_translations_de.json');
    const enPath = path.join(translationsDir, 'save_editor_translations_en.json');
    const { files, promises } = createMockTranslationFs({
      [futurePath]: JSON.stringify({ schemaVersion: 3, entries: { A: { v: 'B', t: 1 } } }),
    });

    const service = createSaveEditorService({
      libraryState: { getGameRecord: vi.fn() },
      saveFolderResolver: { resolveSaveFolder: vi.fn() },
      translationsDir,
      fsPromises: promises,
      nowProvider: fixedNow,
    });

    const futureRes = await service.saveTranslations('de', { C: 'D' });
    expect(futureRes).toEqual({ ok: false, error: 'FUTURE_SCHEMA_VERSION' });

    // Concurrent writes serialize, merge cleanly, and delete k===v entries
    await Promise.all([
      service.saveTranslations('en', { Key1: 'Val1', Same: 'Same' }),
      service.saveTranslations('en', { Key2: 'Val2' }),
    ]);
    await service.saveTranslations('en', { Key1: 'Key1' });

    const finalEn = JSON.parse(files.get(path.resolve(enPath))!);
    expect(finalEn).toEqual({
      schemaVersion: 2,
      entries: {
        Key2: { v: 'Val2', t: 1700000000000 },
      },
    });
  });

  it('delegates loadSaveTab and evictCachedSave cleanly while enriching credentials, exePath, and logger and wrapping ES3 errors', async () => {
    const exeDir = path.resolve('/games/tab-delegate');
    const exePath = path.join(exeDir, 'Game.exe');
    const saveDir = path.join(exeDir, 'Saves');
    const savePath = path.join(saveDir, 'slot1.json');
    const es3Path = path.join(saveDir, 'locked.es3');

    const makeSlotPad = (prefix: string, n: number) => {
      const obj: Record<string, number> = {};
      for (let i = 0; i < n; i += 1) obj[`${prefix}_${i}`] = i;
      return obj;
    };
    const mem = createMemoryFsPromises({
      [exePath]: Buffer.from('MZ'),
      [savePath]: JSON.stringify({
        save: [
          { gold: 10, ...makeSlotPad('p0', 5_100) },
          { gold: 25, ...makeSlotPad('p1', 5_100) },
        ],
      }),
      [es3Path]: encryptEs3('{"gold":{"__type":"System.Int32","value":10}}', 'real-pw'),
    });

    const service = createSaveEditorService({
      libraryState: {
        getGameRecord: vi.fn(async (key: string) => ({
          exePath,
          engine: key === 'es3-tab-game' ? 'Unity' : 'Other',
          es3Password: key === 'es3-tab-game' ? 'wrong-pw' : undefined,
        })),
        setGameEs3Password: vi.fn(async () => {}),
      },
      saveFolderResolver: {
        resolveSaveFolder: vi.fn(async () => ({ path: saveDir, engine: 'other' })),
      },
      fsPromises: mem.promises,
      translationsDir: path.resolve('/tmp/yumeshelf-tab-trans'),
    });

    const tabRes = await service.loadSaveTab('tab-game', 'slot1.json', 'slot_save_1');
    expect(tabRes.tabId).toBe('slot_save_1');
    expect(tabRes.count).toBe(5_101);
    expect(tabRes.fields[0].value).toBe(25);

    // Warm hit does not re-read savePath
    const readsBefore = mem.readFile.mock.calls.filter(([p]) => path.resolve(String(p)) === savePath).length;
    await service.loadSaveTab('tab-game', 'slot1.json', 'slot_save_1');
    expect(mem.readFile.mock.calls.filter(([p]) => path.resolve(String(p)) === savePath).length).toBe(readsBefore);

    // evictCachedSave triggers fresh read on next loadSaveTab
    service.evictCachedSave?.('tab-game');
    await service.loadSaveTab('tab-game', 'slot1.json', 'slot_save_1');
    expect(mem.readFile.mock.calls.filter(([p]) => path.resolve(String(p)) === savePath).length).toBe(readsBefore + 1);

    // ES3 error wrapping on loadSaveTab matches loadSaveData
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      service.loadSaveTab('es3-tab-game', 'locked.es3', 'variables')
    ).rejects.toMatchObject({ code: 'ES3_KEY_INVALID' });
    errSpy.mockRestore();
  });
});
