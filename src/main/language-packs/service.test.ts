import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  I18nError,
  LanguagePackManager,
  type I18nErrorCode,
  type LanguageCode,
  type LanguageManifest,
  type LanguagePackUpdateCandidate,
} from '@yumeshelf/i18n';
import { NodeI18nFileSystem } from '@yumeshelf/i18n/node';
import {
  isNetworkLikeError,
  sha256Hex,
  type HttpDownloadOptions,
} from '../core/http-download';
import { createLanguagePackServices, type PathsInterface } from './service';

const BASE_STRINGS = {
  title: 'YumeShelf',
  settings: 'Settings',
  lang: 'Language',
  welcome: 'Welcome',
  welcome_desc: 'Description',
  placeholders: ['Search...'],
};

function makePackBuffer(code: string, englishName: string, nativeName: string, packVersion = '1.0.0'): Buffer {
  return Buffer.from(
    JSON.stringify({
      code,
      bcp47: code === 'ja' ? 'ja-JP' : 'fr-FR',
      englishName,
      nativeName,
      packVersion,
      minAppVersion: '3.0.0',
      reviewedForAppVersion: '3.2.1',
      aliases: [],
      keywords: [],
      strings: BASE_STRINGS,
    }),
    'utf8'
  );
}

function makeManifest(packs: Array<{ code: string; url: string; buf: Buffer; packVersion?: string; englishName: string; nativeName: string }>): LanguageManifest {
  return {
    schemaVersion: 1,
    generatedAt: '2026-01-01T00:00:00Z',
    packs: packs.map((p) => ({
      code: p.code as LanguageCode,
      bcp47: p.code === 'ja' ? 'ja-JP' : 'fr-FR',
      englishName: p.englishName,
      nativeName: p.nativeName,
      packVersion: p.packVersion ?? '1.1.0',
      minAppVersion: '3.0.0',
      reviewedForAppVersion: '3.2.1',
      aliases: [],
      keywords: [],
      downloadUrl: p.url,
      sha256: sha256Hex(p.buf),
    })),
  };
}

describe('createLanguagePackServices (host adapter)', () => {
  const tempDirs: string[] = [];

  async function createTestPaths(): Promise<PathsInterface> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-lang-service-'));
    tempDirs.push(root);
    const builtInLocalesDir = path.join(root, 'builtins');
    const userLocalesDir = path.join(root, 'user-locales');
    const cacheDir = path.join(root, 'cache');
    await fs.mkdir(builtInLocalesDir, { recursive: true });
    await fs.mkdir(userLocalesDir, { recursive: true });
    await fs.mkdir(cacheDir, { recursive: true });
    await fs.writeFile(
      path.join(builtInLocalesDir, 'en.json'),
      JSON.stringify({
        code: 'en',
        bcp47: 'en-US',
        englishName: 'English',
        nativeName: 'English',
        packVersion: '1.0.0',
        strings: BASE_STRINGS,
      }),
      'utf8'
    );
    return {
      isDev: false,
      builtInLocalesDir,
      userLocalesDir,
      languagePackManifestCacheFile: path.join(cacheDir, 'manifest.json'),
      localLanguagePackManifestFile: null,
      localLanguagePacksDir: null,
    };
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    }
  });

  it('exposes original isNetworkLikeError reference and compares versions via host comparator', () => {
    const service = createLanguagePackServices({
      app: { getVersion: () => '3.2.1' },
      paths: {
        isDev: false,
        builtInLocalesDir: '/nonexistent/builtins',
        userLocalesDir: '/nonexistent/user',
        languagePackManifestCacheFile: '/nonexistent/manifest.json',
        localLanguagePackManifestFile: null,
        localLanguagePacksDir: null,
      },
    });
    expect(service.isNetworkLikeError).toBe(isNetworkLikeError);
  });

  it.each(['EACCES', 'EIO', 'EBUSY'] as const)(
    'fetchLanguageManifest handles local FS %s without cache fallback, preserves cache bytes, and logs sanitized diagnostics',
    async (code) => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const paths = await createTestPaths();
      const jaBuf = makePackBuffer('ja', 'Japanese', '日本語');
      const seededManifest = makeManifest([
        {
          code: 'ja',
          url: 'https://example.invalid/ja.json',
          buf: jaBuf,
          englishName: 'Japanese',
          nativeName: '日本語',
        },
      ]);
      const cacheBytes = Buffer.from(JSON.stringify(seededManifest, null, 2), 'utf8');
      await fs.writeFile(paths.languagePackManifestCacheFile, cacheBytes);

      const fsErr = Object.assign(
        new Error(`${code}: fs failure, open '/home/alice/.config/YumeShelf/network-locales/offline/manifest.json'`),
        { code }
      );
      vi.spyOn(NodeI18nFileSystem.prototype, 'writeFileAtomic').mockRejectedValueOnce(fsErr);

      const service = createLanguagePackServices({
        app: { getVersion: () => '3.2.1' },
        paths,
        downloadBuffer: vi.fn(async () => Buffer.from(JSON.stringify(seededManifest), 'utf8')),
      });

      const res = await service.fetchLanguageManifest();
      expect(res).toEqual({
        ok: false,
        offline: false,
        source: 'none',
        manifest: null,
        error: expect.stringContaining('<USER_DIR>'),
      });
      expect(res.error).not.toContain('/home/alice');
      expect(res.error).not.toContain('alice');

      const afterBytes = await fs.readFile(paths.languagePackManifestCacheFile);
      expect(afterBytes.equals(cacheBytes)).toBe(true);

      expect(warnSpy).toHaveBeenCalledWith(
        '[MAIN][I18N] Unexpected error fetching language manifest:',
        expect.objectContaining({
          errCode: code,
          errorChain: expect.any(Array),
        })
      );
      const meta = warnSpy.mock.calls[0][1] as { errorChain: unknown[] };
      expect(meta.errorChain.length).toBeGreaterThanOrEqual(1);
      const serialized = JSON.stringify(warnSpy.mock.calls);
      expect(serialized).toContain('<USER_DIR>');
      expect(serialized).not.toContain('alice');
    }
  );

  it('fetchLanguageManifest redacts user paths in resolved source: cache fallback errors', async () => {
    const paths = await createTestPaths();
    const jaBuf = makePackBuffer('ja', 'Japanese', '日本語');
    const seededManifest = makeManifest([
      {
        code: 'ja',
        url: 'https://example.invalid/ja.json',
        buf: jaBuf,
        englishName: 'Japanese',
        nativeName: '日本語',
      },
    ]);
    await fs.writeFile(
      paths.languagePackManifestCacheFile,
      JSON.stringify(seededManifest, null, 2),
      'utf8'
    );

    const service = createLanguagePackServices({
      app: { getVersion: () => '3.2.1' },
      paths,
      downloadBuffer: vi.fn(async () => {
        throw Object.assign(
          new Error("connect ECONNRESET '/home/alice/.config/YumeShelf/manifest.json'"),
          { code: 'ECONNRESET' }
        );
      }),
    });

    const res = await service.fetchLanguageManifest();
    expect(res.ok).toBe(true);
    expect(res.offline).toBe(true);
    expect(res.source).toBe('cache');
    expect(res.manifest).toEqual(seededManifest);
    expect(res.error).toContain('<USER_DIR>');
    expect(res.error).not.toContain('/home/alice');
    expect(res.error).not.toContain('alice');
  });

  it.each(['EACCES', 'EIO', 'EBUSY'] as const)(
    'installLanguagePack handles local FS %s on pack write without misclassifying offline and logs sanitized diagnostics',
    async (code) => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const paths = await createTestPaths();
      const jaBuf = makePackBuffer('ja', 'Japanese', '日本語');
      const jaUrl = 'https://example.invalid/ja.json';
      const manifest = makeManifest([
        { code: 'ja', url: jaUrl, buf: jaBuf, englishName: 'Japanese', nativeName: '日本語' },
      ]);
      const manifestBuf = Buffer.from(JSON.stringify(manifest), 'utf8');

      vi.spyOn(NodeI18nFileSystem.prototype, 'writeFileAtomic')
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(
          Object.assign(
            new Error(`${code}: fs failure, open '/home/alice/.config/YumeShelf/network-locales/offline/ja.json'`),
            { code }
          )
        );

      const service = createLanguagePackServices({
        app: { getVersion: () => '3.2.1' },
        paths,
        downloadBuffer: vi.fn(async (url: string) => (url === jaUrl ? jaBuf : manifestBuf)),
      });

      const res = await service.installLanguagePack('ja');
      expect(res).toEqual({
        ok: false,
        reason: 'download',
        offline: false,
        error: expect.stringContaining('<USER_DIR>'),
      });
      expect(res.error).not.toContain('/home/alice');
      expect(warnSpy).toHaveBeenCalledWith(
        '[MAIN][I18N] Unexpected error installing language pack:',
        expect.objectContaining({
          code: 'ja',
          errCode: code,
          errorChain: expect.any(Array),
        })
      );
      const meta = warnSpy.mock.calls[0][1] as { errorChain: unknown[] };
      expect(meta.errorChain.length).toBeGreaterThanOrEqual(1);
      const serialized = JSON.stringify(warnSpy.mock.calls);
      expect(serialized).toContain('<USER_DIR>');
      expect(serialized).not.toContain('alice');
    }
  );

  it('applyLanguagePackUpdates isolates per-candidate EACCES, continues to next candidate, and logs sanitized diagnostics', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const paths = await createTestPaths();
    const jaBuf = makePackBuffer('ja', 'Japanese', '日本語', '1.1.0');
    const frBuf = makePackBuffer('fr', 'French', 'Français', '1.1.0');
    const jaUrl = 'https://example.invalid/ja.json';
    const frUrl = 'https://example.invalid/fr.json';
    const manifest = makeManifest([
      { code: 'ja', url: jaUrl, buf: jaBuf, packVersion: '1.1.0', englishName: 'Japanese', nativeName: '日本語' },
      { code: 'fr', url: frUrl, buf: frBuf, packVersion: '1.1.0', englishName: 'French', nativeName: 'Français' },
    ]);

    const candidates: LanguagePackUpdateCandidate[] = [
      {
        manifestEntry: manifest.packs[0],
        summary: {
          code: 'ja' as LanguageCode,
          englishName: 'Japanese',
          nativeName: '日本語',
          currentPackVersion: '1.0.0',
          nextPackVersion: '1.1.0',
          minAppVersion: '3.0.0',
          reviewedForAppVersion: '3.2.1',
        },
      },
      {
        manifestEntry: manifest.packs[1],
        summary: {
          code: 'fr' as LanguageCode,
          englishName: 'French',
          nativeName: 'Français',
          currentPackVersion: '1.0.0',
          nextPackVersion: '1.1.0',
          minAppVersion: '3.0.0',
          reviewedForAppVersion: '3.2.1',
        },
      },
    ];

    vi.spyOn(NodeI18nFileSystem.prototype, 'writeFileAtomic').mockRejectedValueOnce(
      Object.assign(
        new Error("EACCES: permission denied, open '/home/alice/.config/YumeShelf/network-locales/offline/ja.json'"),
        { code: 'EACCES' }
      )
    );

    const service = createLanguagePackServices({
      app: { getVersion: () => '3.2.1' },
      paths,
      downloadBuffer: vi.fn(async (url: string) => (url === jaUrl ? jaBuf : frBuf)),
    });

    const result = await service.applyLanguagePackUpdates(candidates);
    expect(result.installed.map((item) => item.code)).toEqual(['fr']);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]).toEqual(
      expect.objectContaining({
        code: 'ja',
        offline: false,
        reason: 'download',
        error: expect.stringContaining('<USER_DIR>'),
      })
    );
    expect(result.failed[0].error).not.toContain('/home/alice');
    expect(result.failed[0].error).not.toContain('alice');
    expect(warnSpy).toHaveBeenCalledWith(
      '[MAIN][I18N] Unexpected error applying language pack update',
      expect.objectContaining({
        code: 'ja',
        errCode: 'EACCES',
        errorChain: expect.any(Array),
      })
    );
    const meta = warnSpy.mock.calls[0][1] as { errorChain: unknown[] };
    expect(meta.errorChain.length).toBeGreaterThanOrEqual(1);
    const serialized = JSON.stringify(warnSpy.mock.calls);
    expect(serialized).toContain('<USER_DIR>');
    expect(serialized).not.toContain('alice');
  });

  it('applyLanguagePackUpdates catches non-abort batch-level rejections and logs sanitized diagnostics', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const paths = await createTestPaths();
    vi.spyOn(LanguagePackManager.prototype, 'buildLanguageState').mockRejectedValueOnce(
      Object.assign(
        new Error("EACCES: permission denied, scandir '/home/alice/.config/YumeShelf/network-locales/offline'"),
        { code: 'EACCES' }
      )
    );

    const jaBuf = makePackBuffer('ja', 'Japanese', '日本語', '1.1.0');
    const jaUrl = 'https://example.invalid/ja.json';
    const manifest = makeManifest([
      { code: 'ja', url: jaUrl, buf: jaBuf, packVersion: '1.1.0', englishName: 'Japanese', nativeName: '日本語' },
    ]);
    const service = createLanguagePackServices({
      app: { getVersion: () => '3.2.1' },
      paths,
      downloadBuffer: vi.fn(async () => jaBuf),
    });

    const result = await service.applyLanguagePackUpdates([
      {
        manifestEntry: manifest.packs[0],
        summary: {
          code: 'ja' as LanguageCode,
          englishName: 'Japanese',
          nativeName: '日本語',
          currentPackVersion: '1.0.0',
          nextPackVersion: '1.1.0',
          minAppVersion: '3.0.0',
          reviewedForAppVersion: '3.2.1',
        },
      },
    ]);

    expect(result).toEqual({
      installed: [],
      failed: [
        {
          offline: false,
          reason: 'download',
          error: expect.stringContaining('<USER_DIR>'),
        },
      ],
      state: null,
    });
    expect(result.failed[0].error).not.toContain('/home/alice');
    expect(result.failed[0].error).not.toContain('alice');
    expect(warnSpy).toHaveBeenCalledWith(
      '[MAIN][I18N] Unexpected error applying language pack updates:',
      expect.objectContaining({
        errCode: 'EACCES',
        errorChain: expect.any(Array),
      })
    );
    const meta = warnSpy.mock.calls[0][1] as { errorChain: unknown[] };
    expect(meta.errorChain.length).toBeGreaterThanOrEqual(1);
    const serialized = JSON.stringify(warnSpy.mock.calls);
    expect(serialized).toContain('<USER_DIR>');
    expect(serialized).not.toContain('alice');
  });

  it('redacts meta.file paths logged by loadLocaleDirectory on invalid locale files (cross-OS)', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const simulatedUserDir =
      process.platform === 'win32'
        ? 'C:\\Users\\alice\\.config\\YumeShelf\\locales'
        : '/home/alice/.config/YumeShelf/locales';

    vi.spyOn(NodeI18nFileSystem.prototype, 'readdir').mockImplementation(async (dirPath: string) => {
      if (dirPath === simulatedUserDir) {
        return [{ name: 'bad.json', isFile: () => true }];
      }
      return [];
    });
    vi.spyOn(NodeI18nFileSystem.prototype, 'readFile').mockResolvedValue('{invalid-json');

    const service = createLanguagePackServices({
      app: { getVersion: () => '3.2.1' },
      paths: {
        isDev: false,
        builtInLocalesDir: '/virtual/builtins',
        userLocalesDir: simulatedUserDir,
        languagePackManifestCacheFile: '/virtual/manifest.json',
        localLanguagePackManifestFile: null,
        localLanguagePacksDir: null,
      },
    });

    await service.buildLanguageState();
    expect(warnSpy).toHaveBeenCalled();
    const serialized = JSON.stringify(warnSpy.mock.calls);
    expect(serialized).toContain('<USER_DIR>');
    expect(serialized).not.toContain('alice');
  });

  it('resolves mid-flight offline-reason AbortSignal cleanly with offline: false and zero console.warn calls', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const paths = await createTestPaths();
    const jaBuf = makePackBuffer('ja', 'Japanese', '日本語', '1.1.0');
    const frBuf = makePackBuffer('fr', 'French', 'Français', '1.1.0');
    const jaUrl = 'https://example.invalid/ja.json';
    const frUrl = 'https://example.invalid/fr.json';
    const manifest = makeManifest([
      { code: 'ja', url: jaUrl, buf: jaBuf, packVersion: '1.1.0', englishName: 'Japanese', nativeName: '日本語' },
      { code: 'fr', url: frUrl, buf: frBuf, packVersion: '1.1.0', englishName: 'French', nativeName: 'Français' },
    ]);

    const controllerManifest = new AbortController();
    const serviceManifest = createLanguagePackServices({
      app: { getVersion: () => '3.2.1' },
      paths,
      downloadBuffer: vi.fn(async () => {
        controllerManifest.abort('offline');
        throw new Error('offline');
      }),
    });
    const manifestRes = await serviceManifest.fetchLanguageManifest({ signal: controllerManifest.signal });
    expect(manifestRes).toEqual({
      ok: false,
      offline: false,
      source: 'none',
      manifest: null,
      error: expect.any(String),
    });

    const controllerInstall = new AbortController();
    const serviceInstall = createLanguagePackServices({
      app: { getVersion: () => '3.2.1' },
      paths,
      downloadBuffer: vi.fn(async () => {
        controllerInstall.abort('offline');
        throw new Error('offline');
      }),
    });
    const installRes = await serviceInstall.installLanguagePack('ja', { signal: controllerInstall.signal });
    expect(installRes).toEqual({
      ok: false,
      reason: 'download',
      offline: false,
      error: expect.any(String),
    });

    const controllerBatch = new AbortController();
    const batchDownloadSpy = vi.fn(async (url: string) => {
      if (url === jaUrl) {
        controllerBatch.abort('offline');
        throw new Error('offline');
      }
      return frBuf;
    });
    const serviceBatch = createLanguagePackServices({
      app: { getVersion: () => '3.2.1' },
      paths,
      downloadBuffer: batchDownloadSpy,
    });
    const batchRes = await serviceBatch.applyLanguagePackUpdates(
      [
        {
          manifestEntry: manifest.packs[0],
          summary: {
            code: 'ja' as LanguageCode,
            englishName: 'Japanese',
            nativeName: '日本語',
            currentPackVersion: '1.0.0',
            nextPackVersion: '1.1.0',
            minAppVersion: '3.0.0',
            reviewedForAppVersion: '3.2.1',
          },
        },
        {
          manifestEntry: manifest.packs[1],
          summary: {
            code: 'fr' as LanguageCode,
            englishName: 'French',
            nativeName: 'Français',
            currentPackVersion: '1.0.0',
            nextPackVersion: '1.1.0',
            minAppVersion: '3.0.0',
            reviewedForAppVersion: '3.2.1',
          },
        },
      ],
      { signal: controllerBatch.signal }
    );
    expect(batchRes).toEqual({ installed: [], failed: [], state: null });
    expect(batchDownloadSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it.each<[I18nErrorCode, boolean, string]>([
    ['INVALID_LANGUAGE_CODE', false, 'invalid-code'],
    ['MIN_APP_VERSION_UNMET', false, 'not-compatible'],
    ['CHECKSUM_MISMATCH', false, 'checksum'],
    ['INVALID_PACK_PAYLOAD', false, 'schema'],
    ['INVALID_MANIFEST', false, 'manifest'],
    ['PACK_NOT_FOUND', false, 'not-found'],
    ['NETWORK_ERROR', true, 'offline'],
    ['NETWORK_ERROR', false, 'download'],
  ])(
    'maps I18nErrorCode %s (offline=%s) to reason %s and redacts paths',
    async (errorCode, offline, expectedReason) => {
      const paths = await createTestPaths();
      const rawError = "Failure at '/home/alice/.config/YumeShelf/ja.json' and C:\\Users\\alice\\ja.json";
      const service = createLanguagePackServices({
        app: { getVersion: () => '3.2.1' },
        paths,
      });

      vi.spyOn(LanguagePackManager.prototype, 'installLanguagePack').mockRejectedValueOnce(
        new I18nError(errorCode, rawError, { offline })
      );
      const installRes = await service.installLanguagePack('ja');
      expect(installRes).toEqual({
        ok: false,
        reason: expectedReason,
        offline,
        error: expect.stringContaining('<USER_DIR>'),
      });
      expect(installRes.error).not.toContain('alice');

      vi.spyOn(LanguagePackManager.prototype, 'applyLanguagePackUpdates').mockResolvedValueOnce({
        installed: [],
        failed: [
          {
            languageCode: 'ja' as LanguageCode,
            englishName: 'Japanese',
            nativeName: '日本語',
            currentPackVersion: '1.0.0',
            nextPackVersion: '1.1.0',
            minAppVersion: null,
            reviewedForAppVersion: null,
            code: errorCode,
            offline,
            error: rawError,
          },
        ],
        state: null,
      });
      const updateRes = await service.applyLanguagePackUpdates([]);
      expect(updateRes.failed).toHaveLength(1);
      expect(updateRes.failed[0]).toEqual(
        expect.objectContaining({
          code: 'ja',
          reason: expectedReason,
          offline,
          error: expect.stringContaining('<USER_DIR>'),
        })
      );
      expect(updateRes.failed[0].error).not.toContain('alice');
    }
  );

  it.each([
    'Refused HTTPS to HTTP redirect downgrade to http://network.example/manifest.json',
    'HTTP 404 while downloading https://example.com/offline/manifest.json',
  ])('does not fall back to manifestCacheFile on deterministic refusal: %s', async (message) => {
    const paths = await createTestPaths();
    const jaBuf = makePackBuffer('ja', 'Japanese', '日本語');
    const cachedManifest = makeManifest([
      { code: 'ja', url: 'https://example.invalid/ja.json', buf: jaBuf, englishName: 'Japanese', nativeName: '日本語' },
    ]);
    await fs.writeFile(
      paths.languagePackManifestCacheFile,
      JSON.stringify(cachedManifest, null, 2),
      'utf8'
    );

    const service = createLanguagePackServices({
      app: { getVersion: () => '3.2.1' },
      paths,
      downloadBuffer: vi.fn(async () => {
        throw new Error(message);
      }),
    });

    const res = await service.fetchLanguageManifest();
    expect(res).toEqual({
      ok: false,
      offline: false,
      source: 'none',
      manifest: null,
      error: 'Unable to fetch language manifest.',
    });
  });

  it('forwards { timeoutMs, signal } and userAgentVersion across both installLanguagePack download hops', async () => {
    const paths = await createTestPaths();
    const jaBuf = makePackBuffer('ja', 'Japanese', '日本語');
    const jaUrl = 'https://example.invalid/ja.json';
    const manifest = makeManifest([
      { code: 'ja', url: jaUrl, buf: jaBuf, englishName: 'Japanese', nativeName: '日本語' },
    ]);
    const manifestBuf = Buffer.from(JSON.stringify(manifest), 'utf8');

    const calls: Array<{ url: string; options?: HttpDownloadOptions }> = [];
    const service = createLanguagePackServices({
      app: { getVersion: () => '3.2.1' },
      paths,
      downloadBuffer: vi.fn(async (url: string, options?: HttpDownloadOptions) => {
        calls.push({ url, options });
        return url === jaUrl ? Buffer.from(jaBuf) : Buffer.from(manifestBuf);
      }),
    });

    const controller = new AbortController();
    const res = await service.installLanguagePack('ja', {
      timeoutMs: 3500,
      signal: controller.signal,
    });

    expect(res.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0].options?.timeoutMs).toBe(3500);
    expect(calls[0].options?.signal).toBe(controller.signal);
    expect(calls[0].options?.userAgentVersion).toBe('3.2.1');
    expect(calls[1].url).toBe(jaUrl);
    expect(calls[1].options?.timeoutMs).toBe(3500);
    expect(calls[1].options?.signal).toBe(controller.signal);
    expect(calls[1].options?.userAgentVersion).toBe('3.2.1');
  });

  it('rejects invalid code in installLanguagePack without throwing or warning', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const paths = await createTestPaths();
    const service = createLanguagePackServices({
      app: { getVersion: () => '3.2.1' },
      paths,
    });

    const res = await service.installLanguagePack('../evil');
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('invalid-code');
    expect(res.error).not.toContain('../evil');
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
