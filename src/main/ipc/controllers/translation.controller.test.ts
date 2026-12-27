import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IpcMain } from 'electron';
import { createIpcRegistrar } from '../router';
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
      on: vi.fn(),
    } as unknown as IpcMain;
    const paths = 'paths' in options ? options.paths : { indexHtmlPath: '/app/dist/index.html' };
    const platform = options.platform ?? 'linux';
    const ipcRegistrar = createIpcRegistrar(mockIpcMain, {
      paths: paths as { indexHtmlPath: string; saveEditorHtmlPath: string },
      platform,
      isPackaged: true,
    });

    const controller = new TranslationIpcController({
      ipcMain: mockIpcMain,
      ipcRegistrar,
      paths,
      platform,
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
      await expect(getManifest(badEvent)).resolves.toMatchObject({
        __yumeshelfIpc: 'err',
        error: { code: 'IPC_DISALLOWED_SENDER_FRAME' },
      });
      await expect(installPack(badEvent, 'ja')).resolves.toMatchObject({
        __yumeshelfIpc: 'err',
        error: { code: 'IPC_DISALLOWED_SENDER_FRAME' },
      });
    }

    const noOriginHarness = createHarness({ paths: {}, languagePackServices: mockServices });
    await expect(noOriginHarness.getManifest(allowedEvent)).resolves.toMatchObject({
      __yumeshelfIpc: 'err',
      error: { code: 'IPC_DISALLOWED_SENDER_FRAME' },
    });
    await expect(noOriginHarness.installPack(allowedEvent, 'ja')).resolves.toMatchObject({
      __yumeshelfIpc: 'err',
      error: { code: 'IPC_DISALLOWED_SENDER_FRAME' },
    });

    expect(mockServices.fetchLanguageManifest).not.toHaveBeenCalled();
    expect(mockServices.installLanguagePack).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalled();
  });

  it('runs origin check before !languagePackServices check on both handlers', async () => {
    vi.stubEnv('VITE_DEV_SERVER_URL', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { getManifest, installPack } = createHarness({ languagePackServices: undefined });

    await expect(getManifest({ senderFrame: { url: 'https://evil.example' } })).resolves.toMatchObject({
      __yumeshelfIpc: 'err',
      error: { code: 'IPC_DISALLOWED_SENDER_FRAME' },
    });
    await expect(installPack({ senderFrame: { url: 'https://evil.example' } }, 'ja')).resolves.toMatchObject({
      __yumeshelfIpc: 'err',
      error: { code: 'IPC_DISALLOWED_SENDER_FRAME' },
    });
  });

  it('returns services-unavailable on valid origin when languagePackServices is undefined', async () => {
    vi.stubEnv('VITE_DEV_SERVER_URL', '');
    const { getManifest, installPack } = createHarness({ languagePackServices: undefined });

    await expect(getManifest(allowedEvent)).resolves.toEqual({
      __yumeshelfIpc: 'ok',
      data: {
        ok: false,
        offline: false,
        source: null,
        error: 'services-unavailable',
        repoUrl: null,
        packs: [],
      },
    });
    await expect(installPack(allowedEvent, 'ja')).resolves.toEqual({
      __yumeshelfIpc: 'ok',
      data: {
        ok: false,
        reason: 'services-unavailable',
        error: 'Language pack services unavailable.',
      },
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
      const envelope = (await installPack(allowedEvent, badCode)) as {
        __yumeshelfIpc: 'ok';
        data: { ok: boolean; reason: string; error: string };
      };
      expect(envelope.__yumeshelfIpc).toBe('ok');
      expect(envelope.data.ok).toBe(false);
      expect(envelope.data.reason).toBe('invalid-code');
      expect(envelope.data.error.length).toBeLessThanOrEqual(200);
      expect(envelope.data.error).not.toContain('alice');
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
      __yumeshelfIpc: 'ok',
      data: {
        ok: true,
        offline: false,
        source: 'remote',
        error: null,
        repoUrl: 'https://github.com/yumeshelf/YumeShelf',
        packs: [{ code: 'ja' }],
      },
    });
    expect(mockServices.fetchLanguageManifest).toHaveBeenCalledTimes(1);

    await expect(installPack(allowedEvent, 'JA_JP')).resolves.toEqual({
      __yumeshelfIpc: 'ok',
      data: {
        ok: true,
        installedCode: 'ja-jp',
      },
    });
    expect(mockServices.installLanguagePack).toHaveBeenCalledWith('ja-jp');
  });
});
