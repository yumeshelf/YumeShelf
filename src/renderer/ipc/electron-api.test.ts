import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AddonError } from '@yumeshelf/addons';
import { I18nError } from '@yumeshelf/i18n';
import { LibraryError } from '@yumeshelf/library';
import { TranslationError } from '@yumeshelf/translator';
import type { IpcMain } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createIpcRegistrar } from '../../main/ipc/router';
import { IpcDomainError, isIpcDomainError } from '../../shared/ipc-error';
import { formatSaveTooLargeError } from '../../shared/save-size-limit';
import type { ElectronAPI, IpcBridgeAPI } from '../../shared/types/ipc';
import { isCancellationError } from '../utils/errors';
import { createRendererElectronApi, ensureRendererElectronApi } from './electron-api';

describe('createRendererElectronApi & structuredClone round-trip', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function roundTrip(errToThrow: unknown): Promise<unknown> {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const ipcMain = {
      handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
        handlers.set(channel, handler);
      },
      on: vi.fn(),
    } as unknown as IpcMain;

    const indexHtmlPath = path.resolve('/app/dist/index.html');
    const registrar = createIpcRegistrar(ipcMain, {
      paths: { indexHtmlPath, saveEditorHtmlPath: path.resolve('/app/dist/save-editor.html') },
      platform: process.platform,
      isPackaged: true,
    });
    registrar.handle('get-app-version', async () => {
      throw errToThrow;
    });

    const bridge = {
      getAppVersion: async () =>
        structuredClone(
          await handlers.get('get-app-version')!({
            senderFrame: { url: pathToFileURL(indexHtmlPath).href },
          })
        ),
    } as unknown as IpcBridgeAPI;

    const api = createRendererElectronApi(bridge);
    try {
      await api.getAppVersion();
      return null;
    } catch (caught) {
      return caught;
    }
  }

  it('preserves all 5 package domains, SAVE_TOO_LARGE meta, MODEL_MISSING missingPairs, and AbortError across structuredClone', async () => {
    const { SaveCodecError } = await import('@yumeshelf/engine/types');
    const es3Req = await roundTrip(new SaveCodecError('ES3 password required', 'ES3_KEY_REQUIRED'));
    expect(isIpcDomainError(es3Req)).toBe(true);
    expect(es3Req).toMatchObject({
      code: 'ES3_KEY_REQUIRED',
      domain: 'engine',
      message: 'ES3 password required',
    });

    const es3Inv = await roundTrip(new SaveCodecError('Invalid ES3 password', 'ES3_KEY_INVALID'));
    expect(isIpcDomainError(es3Inv)).toBe(true);
    expect(es3Inv).toMatchObject({ code: 'ES3_KEY_INVALID', domain: 'engine' });

    const tooLarge = await roundTrip(
      new SaveCodecError(formatSaveTooLargeError(78_000_000, 67_108_864), 'PARSE_FAILED')
    );
    expect(isIpcDomainError(tooLarge)).toBe(true);
    expect(tooLarge).toMatchObject({
      code: 'SAVE_TOO_LARGE',
      domain: 'engine',
      meta: { actualBytes: 78_000_000, limitBytes: 67_108_864 },
    });

    const modelMissing = await roundTrip(
      new TranslationError('MODEL_MISSING', 'Missing models', { missingPairs: ['ja-en', 'en-vi'] })
    );
    expect(isIpcDomainError(modelMissing)).toBe(true);
    expect(modelMissing).toMatchObject({
      code: 'MODEL_MISSING',
      domain: 'translator',
      meta: { missingPairs: ['ja-en', 'en-vi'] },
    });

    const credMissing = await roundTrip(new AddonError('CREDENTIAL_MISSING', 'Missing key'));
    expect(isIpcDomainError(credMissing)).toBe(true);
    expect(credMissing).toMatchObject({ code: 'CREDENTIAL_MISSING', domain: 'addons' });

    const activeConflict = await roundTrip(
      new AddonError('TASK_GAME_ACTIVE_CONFLICT', 'Game active')
    );
    expect(isIpcDomainError(activeConflict)).toBe(true);
    expect(activeConflict).toMatchObject({ code: 'TASK_GAME_ACTIVE_CONFLICT', domain: 'addons' });

    const i18nErr = await roundTrip(new I18nError('INVALID_LANGUAGE_CODE', 'Bad code'));
    expect(isIpcDomainError(i18nErr)).toBe(true);
    expect(i18nErr).toMatchObject({ code: 'INVALID_LANGUAGE_CODE', domain: 'i18n' });

    const libErr = await roundTrip(new LibraryError('STORAGE_READ_FAILED', 'Read failed'));
    expect(isIpcDomainError(libErr)).toBe(true);
    expect(libErr).toMatchObject({ code: 'STORAGE_READ_FAILED', domain: 'library' });

    const abortErr = await roundTrip(new DOMException('Aborted', 'AbortError'));
    expect(isIpcDomainError(abortErr)).toBe(true);
    expect((abortErr as IpcDomainError).name).toBe('AbortError');
    expect((abortErr as IpcDomainError).code).toBe('IPC_ABORTED');
    expect(isCancellationError(abortErr)).toBe(true);

    // Explicitly verify IPC_ABORTED with generic name 'Error' still becomes name === 'AbortError'
    const coercedAbort = new IpcDomainError({
      code: 'IPC_ABORTED',
      domain: 'ipc',
      name: 'Error',
      message: 'aborted',
    });
    expect(coercedAbort.name).toBe('AbortError');
    expect(isCancellationError(coercedAbort)).toBe(true);
  });

  it('propagates IPC_DISALLOWED_SENDER_FRAME across structuredClone', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const ipcMain = {
      handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
        handlers.set(channel, handler);
      },
      on: vi.fn(),
    } as unknown as IpcMain;

    const registrar = createIpcRegistrar(ipcMain, {
      paths: { indexHtmlPath: '/app/index.html', saveEditorHtmlPath: '/app/save-editor.html' },
      platform: 'linux',
      isPackaged: true,
    });
    registrar.handle('get-app-version', () => '1.0.0');

    const api = createRendererElectronApi({
      getAppVersion: async () =>
        structuredClone(
          await handlers.get('get-app-version')!({ senderFrame: { url: 'https://evil.example' } })
        ),
    } as unknown as IpcBridgeAPI);

    await expect(api.getAppVersion()).rejects.toMatchObject({
      code: 'IPC_DISALLOWED_SENDER_FRAME',
      domain: 'ipc',
    });
  });

  it('ensureRendererElectronApi hydrates once and preserves pre-injected electronAPI', () => {
    const preInjected = { getAppVersion: vi.fn() } as unknown as ElectronAPI;
    const winWithExisting = {
      electronAPI: preInjected,
      __yumeshelfBridge: {
        getAppVersion: async () => ({ __yumeshelfIpc: 'ok' as const, data: '2.0.0' }),
      },
    } as unknown as Window;
    expect(ensureRendererElectronApi(winWithExisting)).toBe(preInjected);
    expect(winWithExisting.electronAPI).toBe(preInjected);

    const freshWin = {
      __yumeshelfBridge: {
        getAppVersion: async () => ({ __yumeshelfIpc: 'ok' as const, data: '2.0.0' }),
      },
    } as unknown as Window;
    const hydrated = ensureRendererElectronApi(freshWin);
    expect(hydrated).toBeDefined();
    expect(freshWin.electronAPI).toBe(hydrated);
    expect(ensureRendererElectronApi(freshWin)).toBe(hydrated);
  });
});
