import { afterEach, describe, expect, it, vi } from 'vitest';
import { TranslationIpcController } from './translation.controller';

describe('TranslationIpcController', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  function createHarness(options: {
    paths?: Record<string, unknown>;
    platform?: NodeJS.Platform;
    languagePackServices?: {
      repoUrl: string;
      fetchLanguageManifest: ReturnType<typeof vi.fn>;
      installLanguagePack: ReturnType<typeof vi.fn>;
    };
  } = {}) {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const mockIpcMain = {
      handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
        handlers.set(channel, handler);
      }),
    };

    const controller = new TranslationIpcController({
      ipcMain: mockIpcMain,
      paths: 'paths' in options ? options.paths : { indexHtmlPath: '/app/dist/index.html' },
      platform: options.platform ?? 'linux',
      languagePackServices: options.languagePackServices,
    } as never);
    controller.registerHandlers();

    return {
      getManifest: handlers.get('get-language-pack-manifest')!,
      installPack: handlers.get('install-language-pack')!,
    };
  }

  const allowedEvent = { senderFrame: { url: 'file:///app/dist/index.html' } };

  it('rejects disallowed origins, missing senderFrame, and missing origin config fail-closed on both channels', async () => {
    vi.stubEnv('VITE_DEV_SERVER_URL', '');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mockServices = {
      repoUrl: 'https://github.com/yumeshelf/YumeShelf',
      fetchLanguageManifest: vi.fn(),
      installLanguagePack: vi.fn(),
    };
    const { getManifest, installPack } = createHarness({ languagePackServices: mockServices });

    for (const badEvent of [
      { senderFrame: { url: 'https://evil.example/page' } },
      { senderFrame: { url: 'file:///other/index.html' } },
      { senderFrame: {} },
      {},
      undefined,
    ]) {
      await expect(getManifest(badEvent)).rejects.toThrow('disallowed-sender-frame');
      await expect(installPack(badEvent, 'ja')).rejects.toThrow('disallowed-sender-frame');
    }

    const noOriginHarness = createHarness({ paths: {}, languagePackServices: mockServices });
    await expect(noOriginHarness.getManifest(allowedEvent)).rejects.toThrow('disallowed-sender-frame');
    await expect(noOriginHarness.installPack(allowedEvent, 'ja')).rejects.toThrow('disallowed-sender-frame');

    expect(mockServices.fetchLanguageManifest).not.toHaveBeenCalled();
    expect(mockServices.installLanguagePack).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalled();
  });

  it('runs origin check before !languagePackServices check on both handlers', async () => {
    vi.stubEnv('VITE_DEV_SERVER_URL', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { getManifest, installPack } = createHarness({ languagePackServices: undefined });

    await expect(getManifest({ senderFrame: { url: 'https://evil.example' } })).rejects.toThrow(
      'disallowed-sender-frame'
    );
    await expect(installPack({ senderFrame: { url: 'https://evil.example' } }, 'ja')).rejects.toThrow(
      'disallowed-sender-frame'
    );
  });

  it('returns services-unavailable on valid origin when languagePackServices is undefined', async () => {
    vi.stubEnv('VITE_DEV_SERVER_URL', '');
    const { getManifest, installPack } = createHarness({ languagePackServices: undefined });

    await expect(getManifest(allowedEvent)).resolves.toEqual({
      ok: false,
      offline: false,
      source: null,
      error: 'services-unavailable',
      repoUrl: null,
      packs: [],
    });
    await expect(installPack(allowedEvent, 'ja')).resolves.toEqual({
      ok: false,
      reason: 'services-unavailable',
      error: 'Language pack services unavailable.',
    });
  });

  it('validates language code via parseLanguageCode and logs sanitized truncated warnings without calling service', async () => {
    vi.stubEnv('VITE_DEV_SERVER_URL', '');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mockServices = {
      repoUrl: 'https://github.com/yumeshelf/YumeShelf',
      fetchLanguageManifest: vi.fn(),
      installLanguagePack: vi.fn(),
    };
    const { installPack } = createHarness({ languagePackServices: mockServices });

    for (const badCode of ['../evil', '__proto__', '', null, undefined, 123, '/home/alice/evil', 'a'.repeat(250)]) {
      const res = (await installPack(allowedEvent, badCode)) as {
        ok: boolean;
        reason: string;
        error: string;
      };
      expect(res.ok).toBe(false);
      expect(res.reason).toBe('invalid-code');
      expect(res.error.length).toBeLessThanOrEqual(200);
      expect(res.error).not.toContain('alice');
    }

    expect(mockServices.installLanguagePack).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalled();
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('alice');
  });

  it('delegates valid-origin calls to languagePackServices', async () => {
    vi.stubEnv('VITE_DEV_SERVER_URL', '');
    const mockServices = {
      repoUrl: 'https://github.com/yumeshelf/YumeShelf',
      fetchLanguageManifest: vi.fn(async () => ({
        ok: true,
        offline: false,
        source: 'remote',
        error: null,
        manifest: { packs: [{ code: 'ja' }] },
      })),
      installLanguagePack: vi.fn(async (code: string) => ({
        ok: true,
        installedCode: code,
      })),
    };
    const { getManifest, installPack } = createHarness({ languagePackServices: mockServices });

    await expect(getManifest(allowedEvent)).resolves.toEqual({
      ok: true,
      offline: false,
      source: 'remote',
      error: null,
      repoUrl: 'https://github.com/yumeshelf/YumeShelf',
      packs: [{ code: 'ja' }],
    });
    expect(mockServices.fetchLanguageManifest).toHaveBeenCalledTimes(1);

    await expect(installPack(allowedEvent, 'JA_JP')).resolves.toEqual({
      ok: true,
      installedCode: 'ja-jp',
    });
    expect(mockServices.installLanguagePack).toHaveBeenCalledWith('ja-jp');
  });
});
