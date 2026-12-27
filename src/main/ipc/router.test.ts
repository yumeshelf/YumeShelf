import { pathToFileURL } from 'node:url';
import * as path from 'node:path';
import type { IpcMain } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createIpcRegistrar, IpcRouter } from './router';
import type { SenderGuardOptions } from './sender-guard';
import type { RegisterIpcOptions } from './types';

function createMockIpcMain() {
  const handleMap = new Map<string, (...args: unknown[]) => unknown>();
  const onMap = new Map<string, (...args: unknown[]) => unknown>();
  const ipcMain = {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handleMap.set(channel, handler);
    }),
    on: vi.fn((channel: string, listener: (...args: unknown[]) => unknown) => {
      onMap.set(channel, listener);
    }),
  } as unknown as IpcMain;
  return { ipcMain, handleMap, onMap };
}

describe('IpcRouter & createIpcRegistrar', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const indexHtmlPath = path.resolve('/app/dist/renderer/index.html');
  const saveEditorHtmlPath = path.resolve('/app/dist/renderer/save-editor.html');
  const guardOptions: SenderGuardOptions = {
    paths: { indexHtmlPath, saveEditorHtmlPath },
    platform: process.platform,
    isPackaged: true,
  };

  it('rejects untrusted or missing senderFrame across ALL registered handle and on channels', async () => {
    vi.stubEnv('VITE_DEV_SERVER_URL', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { ipcMain, handleMap, onMap } = createMockIpcMain();

    const router = new IpcRouter({
      app: { isPackaged: true, getVersion: () => '1.0.0', on: vi.fn() },
      ipcMain,
      appUpdateServices: {},
      categoryState: {},
      languagePackServices: {},
      libraryState: { resolveLibraryConfig: vi.fn(async () => ({ libraryPaths: [] })) },
      playtimeSessionManager: {},
      saveFolderResolver: { resolveSaveFolder: vi.fn() },
      saveEditorService: {},
      startupServices: {},
      defaultGamesDir: '/games',
      paths: { indexHtmlPath, saveEditorHtmlPath },
      platform: process.platform,
    } as unknown as RegisterIpcOptions);
    router.registerAll();

    expect(handleMap.size).toBeGreaterThan(20);
    expect(onMap.size).toBeGreaterThan(0);

    const badEvents = [
      undefined,
      {},
      { senderFrame: {} },
      { senderFrame: { url: 'https://evil.example/index.html' } },
      { senderFrame: { url: 'file:///other/app/index.html' } },
    ];

    for (const [channel, handler] of handleMap.entries()) {
      for (const badEvent of badEvents) {
        const res = await handler(badEvent);
        expect(res, `handle channel ${channel} must reject untrusted sender`).toMatchObject({
          __yumeshelfIpc: 'err',
          error: {
            code: 'IPC_DISALLOWED_SENDER_FRAME',
            domain: 'ipc',
          },
        });
      }
    }

    for (const [channel, listener] of onMap.entries()) {
      for (const badEvent of badEvents) {
        expect(() => listener(badEvent, null), `on channel ${channel} must fail closed`).not.toThrow();
      }
    }
  });

  it('allows both indexHtmlPath and saveEditorHtmlPath sender frames', async () => {
    vi.stubEnv('VITE_DEV_SERVER_URL', '');
    const { ipcMain, handleMap } = createMockIpcMain();
    const registrar = createIpcRegistrar(ipcMain, guardOptions);
    registrar.handle('get-app-version', () => '3.8.0');

    const handler = handleMap.get('get-app-version')!;
    const fromIndex = await handler({ senderFrame: { url: pathToFileURL(indexHtmlPath).href } });
    const fromSaveEditor = await handler({
      senderFrame: { url: pathToFileURL(saveEditorHtmlPath).href },
    });

    expect(fromIndex).toEqual({ __yumeshelfIpc: 'ok', data: '3.8.0' });
    expect(fromSaveEditor).toEqual({ __yumeshelfIpc: 'ok', data: '3.8.0' });
  });

  it('logs sanitized redacted cause chain on IPC_INTERNAL_ERROR while keeping wire payload clean', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { ipcMain, handleMap } = createMockIpcMain();
    const registrar = createIpcRegistrar(ipcMain, guardOptions);

    registrar.handle('get-app-version', async () => {
      const inner = new Error('inner token Authorization: Bearer super-secret-xyz at /Users/alice/secret.txt');
      throw new Error('outer boom at C:\\Users\\alice\\app.log Authorization: Bearer super-secret-xyz', {
        cause: inner,
      });
    });

    const handler = handleMap.get('get-app-version')!;
    const res = (await handler({
      senderFrame: { url: pathToFileURL(indexHtmlPath).href },
    })) as { __yumeshelfIpc: string; error: Record<string, unknown> };

    expect(res.__yumeshelfIpc).toBe('err');
    expect(res.error.code).toBe('IPC_INTERNAL_ERROR');
    expect(res.error).not.toHaveProperty('stack');
    expect(res.error).not.toHaveProperty('cause');
    expect(String(res.error.message)).toContain('[REDACTED]');
    expect(String(res.error.message)).toContain('<USER_DIR>');
    expect(String(res.error.message)).not.toContain('super-secret-xyz');
    expect(String(res.error.message)).not.toContain('alice');

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const [logPrefix, logPayload] = errorSpy.mock.calls[0] as [
      string,
      { code: string; errorChain: unknown[] }
    ];
    expect(logPrefix).toContain('[IPC][get-app-version]');
    expect(logPayload.code).toBe('IPC_INTERNAL_ERROR');
    expect(logPayload.errorChain.length).toBeGreaterThan(1);
    const serializedLog = JSON.stringify(logPayload);
    expect(serializedLog).toContain('[REDACTED]');
    expect(serializedLog).toContain('<USER_DIR>');
    expect(serializedLog).not.toContain('super-secret-xyz');
    expect(serializedLog).not.toContain('alice');
  });

  it('catches synchronous throws and async rejections inside send listeners safely', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { ipcMain, onMap } = createMockIpcMain();
    const registrar = createIpcRegistrar(ipcMain, guardOptions);

    registrar.on('open-folder', () => {
      throw new Error('sync boom /home/alice/x');
    });
    registrar.on('reveal-game', async () => {
      throw new Error('async boom api_key=topsecret123');
    });

    const allowed = { senderFrame: { url: pathToFileURL(indexHtmlPath).href } };
    expect(() => onMap.get('open-folder')!(allowed)).not.toThrow();
    expect(() => onMap.get('reveal-game')!(allowed, '/games/a')).not.toThrow();

    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(errorSpy).toHaveBeenCalledTimes(2);
    const combined = JSON.stringify(errorSpy.mock.calls);
    expect(combined).toContain('<USER_DIR>');
    expect(combined).toContain('[REDACTED]');
    expect(combined).not.toContain('alice');
    expect(combined).not.toContain('topsecret123');
  });
});
