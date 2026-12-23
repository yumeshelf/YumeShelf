import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import { describe, it } from 'node:test';
import {
  I18nError,
  InMemoryI18nFileSystem,
  LanguagePackManager,
  compareVersions,
  parseLanguageCode,
} from '../src/index.ts';
import type {
  ApplyLanguagePackUpdatesResult,
  I18nDirEntry,
  I18nLogger,
  II18nFileSystem,
  I18nWriteFileOptions,
  LanguageManifest,
  LanguageManifestFetchResult,
  LanguagePackManagerOptions,
  LanguagePackRequestOptions,
  LanguagePackUpdateCandidate,
  LanguagePackUpdateFailure,
  LanguageState,
  ManifestPack,
} from '../src/index.ts';

const BUILT_IN_DIR = '/app/locales';
const USER_DIR = '/user/locales';
const CACHE_FILE = '/user/cache/manifest.json';
const LOCAL_MANIFEST = '/repo/language-packs/manifest.json';
const LOCAL_PACKS_DIR = '/repo/language-packs/packs';
const MANIFEST_URL = 'https://raw.githubusercontent.com/yumeshelf/YumeShelf/main/language-packs/manifest.json';

const ENCODER = new TextEncoder();

function sha256HexSync(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function makeErrno(code: string, message?: string): Error & { code: string } {
  const err = new Error(message ?? code) as Error & { code: string };
  err.code = code;
  return err;
}

function createDeferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makePackJson(
  overrides: Record<string, unknown> = {},
  stringsOverrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    code: 'ja',
    bcp47: 'ja-JP',
    englishName: 'Japanese',
    nativeName: '日本語',
    packVersion: '1.0.0',
    minAppVersion: null,
    reviewedForAppVersion: '3.0.0',
    aliases: ['jp'],
    keywords: ['japanese'],
    strings: {
      title: 'YumeShelf',
      settings: 'Settings',
      lang: 'Language',
      welcome: 'Welcome',
      welcome_desc: 'Welcome desc',
      no_results: 'No results',
      placeholders: ['Search...'],
      ...stringsOverrides,
    },
    ...overrides,
  };
}

function makeManifestPack(
  overrides: Omit<Partial<ManifestPack>, 'code'> & { code: string; sha256: string }
): ManifestPack {
  return {
    bcp47: null,
    englishName: 'Japanese',
    nativeName: '日本語',
    packVersion: '1.0.0',
    minAppVersion: null,
    reviewedForAppVersion: '3.0.0',
    aliases: [],
    keywords: [],
    downloadUrl: `https://example.com/packs/${overrides.code}.json`,
    ...overrides,
    code: parseLanguageCode(overrides.code),
  };
}

function makeManifestJson(
  packs: readonly (ManifestPack | Record<string, unknown>)[]
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    generatedAt: '2026-01-01T00:00:00Z',
    packs,
  };
}

function createNetworkStub(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  if (msg.includes('Refused HTTPS to HTTP redirect downgrade')) {
    return false;
  }
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'ECONNRESET' || msg.includes('ECONNRESET');
}

function createSpyLogger(): {
  logger: I18nLogger;
  warns: Array<{ message: string; meta: Readonly<Record<string, unknown>> | undefined }>;
} {
  const warns: Array<{ message: string; meta: Readonly<Record<string, unknown>> | undefined }> = [];
  return {
    warns,
    logger: {
      warn(message, meta) {
        warns.push({ message, meta });
      },
    },
  };
}

function makeManager(
  fs: II18nFileSystem,
  overrides: Partial<LanguagePackManagerOptions> = {}
): LanguagePackManager {
  return new LanguagePackManager({
    appVersion: '3.0.0',
    builtInLocalesDir: BUILT_IN_DIR,
    userLocalesDir: USER_DIR,
    manifestCacheFile: CACHE_FILE,
    fs,
    downloadBytes: async () => {
      throw new Error('Unexpected downloadBytes call');
    },
    sha256Hex: sha256HexSync,
    isNetworkLikeError: createNetworkStub,
    ...overrides,
  });
}

async function seedBuiltInEn(fs: II18nFileSystem, extraStrings: Record<string, unknown> = {}): Promise<void> {
  await fs.writeFileAtomic(
    `${BUILT_IN_DIR}/en.json`,
    JSON.stringify(
      makePackJson(
        { code: 'en', bcp47: 'en-US', englishName: 'English', nativeName: 'English', aliases: [] },
        {
          title: 'YumeShelf EN',
          no_results: 'Nothing found',
          placeholders: ['Find games...'],
          ...extraStrings,
        }
      )
    ),
    { rootDir: BUILT_IN_DIR }
  );
}

describe('LanguagePackManager: buildLanguageState & isDev gating', () => {
  it('ignores localLanguagePacksDir when isDev is false and applies overlay once when isDev is true', async () => {
    const fs = new InMemoryI18nFileSystem();
    await seedBuiltInEn(fs);
    await fs.writeFileAtomic(
      `${USER_DIR}/ja.json`,
      JSON.stringify(
        makePackJson(
          { packVersion: '2.0.0' },
          {
            title: 'Downloaded Title',
            settings: 'Downloaded Settings',
            extra_from_downloaded: 'Kept',
            no_results: '',
          }
        )
      ),
      { rootDir: USER_DIR }
    );
    await fs.writeFileAtomic(
      `${LOCAL_PACKS_DIR}/ja.json`,
      JSON.stringify(
        makePackJson(
          { packVersion: '1.0.0' },
          { title: 'Local Overlay Title', welcome: 'Local Welcome', no_results: '' }
        )
      ),
      { rootDir: LOCAL_PACKS_DIR }
    );

    const prodMgr = makeManager(fs, {
      isDev: false,
      localLanguagePacksDir: LOCAL_PACKS_DIR,
    });
    const prodState = await prodMgr.buildLanguageState();
    assert.equal(prodState.locales.ja.title, 'Downloaded Title');
    assert.equal(prodState.locales.ja.settings, 'Downloaded Settings');
    assert.equal(prodState.locales.ja.extra_from_downloaded, 'Kept');
    assert.equal(prodState.locales.ja.no_results, 'Nothing found');

    const devMgr = makeManager(fs, {
      isDev: true,
      localLanguagePacksDir: LOCAL_PACKS_DIR,
    });
    const devState = await devMgr.buildLanguageState();
    assert.equal(devState.locales.ja.title, 'Local Overlay Title');
    assert.equal(devState.locales.ja.extra_from_downloaded, 'Kept');
    assert.equal(devState.locales.ja.welcome, 'Local Welcome');
    assert.equal(devState.locales.ja.no_results, 'Nothing found');
  });

  it('excludes downloaded packs that collide with built-in codes', async () => {
    const fs = new InMemoryI18nFileSystem();
    await seedBuiltInEn(fs);
    await fs.writeFileAtomic(
      `${BUILT_IN_DIR}/ja.json`,
      JSON.stringify(makePackJson({ code: 'ja' }, { title: 'Built-In JA' })),
      { rootDir: BUILT_IN_DIR }
    );
    await fs.writeFileAtomic(
      `${USER_DIR}/ja.json`,
      JSON.stringify(makePackJson({ code: 'ja', packVersion: '9.9.9' }, { title: 'Downloaded JA' })),
      { rootDir: USER_DIR }
    );

    const mgr = makeManager(fs);
    const state = await mgr.buildLanguageState();
    assert.equal(state.installed.length, 0);
    assert.equal(state.locales.ja.title, 'Built-In JA');
  });

  it('ignores localManifestFile when isDev is false and returns source remote', async () => {
    const fs = new InMemoryI18nFileSystem();
    const packBytes = ENCODER.encode(JSON.stringify(makePackJson()));
    const remoteManifest = makeManifestJson([
      makeManifestPack({ code: 'ja', sha256: sha256HexSync(packBytes), packVersion: '2.0.0' }),
    ]);
    const localManifest = makeManifestJson([
      makeManifestPack({ code: 'ja', sha256: sha256HexSync(packBytes), packVersion: '1.0.0' }),
    ]);
    await fs.writeFileAtomic(LOCAL_MANIFEST, JSON.stringify(localManifest), {
      rootDir: '/repo/language-packs',
    });

    const mgr = makeManager(fs, {
      isDev: false,
      localManifestFile: LOCAL_MANIFEST,
      downloadBytes: async () => ENCODER.encode(JSON.stringify(remoteManifest)),
    });
    const res = await mgr.fetchLanguageManifest();
    assert.equal(res.source, 'remote');
    assert.equal(res.manifest.packs[0].packVersion, '2.0.0');
  });

  it('installLanguagePack ignores localLanguagePacksDir when isDev is false', async () => {
    const fs = new InMemoryI18nFileSystem();
    await seedBuiltInEn(fs);
    const localBytes = ENCODER.encode(JSON.stringify(makePackJson({}, { title: 'Local' })));
    const remoteBytes = ENCODER.encode(JSON.stringify(makePackJson({}, { title: 'Remote' })));
    await fs.writeFileAtomic(`${LOCAL_PACKS_DIR}/ja.json`, localBytes, { rootDir: LOCAL_PACKS_DIR });

    const manifestBytes = ENCODER.encode(
      JSON.stringify(
        makeManifestJson([makeManifestPack({ code: 'ja', sha256: sha256HexSync(remoteBytes) })])
      )
    );
    const calls: string[] = [];
    const mgr = makeManager(fs, {
      isDev: false,
      localLanguagePacksDir: LOCAL_PACKS_DIR,
      downloadBytes: async (url) => {
        calls.push(url);
        return url === MANIFEST_URL ? manifestBytes : remoteBytes;
      },
    });
    const result = await mgr.installLanguagePack('ja');
    assert.equal(calls.length, 2);
    assert.equal(result.state.locales.ja.title, 'Remote');
  });

  it('isDev installLanguagePack falls through to downloadBytes on ENOENT and rethrows on EACCES', async () => {
    const fs = new InMemoryI18nFileSystem();
    await seedBuiltInEn(fs);
    const remoteBytes = ENCODER.encode(JSON.stringify(makePackJson({}, { title: 'Remote Fallback' })));
    const manifestBytes = ENCODER.encode(
      JSON.stringify(
        makeManifestJson([makeManifestPack({ code: 'ja', sha256: sha256HexSync(remoteBytes) })])
      )
    );

    const callsEnoent: string[] = [];
    const mgrEnoent = makeManager(fs, {
      isDev: true,
      localLanguagePacksDir: LOCAL_PACKS_DIR,
      downloadBytes: async (url) => {
        callsEnoent.push(url);
        return url === MANIFEST_URL ? manifestBytes : remoteBytes;
      },
    });
    const res = await mgrEnoent.installLanguagePack('ja');
    assert.equal(callsEnoent.length, 2);
    assert.equal(res.state.locales.ja.title, 'Remote Fallback');

    // Non-ENOENT (EACCES) must rethrow without calling downloadBytes for pack
    const eaccesFs: II18nFileSystem = {
      readdir: (d) => fs.readdir(d),
      readFile: (p) => fs.readFile(p),
      readFileBytes: async (p) => {
        if (p === `${LOCAL_PACKS_DIR}/ja.json`) {
          throw makeErrno('EACCES', 'Permission denied');
        }
        return fs.readFileBytes(p);
      },
      writeFileAtomic: (p, d, o) => fs.writeFileAtomic(p, d, o),
      exists: (p) => fs.exists(p),
      mkdir: (d, o) => fs.mkdir(d, o),
    };
    let packDownloadCalls = 0;
    const mgrEacces = makeManager(eaccesFs, {
      isDev: true,
      localLanguagePacksDir: LOCAL_PACKS_DIR,
      downloadBytes: async (url) => {
        if (url === MANIFEST_URL) return manifestBytes;
        packDownloadCalls++;
        return remoteBytes;
      },
    });
    await assert.rejects(
      () => mgrEacces.installLanguagePack('ja'),
      (err: unknown) => (err as { code?: string })?.code === 'EACCES'
    );
    assert.equal(packDownloadCalls, 0);
  });
});

describe('LanguagePackManager: security, validation & round-trip hygiene', () => {
  it('rejects path-traversal and prototype-key codes across install, manifest, and pack payloads', async () => {
    const fs = new InMemoryI18nFileSystem();
    const mgr = makeManager(fs);

    await assert.rejects(
      () => mgr.installLanguagePack('../evil'),
      (err: unknown) => err instanceof I18nError && err.code === 'INVALID_LANGUAGE_CODE'
    );

    const dummySha = 'a'.repeat(64);
    for (const badCode of ['../evil', '__proto__', 'constructor']) {
      const badManifest = JSON.stringify({
        schemaVersion: 1,
        packs: [
          {
            code: badCode,
            englishName: 'Bad',
            nativeName: 'Bad',
            downloadUrl: 'https://example.com/bad.json',
            sha256: dummySha,
          },
        ],
      });
      const manifestMgr = makeManager(fs, {
        downloadBytes: async () => ENCODER.encode(badManifest),
      });
      await assert.rejects(
        () => manifestMgr.fetchLanguageManifest(),
        (err: unknown) => err instanceof I18nError && err.code === 'INVALID_MANIFEST'
      );

      const badPackBytes = ENCODER.encode(JSON.stringify(makePackJson({ code: badCode })));
      const manifestBytes = ENCODER.encode(
        JSON.stringify(
          makeManifestJson([makeManifestPack({ code: 'ja', sha256: sha256HexSync(badPackBytes) })])
        )
      );
      const packMgr = makeManager(fs, {
        downloadBytes: async (url) => (url === MANIFEST_URL ? manifestBytes : badPackBytes),
      });
      await assert.rejects(
        () => packMgr.installLanguagePack('ja'),
        (err: unknown) => err instanceof I18nError && err.code === 'INVALID_PACK_PAYLOAD'
      );
    }

    // Prototype keys in JSON.parse pack strings are stripped on load
    const rawMaliciousPack =
      '{"code":"fr","englishName":"French","nativeName":"Français","strings":{"__proto__":{"polluted":true},"constructor":"bad","prototype":"bad","title":"T","settings":"S","lang":"L","welcome":"W","welcome_desc":"D","placeholders":["P"]}}';
    await fs.writeFileAtomic(`${USER_DIR}/fr.json`, rawMaliciousPack, { rootDir: USER_DIR });
    const state = await mgr.buildLanguageState();
    assert.equal(Object.hasOwn(state.locales.fr, '__proto__'), false);
    assert.equal(Object.hasOwn(state.locales.fr, 'constructor'), false);
    assert.equal(Object.hasOwn(state.locales.fr, 'prototype'), false);
    assert.equal('polluted' in state.locales.fr, false);
  });

  it('validates maxManifestBytes and maxPackBytes in constructor and enforces custom and default ceilings', async () => {
    const fs = new InMemoryI18nFileSystem();
    for (const invalidCeiling of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => makeManager(fs, { maxManifestBytes: invalidCeiling }), RangeError);
      assert.throws(() => makeManager(fs, { maxPackBytes: invalidCeiling }), RangeError);
    }

    const validCache = JSON.stringify(
      makeManifestJson([makeManifestPack({ code: 'ja', sha256: 'b'.repeat(64) })])
    );
    await fs.writeFileAtomic(CACHE_FILE, validCache, { rootDir: '/user/cache' });

    // Custom 64-byte valid vs 65-byte rejected (no cache fallback)
    const validManifestJson = '{"schemaVersion":1,"packs":[]}';
    const exact64 = ENCODER.encode(
      ' '.repeat(64 - validManifestJson.length) + validManifestJson
    );
    assert.equal(exact64.byteLength, 64);
    const mgr64Ok = makeManager(fs, {
      maxManifestBytes: 64,
      downloadBytes: async () => exact64,
    });
    const okRes = await mgr64Ok.fetchLanguageManifest();
    assert.equal(okRes.source, 'remote');

    const over65 = new Uint8Array(65).fill(0x20);
    const mgr65Fail = makeManager(fs, {
      maxManifestBytes: 64,
      downloadBytes: async () => over65,
    });
    await assert.rejects(
      () => mgr65Fail.fetchLanguageManifest(),
      (err: unknown) => err instanceof I18nError && err.code === 'INVALID_MANIFEST'
    );

    // Default 2 MiB + 1 manifest rejection (no cache fallback)
    const manifestOver = new Uint8Array(2 * 1024 * 1024 + 1).fill(0x20);
    const mgrDefaultManifest = makeManager(fs, {
      downloadBytes: async () => manifestOver,
    });
    await assert.rejects(
      () => mgrDefaultManifest.fetchLanguageManifest(),
      (err: unknown) => err instanceof I18nError && err.code === 'INVALID_MANIFEST'
    );

    // Custom 64-byte pack valid check & 65-byte pack rejection, plus default 4 MiB + 1 rejection
    const packOver65 = new Uint8Array(65).fill(0x20);
    const manifestForPack65 = ENCODER.encode(
      JSON.stringify(
        makeManifestJson([makeManifestPack({ code: 'ja', sha256: sha256HexSync(packOver65) })])
      )
    );
    const mgrPack65 = makeManager(fs, {
      maxPackBytes: 64,
      downloadBytes: async (url) => (url === MANIFEST_URL ? manifestForPack65 : packOver65),
    });
    await assert.rejects(
      () => mgrPack65.installLanguagePack('ja'),
      (err: unknown) => err instanceof I18nError && err.code === 'INVALID_PACK_PAYLOAD'
    );

    const packOverDefault = new Uint8Array(4 * 1024 * 1024 + 1).fill(0x20);
    const manifestForPackDefault = ENCODER.encode(
      JSON.stringify(
        makeManifestJson([
          makeManifestPack({ code: 'ja', sha256: sha256HexSync(packOverDefault) }),
        ])
      )
    );
    const mgrPackDefault = makeManager(fs, {
      downloadBytes: async (url) =>
        url === MANIFEST_URL ? manifestForPackDefault : packOverDefault,
    });
    await assert.rejects(
      () => mgrPackDefault.installLanguagePack('ja'),
      (err: unknown) => err instanceof I18nError && err.code === 'INVALID_PACK_PAYLOAD'
    );
  });

  it('rejects UTF-16 BOMs, null bytes, and invalid UTF-8 without cache fallback or TypeError wrapping', async () => {
    const fs = new InMemoryI18nFileSystem();
    const validCache = JSON.stringify(
      makeManifestJson([makeManifestPack({ code: 'ja', sha256: 'c'.repeat(64) })])
    );
    await fs.writeFileAtomic(CACHE_FILE, validCache, { rootDir: '/user/cache' });

    const badPayloads = [
      new Uint8Array([0xff, 0xfe]),
      new Uint8Array([0xfe, 0xff]),
      new Uint8Array([0x7b, 0x00, 0x7d]),
      new Uint8Array([0xc3, 0x28]),
    ];

    for (const payload of badPayloads) {
      const manifestMgr = makeManager(fs, {
        downloadBytes: async () => payload,
      });
      await assert.rejects(
        () => manifestMgr.fetchLanguageManifest(),
        (err: unknown) => err instanceof I18nError && err.code === 'INVALID_MANIFEST'
      );

      const manifestBytes = ENCODER.encode(
        JSON.stringify(
          makeManifestJson([makeManifestPack({ code: 'ja', sha256: sha256HexSync(payload) })])
        )
      );
      const packMgr = makeManager(fs, {
        downloadBytes: async (url) => (url === MANIFEST_URL ? manifestBytes : payload),
      });
      await assert.rejects(
        () => packMgr.installLanguagePack('ja'),
        (err: unknown) => err instanceof I18nError && err.code === 'INVALID_PACK_PAYLOAD'
      );
    }
  });

  it('rejects invalid JSON, invalid sha256, non-HTTPS, and credentialed URLs without echoing credentials', async () => {
    const fs = new InMemoryI18nFileSystem();
    const validCache = JSON.stringify(
      makeManifestJson([makeManifestPack({ code: 'ja', sha256: 'd'.repeat(64) })])
    );
    await fs.writeFileAtomic(CACHE_FILE, validCache, { rootDir: '/user/cache' });

    const badCases: Array<{ payload: string; checkNoCreds?: boolean }> = [
      { payload: '{not-json' },
      {
        payload: JSON.stringify(
          makeManifestJson([makeManifestPack({ code: 'ja', sha256: 'not-hex' })])
        ),
      },
      {
        payload: JSON.stringify(
          makeManifestJson([
            makeManifestPack({
              code: 'ja',
              sha256: 'a'.repeat(64),
              downloadUrl: 'http://example.com/ja.json',
            }),
          ])
        ),
      },
      {
        payload: JSON.stringify(
          makeManifestJson([
            makeManifestPack({
              code: 'ja',
              sha256: 'a'.repeat(64),
              downloadUrl: 'https://user:pass@example.com/ja.json',
            }),
          ])
        ),
        checkNoCreds: true,
      },
      {
        payload: JSON.stringify(
          makeManifestJson([
            makeManifestPack({
              code: 'ja',
              sha256: 'a'.repeat(64),
              downloadUrl: 'https://user@example.com/ja.json',
            }),
          ])
        ),
        checkNoCreds: true,
      },
      {
        payload: JSON.stringify(
          makeManifestJson([
            makeManifestPack({
              code: 'ja',
              sha256: 'a'.repeat(64),
              downloadUrl: 'https://:pass@example.com/ja.json',
            }),
          ])
        ),
        checkNoCreds: true,
      },
    ];

    for (const tc of badCases) {
      const mgr = makeManager(fs, {
        downloadBytes: async () => ENCODER.encode(tc.payload),
      });
      await assert.rejects(
        () => mgr.fetchLanguageManifest(),
        (err: unknown) => {
          assert.ok(err instanceof I18nError);
          assert.equal(err.code, 'INVALID_MANIFEST');
          if (tc.checkNoCreds) {
            assert.equal(err.message.includes('user'), false);
            assert.equal(err.message.includes('pass'), false);
          }
          return true;
        }
      );
    }
  });

  it('falls back to cache on ECONNRESET and refuses cache fallback on redirect downgrade', async () => {
    const fs = new InMemoryI18nFileSystem();
    const validCache = JSON.stringify(
      makeManifestJson([makeManifestPack({ code: 'ja', sha256: 'e'.repeat(64) })])
    );
    await fs.writeFileAtomic(CACHE_FILE, validCache, { rootDir: '/user/cache' });

    const offlineMgr = makeManager(fs, {
      downloadBytes: async () => {
        throw makeErrno('ECONNRESET', 'socket reset');
      },
    });
    const cachedRes = await offlineMgr.fetchLanguageManifest();
    assert.equal(cachedRes.source, 'cache');
    assert.equal(cachedRes.offline, true);

    const downgradeMgr = makeManager(fs, {
      downloadBytes: async () => {
        throw new Error('Refused HTTPS to HTTP redirect downgrade to http://example.com');
      },
    });
    await assert.rejects(
      () => downgradeMgr.fetchLanguageManifest(),
      (err: unknown) =>
        err instanceof I18nError && err.code === 'NETWORK_ERROR' && err.offline === false
    );
  });

  it('rejects SHA-256 mismatch without mutating userLocalesDir and accepts uppercase hex digest', async () => {
    const fs = new InMemoryI18nFileSystem();
    await seedBuiltInEn(fs);
    const packBytes = ENCODER.encode(JSON.stringify(makePackJson()));
    const validSha = sha256HexSync(packBytes);
    const wrongSha = 'f'.repeat(64);

    const mismatchManifest = ENCODER.encode(
      JSON.stringify(makeManifestJson([makeManifestPack({ code: 'ja', sha256: wrongSha })]))
    );
    const mismatchMgr = makeManager(fs, {
      downloadBytes: async (url) => (url === MANIFEST_URL ? mismatchManifest : packBytes),
    });
    await assert.rejects(
      () => mismatchMgr.installLanguagePack('ja'),
      (err: unknown) => err instanceof I18nError && err.code === 'CHECKSUM_MISMATCH'
    );
    assert.equal(await fs.exists(`${USER_DIR}/ja.json`), false);

    const upperManifest = ENCODER.encode(
      JSON.stringify(makeManifestJson([makeManifestPack({ code: 'ja', sha256: validSha })]))
    );
    const upperMgr = makeManager(fs, {
      downloadBytes: async (url) => (url === MANIFEST_URL ? upperManifest : packBytes),
      sha256Hex: (bytes) => sha256HexSync(bytes).toUpperCase(),
    });
    const res = await upperMgr.installLanguagePack('ja');
    assert.equal(res.installedCode, 'ja');
    assert.equal(await fs.exists(`${USER_DIR}/ja.json`), true);
  });

  it('strips prototype keys in persisted manifestCacheFile round-trip', async () => {
    const fs = new InMemoryI18nFileSystem();
    const rawManifest = `{"__proto__":{"polluted":true},"constructor":"bad","prototype":"bad","schemaVersion":1,"packs":[{"__proto__":{"polluted":true},"constructor":"bad","prototype":"bad","code":"ja","englishName":"Japanese","nativeName":"日本語","downloadUrl":"https://example.com/ja.json","sha256":"${'a'.repeat(64)}"}]}`;
    const mgr = makeManager(fs, {
      downloadBytes: async () => ENCODER.encode(rawManifest),
    });
    await mgr.fetchLanguageManifest();

    const cached = JSON.parse(await fs.readFile(CACHE_FILE)) as { packs: Record<string, unknown>[] };
    assert.equal(Array.isArray(cached.packs) && cached.packs.length >= 1, true);
    for (const target of [cached as unknown as Record<string, unknown>, ...cached.packs]) {
      assert.equal(Object.hasOwn(target, '__proto__'), false);
      assert.equal(Object.hasOwn(target, 'constructor'), false);
      assert.equal(Object.hasOwn(target, 'prototype'), false);
      assert.equal('polluted' in target, false);
    }
  });

  it('strips prototype keys and preserves safe unknown metadata in persisted pack JSON', async () => {
    const fs = new InMemoryI18nFileSystem();
    await seedBuiltInEn(fs);
    const rawPack =
      '{"__proto__":{"polluted":true},"constructor":"bad","prototype":"bad","code":"ja","englishName":"Japanese","nativeName":"日本語","translator":"alice","strings":{"__proto__":{"polluted":true},"constructor":"bad","prototype":"bad","title":"T","settings":"S","lang":"L","welcome":"W","welcome_desc":"D","placeholders":["P"]}}';
    const packBytes = ENCODER.encode(rawPack);
    const manifestBytes = ENCODER.encode(
      JSON.stringify(
        makeManifestJson([makeManifestPack({ code: 'ja', sha256: sha256HexSync(packBytes) })])
      )
    );
    const mgr = makeManager(fs, {
      downloadBytes: async (url) => (url === MANIFEST_URL ? manifestBytes : packBytes),
    });
    await mgr.installLanguagePack('ja');

    const persisted = JSON.parse(await fs.readFile(`${USER_DIR}/ja.json`)) as Record<
      string,
      unknown
    > & { strings: Record<string, unknown> };
    assert.equal(persisted.translator, 'alice');
    for (const key of ['__proto__', 'constructor', 'prototype'] as const) {
      assert.equal(Object.hasOwn(persisted, key), false);
      assert.equal(Object.hasOwn(persisted.strings, key), false);
    }
    assert.equal('polluted' in ({} as Record<string, unknown>), false);
  });

  it('rejects downloaded pack when pack.code does not match requestedCode', async () => {
    const fs = new InMemoryI18nFileSystem();
    await seedBuiltInEn(fs);
    const frBytes = ENCODER.encode(JSON.stringify(makePackJson({ code: 'fr' })));
    const manifestBytes = ENCODER.encode(
      JSON.stringify(
        makeManifestJson([makeManifestPack({ code: 'ja', sha256: sha256HexSync(frBytes) })])
      )
    );
    const mgr = makeManager(fs, {
      downloadBytes: async (url) => (url === MANIFEST_URL ? manifestBytes : frBytes),
    });
    await assert.rejects(
      () => mgr.installLanguagePack('ja'),
      (err: unknown) => err instanceof I18nError && err.code === 'INVALID_PACK_PAYLOAD'
    );
    assert.equal(await fs.exists(`${USER_DIR}/ja.json`), false);
  });

  it('enforces all LOCALE_REQUIRED_STRING_KEYS with path-free errors and structured warn metadata', async () => {
    const requiredKeys = [
      'title',
      'settings',
      'lang',
      'welcome',
      'welcome_desc',
      'placeholders',
    ] as const;

    const cases: Array<{ label: string; expectedKey: string; mutate: (s: Record<string, unknown>) => void }> = [
      ...requiredKeys.map((key) => ({
        label: `missing ${key}`,
        expectedKey: key,
        mutate: (s: Record<string, unknown>) => {
          delete s[key];
        },
      })),
      {
        label: 'whitespace-only title',
        expectedKey: 'title',
        mutate: (s: Record<string, unknown>) => {
          s.title = '   ';
        },
      },
      {
        label: 'empty placeholders array',
        expectedKey: 'placeholders',
        mutate: (s: Record<string, unknown>) => {
          s.placeholders = [];
        },
      },
    ];

    for (const tc of cases) {
      const fs = new InMemoryI18nFileSystem();
      await seedBuiltInEn(fs);
      const pack = makePackJson();
      tc.mutate(pack.strings as Record<string, unknown>);
      const packBytes = ENCODER.encode(JSON.stringify(pack));
      const manifestBytes = ENCODER.encode(
        JSON.stringify(
          makeManifestJson([makeManifestPack({ code: 'ja', sha256: sha256HexSync(packBytes) })])
        )
      );
      const mgr = makeManager(fs, {
        downloadBytes: async (url) => (url === MANIFEST_URL ? manifestBytes : packBytes),
      });
      await assert.rejects(
        () => mgr.installLanguagePack('ja'),
        (err: unknown) => {
          assert.ok(err instanceof I18nError, tc.label);
          assert.equal(err.code, 'INVALID_PACK_PAYLOAD', tc.label);
          assert.equal(err.message.includes(tc.expectedKey), true, tc.label);
          assert.equal(err.message.includes(USER_DIR), false, tc.label);
          return true;
        }
      );
      assert.equal(await fs.exists(`${USER_DIR}/ja.json`), false);
    }

    // buildLanguageState skips placeholders: [] and logs structured metadata
    const fs = new InMemoryI18nFileSystem();
    await seedBuiltInEn(fs);
    const jaPath = `${USER_DIR}/ja.json`;
    await fs.writeFileAtomic(jaPath, JSON.stringify(makePackJson({}, { placeholders: [] })), {
      rootDir: USER_DIR,
    });
    const spy = createSpyLogger();
    const mgr = makeManager(fs, { logger: spy.logger });
    const state = await mgr.buildLanguageState();
    assert.equal('ja' in state.locales, false);
    assert.equal(spy.warns.length, 1);
    assert.equal(spy.warns[0].message, 'Skipping invalid locale file');
    assert.equal(spy.warns[0].meta?.file, jaPath);
    assert.equal(spy.warns[0].meta?.code, 'INVALID_PACK_PAYLOAD');
    assert.ok(spy.warns[0].meta?.error instanceof I18nError);
    assert.equal((spy.warns[0].meta?.error as I18nError).code, 'INVALID_PACK_PAYLOAD');
  });
});

describe('LanguagePackManager: partial-batch updates, cache write isolation & warning parity', () => {
  it('continues partial-batch applyLanguagePackUpdates after CHECKSUM_MISMATCH and unexpected EACCES, and isolates throwing logger', async () => {
    const fs = new InMemoryI18nFileSystem();
    await seedBuiltInEn(fs);
    const deBytes = ENCODER.encode(JSON.stringify(makePackJson({ code: 'de', englishName: 'German', nativeName: 'Deutsch' })));
    const frBytes = ENCODER.encode(JSON.stringify(makePackJson({ code: 'fr', englishName: 'French', nativeName: 'Français' })));
    const esBytes = ENCODER.encode(JSON.stringify(makePackJson({ code: 'es', englishName: 'Spanish', nativeName: 'Español' })));

    const candidates: LanguagePackUpdateCandidate[] = [
      {
        summary: {
          code: parseLanguageCode('de'),
          englishName: 'German',
          nativeName: 'Deutsch',
          currentPackVersion: '1.0.0',
          nextPackVersion: '2.0.0',
          minAppVersion: null,
          reviewedForAppVersion: '3.0.0',
        },
        manifestEntry: makeManifestPack({ code: 'de', sha256: '0'.repeat(64) }),
      },
      {
        summary: {
          code: parseLanguageCode('fr'),
          englishName: 'French',
          nativeName: 'Français',
          currentPackVersion: '1.0.0',
          nextPackVersion: '2.0.0',
          minAppVersion: null,
          reviewedForAppVersion: '3.0.0',
        },
        manifestEntry: makeManifestPack({ code: 'fr', sha256: sha256HexSync(frBytes) }),
      },
      {
        summary: {
          code: parseLanguageCode('es'),
          englishName: 'Spanish',
          nativeName: 'Español',
          currentPackVersion: '1.0.0',
          nextPackVersion: '2.0.0',
          minAppVersion: null,
          reviewedForAppVersion: '3.0.0',
        },
        manifestEntry: makeManifestPack({ code: 'es', sha256: sha256HexSync(esBytes) }),
      },
    ];

    const wrappedFs: II18nFileSystem = {
      readdir: (d) => fs.readdir(d),
      readFile: (p) => fs.readFile(p),
      readFileBytes: (p) => fs.readFileBytes(p),
      exists: (p) => fs.exists(p),
      mkdir: (d, o) => fs.mkdir(d, o),
      writeFileAtomic: async (p, d, o) => {
        if (p.endsWith('/fr.json')) {
          throw makeErrno('EACCES', 'Permission denied /network/offline/fr.json');
        }
        return fs.writeFileAtomic(p, d, o);
      },
    };

    const spy = createSpyLogger();
    const mgr = makeManager(wrappedFs, {
      logger: spy.logger,
      downloadBytes: async (url) => {
        if (url.endsWith('/de.json')) return deBytes;
        if (url.endsWith('/fr.json')) return frBytes;
        return esBytes;
      },
    });
    const res = await mgr.applyLanguagePackUpdates(candidates);
    assert.deepEqual(res.installed.map((x) => x.code), ['es']);
    assert.equal(res.failed.length, 2);
    assert.equal(res.failed[0].code, 'CHECKSUM_MISMATCH');
    assert.equal(res.failed[1].code, 'NETWORK_ERROR');
    assert.equal(res.failed[1].offline, false);
    assert.ok(res.state !== null);
    assert.equal(spy.warns.length, 1);
    assert.equal(spy.warns[0].message, 'Unexpected error applying language pack update');
    assert.equal(spy.warns[0].meta?.code, 'fr');
    assert.equal(spy.warns[0].meta?.errCode, 'EACCES');
    assert.ok(spy.warns[0].meta?.error instanceof Error);

    // Throwing logger must not crash applyLanguagePackUpdates
    const throwingLoggerMgr = makeManager(wrappedFs, {
      logger: {
        warn() {
          throw new Error('logger boom');
        },
      },
      downloadBytes: async (url) => {
        if (url.endsWith('/de.json')) return deBytes;
        if (url.endsWith('/fr.json')) return frBytes;
        return esBytes;
      },
    });
    const res2 = await throwingLoggerMgr.applyLanguagePackUpdates(candidates);
    assert.deepEqual(res2.installed.map((x) => x.code), ['es']);
    assert.equal(res2.failed.length, 2);
    assert.ok(res2.state !== null);
  });

  it('isolates post-download manifestCacheFile write failures and normalizes bare filename rootDir to "."', async () => {
    const fs = new InMemoryI18nFileSystem();
    const initialCache = '{"schemaVersion":1,"packs":[{"code":"ja","englishName":"Japanese","nativeName":"日本語","downloadUrl":"https://example.com/ja.json","sha256":"' + 'a'.repeat(64) + '"}]}';
    await fs.writeFileAtomic(CACHE_FILE, initialCache, { rootDir: '/user/cache' });

    const remoteManifest = JSON.stringify(
      makeManifestJson([makeManifestPack({ code: 'ja', sha256: 'b'.repeat(64) })])
    );

    const failingCacheFs: II18nFileSystem = {
      readdir: (d) => fs.readdir(d),
      readFile: (p) => fs.readFile(p),
      readFileBytes: (p) => fs.readFileBytes(p),
      exists: (p) => fs.exists(p),
      mkdir: (d, o) => fs.mkdir(d, o),
      writeFileAtomic: async (p, d, o) => {
        if (p === CACHE_FILE) {
          throw makeErrno('ENOSPC', 'No space left on /network/offline/cache');
        }
        return fs.writeFileAtomic(p, d, o);
      },
    };
    const mgr = makeManager(failingCacheFs, {
      downloadBytes: async () => ENCODER.encode(remoteManifest),
    });
    await assert.rejects(
      () => mgr.fetchLanguageManifest(),
      (err: unknown) => (err as { code?: string })?.code === 'ENOSPC'
    );
    assert.equal(await fs.readFile(CACHE_FILE), initialCache);

    // Bare-filename normalization -> { rootDir: '.' }
    const observedWriteOptions: Array<I18nWriteFileOptions | undefined> = [];
    const bareFs: II18nFileSystem = {
      readdir: (d) => fs.readdir(d),
      readFile: (p) => fs.readFile(p),
      readFileBytes: (p) => fs.readFileBytes(p),
      exists: (p) => fs.exists(p),
      mkdir: (d, o) => fs.mkdir(d, o),
      writeFileAtomic: async (p, d, o) => {
        observedWriteOptions.push(o);
        return fs.writeFileAtomic(p, d, o);
      },
    };
    const bareMgr = makeManager(bareFs, {
      manifestCacheFile: 'manifest.json',
      downloadBytes: async () => ENCODER.encode(remoteManifest),
    });
    await bareMgr.fetchLanguageManifest();
    assert.equal(observedWriteOptions.length, 1);
    assert.equal(observedWriteOptions[0]?.rootDir, '.');
  });

  it('matches warning diagnostic parity for corrupt payloads and non-ENOENT readdir/readFile failures', async () => {
    // (a) buildLanguageState: corrupt file + readdir EACCES/ENOENT + per-file readFile EACCES/ENOENT
    const fs = new InMemoryI18nFileSystem();
    await seedBuiltInEn(fs);
    await fs.writeFileAtomic(`${USER_DIR}/corrupt.json`, '{bad-json', { rootDir: USER_DIR });
    await fs.writeFileAtomic(`${USER_DIR}/fr.json`, JSON.stringify(makePackJson({ code: 'fr', englishName: 'French', nativeName: 'Français' })), { rootDir: USER_DIR });

    const spyCorrupt = createSpyLogger();
    const corruptState = await makeManager(fs, { logger: spyCorrupt.logger }).buildLanguageState();
    assert.ok('fr' in corruptState.locales);
    assert.equal(spyCorrupt.warns.length, 1);
    assert.equal(spyCorrupt.warns[0].message, 'Skipping invalid locale file');

    // readdir EACCES warns; ENOENT stays silent
    const spyReaddirErr = createSpyLogger();
    const readdirErrFs: II18nFileSystem = {
      readdir: async (d) => {
        if (d === USER_DIR) throw makeErrno('EACCES', 'denied');
        return fs.readdir(d);
      },
      readFile: (p) => fs.readFile(p),
      readFileBytes: (p) => fs.readFileBytes(p),
      writeFileAtomic: (p, d, o) => fs.writeFileAtomic(p, d, o),
      exists: (p) => fs.exists(p),
      mkdir: (d, o) => fs.mkdir(d, o),
    };
    await makeManager(readdirErrFs, { logger: spyReaddirErr.logger }).buildLanguageState();
    assert.equal(spyReaddirErr.warns.length, 1);
    assert.equal(spyReaddirErr.warns[0].meta?.dir, USER_DIR);
    assert.equal(spyReaddirErr.warns[0].meta?.code, 'EACCES');

    const spyReaddirEnoent = createSpyLogger();
    await makeManager(fs, {
      userLocalesDir: '/does/not/exist',
      logger: spyReaddirEnoent.logger,
    }).buildLanguageState();
    assert.equal(spyReaddirEnoent.warns.length, 0);

    // per-file readFile EACCES warns while en.json still loads; ENOENT is silent
    const entries: I18nDirEntry[] = [
      { name: 'en.json', isFile: () => true },
      { name: 'ja.json', isFile: () => true },
    ];
    const jaPath = `${BUILT_IN_DIR}/ja.json`;
    for (const errCode of ['EACCES', 'ENOENT'] as const) {
      const spyPerFile = createSpyLogger();
      const perFileFs: II18nFileSystem = {
        readdir: async (d) => (d === BUILT_IN_DIR ? entries : []),
        readFile: async (p) => {
          if (p === jaPath) throw makeErrno(errCode, errCode);
          return fs.readFile(p);
        },
        readFileBytes: (p) => fs.readFileBytes(p),
        writeFileAtomic: (p, d, o) => fs.writeFileAtomic(p, d, o),
        exists: (p) => fs.exists(p),
        mkdir: (d, o) => fs.mkdir(d, o),
      };
      const st = await makeManager(perFileFs, { logger: spyPerFile.logger }).buildLanguageState();
      assert.ok('en' in st.locales);
      if (errCode === 'EACCES') {
        assert.equal(spyPerFile.warns.length, 1);
        assert.equal(spyPerFile.warns[0].message, 'Skipping invalid locale file');
        assert.equal(spyPerFile.warns[0].meta?.file, jaPath);
        assert.equal(spyPerFile.warns[0].meta?.code, 'EACCES');
        assert.ok(spyPerFile.warns[0].meta?.error instanceof Error);
      } else {
        assert.equal(spyPerFile.warns.length, 0);
      }
    }

    // (b) cached manifest: corrupt + EACCES vs ENOENT
    await fs.writeFileAtomic(CACHE_FILE, '{corrupt', { rootDir: '/user/cache' });
    const spyCacheCorrupt = createSpyLogger();
    await assert.rejects(
      () =>
        makeManager(fs, {
          logger: spyCacheCorrupt.logger,
          downloadBytes: async () => {
            throw makeErrno('ECONNRESET');
          },
        }).fetchLanguageManifest(),
      (err: unknown) => err instanceof I18nError && err.code === 'NETWORK_ERROR' && err.offline === true
    );
    assert.equal(spyCacheCorrupt.warns.length, 1);

    for (const errCode of ['EACCES', 'ENOENT'] as const) {
      const spyCache = createSpyLogger();
      const cacheFs: II18nFileSystem = {
        readdir: (d) => fs.readdir(d),
        readFile: async (p) => {
          if (p === CACHE_FILE) throw makeErrno(errCode, errCode);
          return fs.readFile(p);
        },
        readFileBytes: (p) => fs.readFileBytes(p),
        writeFileAtomic: (p, d, o) => fs.writeFileAtomic(p, d, o),
        exists: (p) => fs.exists(p),
        mkdir: (d, o) => fs.mkdir(d, o),
      };
      await assert.rejects(
        () =>
          makeManager(cacheFs, {
            logger: spyCache.logger,
            downloadBytes: async () => {
              throw makeErrno('ECONNRESET');
            },
          }).fetchLanguageManifest(),
        (err: unknown) => err instanceof I18nError && err.code === 'NETWORK_ERROR' && err.offline === true
      );
      if (errCode === 'EACCES') {
        assert.equal(spyCache.warns.length, 1);
        assert.equal(spyCache.warns[0].meta?.file, CACHE_FILE);
        assert.equal(spyCache.warns[0].meta?.code, 'EACCES');
      } else {
        assert.equal(spyCache.warns.length, 0);
      }
    }

    // (c) local dev manifest: corrupt + EACCES vs ENOENT
    const validRemote = JSON.stringify(makeManifestJson([]));
    await fs.writeFileAtomic(LOCAL_MANIFEST, '{corrupt', { rootDir: '/repo/language-packs' });
    const spyLocalCorrupt = createSpyLogger();
    const resLocalCorrupt = await makeManager(fs, {
      isDev: true,
      localManifestFile: LOCAL_MANIFEST,
      logger: spyLocalCorrupt.logger,
      downloadBytes: async () => ENCODER.encode(validRemote),
    }).fetchLanguageManifest();
    assert.equal(resLocalCorrupt.source, 'remote');
    assert.equal(spyLocalCorrupt.warns.length, 1);

    for (const errCode of ['EACCES', 'ENOENT'] as const) {
      const spyLocal = createSpyLogger();
      const localFs: II18nFileSystem = {
        readdir: (d) => fs.readdir(d),
        readFile: async (p) => {
          if (p === LOCAL_MANIFEST) throw makeErrno(errCode, errCode);
          return fs.readFile(p);
        },
        readFileBytes: (p) => fs.readFileBytes(p),
        writeFileAtomic: (p, d, o) => fs.writeFileAtomic(p, d, o),
        exists: (p) => fs.exists(p),
        mkdir: (d, o) => fs.mkdir(d, o),
      };
      const res = await makeManager(localFs, {
        isDev: true,
        localManifestFile: LOCAL_MANIFEST,
        logger: spyLocal.logger,
        downloadBytes: async () => ENCODER.encode(validRemote),
      }).fetchLanguageManifest();
      assert.equal(res.source, 'remote');
      if (errCode === 'EACCES') {
        assert.equal(spyLocal.warns.length, 1);
        assert.equal(spyLocal.warns[0].meta?.file, LOCAL_MANIFEST);
        assert.equal(spyLocal.warns[0].meta?.code, 'EACCES');
      } else {
        assert.equal(spyLocal.warns.length, 0);
      }
    }
  });
});

describe('compareVersions, minAppVersion gates & update candidates', () => {
  it('handles semantic/numeric comparisons and pre-parse guards', () => {
    assert.equal(compareVersions('1.3', '1.3.0'), 0);
    assert.ok(compareVersions('3.0.0', '3.5.0') < 0);
    assert.ok(compareVersions('3.5.0', '3.0.0') > 0);
    assert.equal(compareVersions('1'.repeat(65), '0'), 0);
    assert.equal(compareVersions(`${'1.'.repeat(16)}1`, '0'), 0);
    assert.equal(compareVersions(null, undefined), 0);
    assert.equal(compareVersions(undefined, '0.0.0'), 0);
  });

  it('enforces dual MIN_APP_VERSION_UNMET gates and custom compareVersions seam', async () => {
    const fs = new InMemoryI18nFileSystem();
    await seedBuiltInEn(fs);

    // (i) manifest-level entry.minAppVersion gate -> 0 pack downloads
    const manifestGate = ENCODER.encode(
      JSON.stringify(
        makeManifestJson([
          makeManifestPack({ code: 'ja', sha256: 'a'.repeat(64), minAppVersion: '3.5.0' }),
        ])
      )
    );
    let packDownloadCalls = 0;
    const mgrManifestGate = makeManager(fs, {
      appVersion: '3.0.0',
      downloadBytes: async (url) => {
        if (url === MANIFEST_URL) return manifestGate;
        packDownloadCalls++;
        return new Uint8Array();
      },
    });
    await assert.rejects(
      () => mgrManifestGate.installLanguagePack('ja'),
      (err: unknown) => err instanceof I18nError && err.code === 'MIN_APP_VERSION_UNMET'
    );
    assert.equal(packDownloadCalls, 0);

    // (ii) pack-payload-level pack.minAppVersion gate -> ja.json not written
    const packBytes = ENCODER.encode(JSON.stringify(makePackJson({ minAppVersion: '3.5.0' })));
    const manifestNullMin = ENCODER.encode(
      JSON.stringify(
        makeManifestJson([
          makeManifestPack({
            code: 'ja',
            sha256: sha256HexSync(packBytes),
            minAppVersion: null,
          }),
        ])
      )
    );
    const mgrPackGate = makeManager(fs, {
      appVersion: '3.0.0',
      downloadBytes: async (url) => (url === MANIFEST_URL ? manifestNullMin : packBytes),
    });
    await assert.rejects(
      () => mgrPackGate.installLanguagePack('ja'),
      (err: unknown) => err instanceof I18nError && err.code === 'MIN_APP_VERSION_UNMET'
    );
    assert.equal(await fs.exists(`${USER_DIR}/ja.json`), false);

    // Custom compareVersions returning 0 overrides minAppVersion check
    const mgrCustom = makeManager(fs, {
      appVersion: '3.0.0',
      compareVersions: () => 0,
      downloadBytes: async (url) => (url === MANIFEST_URL ? manifestNullMin : packBytes),
    });
    const customInstall = await mgrCustom.installLanguagePack('ja');
    assert.equal(customInstall.installedCode, 'ja');
  });

  it('filters getLanguagePackUpdateCandidates accurately across edge cases', () => {
    const fs = new InMemoryI18nFileSystem();
    const mgr = makeManager(fs, { appVersion: '3.0.0' });

    assert.deepEqual(mgr.getLanguagePackUpdateCandidates(null, null), []);
    assert.deepEqual(mgr.getLanguagePackUpdateCandidates(undefined, undefined), []);

    const makeMeta = (code: string, packVersion: string) => ({
      code: parseLanguageCode(code),
      bcp47: null,
      englishName: code,
      nativeName: code,
      packVersion,
      minAppVersion: null,
      reviewedForAppVersion: '3.0.0',
      aliases: [],
      keywords: [],
      source: 'downloaded' as const,
    });

    const state: LanguageState = {
      repoUrl: 'https://example.com',
      manifestUrl: MANIFEST_URL,
      appVersion: '3.0.0',
      builtIn: [],
      installed: [
        makeMeta('ja', '1.0.0'), // absent from manifest
        makeMeta('fr', '1.0.0'), // incompatible minAppVersion
        makeMeta('de', '2.0.0'), // equal version
        makeMeta('es', '3.0.0'), // newer than manifest
        makeMeta('ko', '1.0.0'), // valid upgrade
      ],
      locales: {},
    };

    const koEntry = makeManifestPack({
      code: 'ko',
      englishName: 'Korean',
      nativeName: '한국어',
      packVersion: '1.2.0',
      minAppVersion: '2.5.0',
      reviewedForAppVersion: '3.0.0',
      sha256: 'a'.repeat(64),
    });
    const manifest: LanguageManifest = {
      schemaVersion: 1,
      generatedAt: null,
      packs: [
        makeManifestPack({ code: 'fr', packVersion: '2.0.0', minAppVersion: '4.0.0', sha256: 'a'.repeat(64) }),
        makeManifestPack({ code: 'de', packVersion: '2.0.0', sha256: 'a'.repeat(64) }),
        makeManifestPack({ code: 'es', packVersion: '2.0.0', sha256: 'a'.repeat(64) }),
        koEntry,
      ],
    };

    const candidates = mgr.getLanguagePackUpdateCandidates(state, manifest);
    assert.equal(candidates.length, 1);
    assert.deepEqual(candidates[0], {
      manifestEntry: koEntry,
      summary: {
        code: 'ko',
        englishName: 'Korean',
        nativeName: '한국어',
        currentPackVersion: '1.0.0',
        nextPackVersion: '1.2.0',
        minAppVersion: '2.5.0',
        reviewedForAppVersion: '3.0.0',
      },
    });
  });
});

describe('LanguagePackManager: timeouts, AbortSignal propagation & compile-time contracts', () => {
  it('sanitizes invalid defaultTimeoutMs and per-call timeoutMs to 8000ms', async () => {
    const fs = new InMemoryI18nFileSystem();
    const manifestBytes = ENCODER.encode(JSON.stringify(makeManifestJson([])));

    for (const badDefault of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const seenTimeouts: number[] = [];
      const mgr = makeManager(fs, {
        defaultTimeoutMs: badDefault,
        downloadBytes: async (_url, opts) => {
          seenTimeouts.push(opts.timeoutMs);
          return manifestBytes;
        },
      });
      await mgr.fetchLanguageManifest();
      await mgr.fetchLanguageManifest({ timeoutMs: 0 });
      await mgr.fetchLanguageManifest({ timeoutMs: -5 });
      await mgr.fetchLanguageManifest({ timeoutMs: Number.NaN });
      assert.deepEqual(seenTimeouts, [8000, 8000, 8000, 8000]);
    }
  });

  it('forwards timeoutMs: 50, maxBytes, and strict AbortSignal identity across all 3 methods', async () => {
    const fs = new InMemoryI18nFileSystem();
    await seedBuiltInEn(fs);
    const jaBytes = ENCODER.encode(JSON.stringify(makePackJson({ code: 'ja' })));
    const frBytes = ENCODER.encode(JSON.stringify(makePackJson({ code: 'fr', englishName: 'French', nativeName: 'Français' })));
    const manifestBytes = ENCODER.encode(
      JSON.stringify(
        makeManifestJson([
          makeManifestPack({ code: 'ja', sha256: sha256HexSync(jaBytes) }),
          makeManifestPack({ code: 'fr', sha256: sha256HexSync(frBytes) }),
        ])
      )
    );

    const controller = new AbortController();
    const calls: Array<{ url: string; timeoutMs: number; maxBytes?: number; signal?: AbortSignal }> = [];
    const mgr = makeManager(fs, {
      downloadBytes: async (url, opts) => {
        calls.push({ url, ...opts });
        if (url === MANIFEST_URL) return manifestBytes;
        return url.endsWith('/ja.json') ? jaBytes : frBytes;
      },
    });

    // (a) fetchLanguageManifest
    await mgr.fetchLanguageManifest({ timeoutMs: 50, signal: controller.signal });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].timeoutMs, 50);
    assert.equal(calls[0].maxBytes, 2 * 1024 * 1024);
    assert.strictEqual(calls[0].signal, controller.signal);

    // (b) installLanguagePack (2 hops)
    calls.length = 0;
    await mgr.installLanguagePack('ja', { timeoutMs: 50, signal: controller.signal });
    assert.equal(calls.length, 2);
    for (const c of calls) {
      assert.equal(c.timeoutMs, 50);
      assert.strictEqual(c.signal, controller.signal);
    }

    // (c) applyLanguagePackUpdates
    calls.length = 0;
    const candidates: LanguagePackUpdateCandidate[] = [
      {
        summary: {
          code: parseLanguageCode('ja'),
          englishName: 'Japanese',
          nativeName: '日本語',
          currentPackVersion: '1.0.0',
          nextPackVersion: '2.0.0',
          minAppVersion: null,
          reviewedForAppVersion: '3.0.0',
        },
        manifestEntry: makeManifestPack({ code: 'ja', sha256: sha256HexSync(jaBytes) }),
      },
      {
        summary: {
          code: parseLanguageCode('fr'),
          englishName: 'French',
          nativeName: 'Français',
          currentPackVersion: '1.0.0',
          nextPackVersion: '2.0.0',
          minAppVersion: null,
          reviewedForAppVersion: '3.0.0',
        },
        manifestEntry: makeManifestPack({ code: 'fr', sha256: sha256HexSync(frBytes) }),
      },
    ];
    await mgr.applyLanguagePackUpdates(candidates, { timeoutMs: 50, signal: controller.signal });
    assert.equal(calls.length, 2);
    for (const c of calls) {
      assert.equal(c.timeoutMs, 50);
      assert.equal(c.maxBytes, 4 * 1024 * 1024);
      assert.strictEqual(c.signal, controller.signal);
    }
  });

  it('rethrows mid-flight "offline" AbortSignal reason verbatim across all 3 methods without cache fallback, write, warn, or buildLanguageState', async () => {
    const fs = new InMemoryI18nFileSystem();
    await seedBuiltInEn(fs);
    const validCache = JSON.stringify(
      makeManifestJson([makeManifestPack({ code: 'ja', sha256: 'a'.repeat(64) })])
    );
    await fs.writeFileAtomic(CACHE_FILE, validCache, { rootDir: '/user/cache' });

    // (i) fetchLanguageManifest with valid cache
    const manifestCtrl = new AbortController();
    const manifestReason = new Error('offline');
    const manifestDeferred = createDeferred<Uint8Array>();
    const manifestMgr = makeManager(fs, {
      downloadBytes: async () => manifestDeferred.promise,
    });
    const pendingManifest = manifestMgr.fetchLanguageManifest({ signal: manifestCtrl.signal });
    manifestCtrl.abort(manifestReason);
    manifestDeferred.reject(manifestReason);
    await assert.rejects(
      () => pendingManifest,
      (err) => err === manifestReason
    );

    // (ii) installLanguagePack never writes after abort
    const installCtrl = new AbortController();
    const installReason = new Error('offline');
    const packBytes = ENCODER.encode(JSON.stringify(makePackJson()));
    const manifestBytes = ENCODER.encode(
      JSON.stringify(
        makeManifestJson([makeManifestPack({ code: 'ja', sha256: sha256HexSync(packBytes) })])
      )
    );
    const packDeferred = createDeferred<Uint8Array>();
    const packDownloadStarted = createDeferred<void>();
    let packWriteCalls = 0;
    const noWriteFs: II18nFileSystem = {
      readdir: (d) => fs.readdir(d),
      readFile: (p) => fs.readFile(p),
      readFileBytes: (p) => fs.readFileBytes(p),
      exists: (p) => fs.exists(p),
      mkdir: (d, o) => fs.mkdir(d, o),
      writeFileAtomic: async (p, d, o) => {
        if (p.endsWith('/ja.json')) packWriteCalls++;
        return fs.writeFileAtomic(p, d, o);
      },
    };
    const installMgr = makeManager(noWriteFs, {
      downloadBytes: async (url) => {
        if (url === MANIFEST_URL) return manifestBytes;
        packDownloadStarted.resolve();
        return packDeferred.promise;
      },
    });
    const pendingInstall = installMgr.installLanguagePack('ja', { signal: installCtrl.signal });
    await packDownloadStarted.promise;
    installCtrl.abort(installReason);
    packDeferred.reject(installReason);
    await assert.rejects(
      () => pendingInstall,
      (err) => err === installReason
    );
    assert.equal(packWriteCalls, 0);

    // (iii) 2-candidate applyLanguagePackUpdates aborts during candidate 1
    const updateCtrl = new AbortController();
    const updateReason = 'offline';
    const updateDeferred = createDeferred<Uint8Array>();
    const spy = createSpyLogger();
    const calledUrls: string[] = [];
    let readdirCalls = 0;
    const updateFs: II18nFileSystem = {
      readdir: async (d) => {
        readdirCalls++;
        return fs.readdir(d);
      },
      readFile: (p) => fs.readFile(p),
      readFileBytes: (p) => fs.readFileBytes(p),
      writeFileAtomic: (p, d, o) => fs.writeFileAtomic(p, d, o),
      exists: (p) => fs.exists(p),
      mkdir: (d, o) => fs.mkdir(d, o),
    };
    const updateMgr = makeManager(updateFs, {
      logger: spy.logger,
      downloadBytes: async (url) => {
        calledUrls.push(url);
        return updateDeferred.promise;
      },
    });
    const twoCandidates: LanguagePackUpdateCandidate[] = [
      {
        summary: {
          code: parseLanguageCode('ja'),
          englishName: 'Japanese',
          nativeName: '日本語',
          currentPackVersion: '1.0.0',
          nextPackVersion: '2.0.0',
          minAppVersion: null,
          reviewedForAppVersion: '3.0.0',
        },
        manifestEntry: makeManifestPack({ code: 'ja', sha256: sha256HexSync(packBytes) }),
      },
      {
        summary: {
          code: parseLanguageCode('fr'),
          englishName: 'French',
          nativeName: 'Français',
          currentPackVersion: '1.0.0',
          nextPackVersion: '2.0.0',
          minAppVersion: null,
          reviewedForAppVersion: '3.0.0',
        },
        manifestEntry: makeManifestPack({ code: 'fr', sha256: sha256HexSync(packBytes) }),
      },
    ];
    const pendingUpdates = updateMgr.applyLanguagePackUpdates(twoCandidates, {
      signal: updateCtrl.signal,
    });
    updateCtrl.abort(updateReason);
    updateDeferred.reject(updateReason);
    await assert.rejects(
      () => pendingUpdates,
      (err) => err === updateReason
    );
    assert.equal(calledUrls.length, 1);
    assert.equal(spy.warns.length, 0);
    assert.equal(readdirCalls, 0);
  });

  it('enforces strict option-bag excess-property checks and readonly DTOs at compile time', () => {
    const validReqOpts: LanguagePackRequestOptions = { timeoutMs: 50 };
    assert.equal(validReqOpts.timeoutMs, 50);

    // @ts-expect-error excess property must be rejected on LanguagePackRequestOptions
    const badReqOpts: LanguagePackRequestOptions = { timeoutMs: 50, extra: true };
    assert.ok(badReqOpts);

    const badMgrOpts: LanguagePackManagerOptions = {
      appVersion: '3.0.0',
      builtInLocalesDir: BUILT_IN_DIR,
      userLocalesDir: USER_DIR,
      manifestCacheFile: CACHE_FILE,
      fs: new InMemoryI18nFileSystem(),
      downloadBytes: async () => new Uint8Array(),
      sha256Hex: () => '',
      // @ts-expect-error excess property must be rejected on LanguagePackManagerOptions
      unknownFlag: 1,
    };
    assert.ok(badMgrOpts);

    const checkReadonly = (
      fetchRes: LanguageManifestFetchResult,
      failure: LanguagePackUpdateFailure,
      updatesRes: ApplyLanguagePackUpdatesResult
    ): void => {
      // @ts-expect-error readonly property
      fetchRes.source = 'local';
      // @ts-expect-error readonly property
      failure.offline = true;
      // @ts-expect-error readonly property
      updatesRes.installed = [];
    };
    assert.equal(typeof checkReadonly, 'function');
  });
});
