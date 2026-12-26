import * as crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { downloadUpdate, type DownloadUpdateContext } from './download';
import type { UpdaterState, UpdaterStateFiles } from './state-files';
import type { DownloadFileOptions } from '../core/http-download';

const VALID_SHA512_BASE64 = crypto.createHash('sha512').update('test-installer').digest('base64');

function createHarness(overrides: {
  isPackaged: boolean;
  usesDevConfig: boolean;
  feedUrl: string | null;
  fileName?: string;
}) {
  const logs: string[] = [];
  const state: UpdaterState = {
    updater: null,
    latestUpdateInfo: null,
    latestDownloadedEvent: null,
    activeDownloadPromise: null,
    updaterFeedKey: null,
  };
  const stateFiles: UpdaterStateFiles = {
    clearDeferredInstallState: vi.fn(async () => {}),
    clearDownloadedState: vi.fn(async () => {}),
    getValidatedDeferredInstallState: vi.fn(async () => null),
    getValidatedDownloadedStateForVersion: vi.fn(async () => null),
    readDeferredInstallState: vi.fn(async () => null),
    readDownloadedState: vi.fn(async () => null),
    writeDeferredInstallState: vi.fn(async () => {}),
    writeDownloadedState: vi.fn(async () => {}),
  };
  const downloadFileImpl = vi.fn(async (_url: string, _dest: string, _opts?: DownloadFileOptions) => undefined);
  const fileName = overrides.fileName ?? 'YumeShelf-Setup-3.6.4.exe';

  const context: DownloadUpdateContext = {
    app: { isPackaged: overrides.isPackaged },
    releasePageUrl: 'https://github.com/yumeshelf/YumeShelf/releases/latest',
    updateCacheDir: 'C:\\Users\\Alice\\cache',
    state,
    stateFiles,
    emitStatus: vi.fn(),
    summarizeUpdateState: (payload) => ({
      available: true,
      canSelfUpdate: true,
      deferredUntilNextLaunch: false,
      downloadable: true,
      downloadReady: Boolean(payload?.downloadReady),
      releaseName: String(payload?.releaseName ?? 'YumeShelf 3.6.4'),
      releaseNotes: String(payload?.releaseNotes ?? ''),
      releaseUrl: String(payload?.releaseUrl ?? 'https://github.com/yumeshelf/YumeShelf/releases/latest'),
      selfApplicable: true,
      version: String(payload?.version ?? '3.6.4'),
    }),
    ensureDir: vi.fn(async () => {}),
    configureUpdaterFeed: vi.fn(async () => ({
      updater: { checkForUpdates: vi.fn(async () => null) },
      feedOverride: overrides.feedUrl
        ? { channel: 'dev-local-feed', provider: 'generic', url: overrides.feedUrl }
        : null,
    })),
    resolveRuntime: () => ({
      channel: overrides.usesDevConfig ? 'development' : 'nsis',
      provider: overrides.usesDevConfig ? 'generic' : 'github',
      supported: true,
      usesDevConfig: overrides.usesDevConfig,
    }),
    appendUpdateLog: async (msg) => { logs.push(msg); },
    checkForUpdates: vi.fn(async () => ({
      available: true,
      canSelfUpdate: true,
      channel: overrides.usesDevConfig ? 'development' : 'nsis',
      deferredUntilNextLaunch: false,
      downloadable: true,
      downloadReady: false,
      provider: overrides.usesDevConfig ? 'generic' : 'github',
      releaseName: 'YumeShelf 3.6.4',
      releaseNotes: '',
      releaseUrl: 'https://github.com/yumeshelf/YumeShelf/releases/latest',
      selfApplicable: true,
      version: '3.6.4',
      updateInfo: {
        version: '3.6.4',
        files: [{ url: fileName, sha512: VALID_SHA512_BASE64 }],
      },
    })),
    downloadFileImpl,
    targetPlatform: 'win32',
  };

  return { context, downloadFileImpl, logs };
}

describe('nsis-updater downloadUpdate loopback dev policy', () => {
  it('downloads from local loopback HTTP feed when unpackaged with usesDevConfig', async () => {
    const { context, downloadFileImpl } = createHarness({
      isPackaged: false,
      usesDevConfig: true,
      feedUrl: 'http://127.0.0.1:5505',
    });

    const result = await downloadUpdate(context);
    expect(result.ok).toBe(true);
    expect(downloadFileImpl).toHaveBeenCalledTimes(1);
    const [url, , opts] = downloadFileImpl.mock.calls[0] as [string, string, DownloadFileOptions];
    expect(url).toBe('http://127.0.0.1:5505/YumeShelf-Setup-3.6.4.exe');
    expect(opts.requireHttps).toBe(false);
    expect(opts.verifyDigest).toEqual({ algorithm: 'sha512', expected: VALID_SHA512_BASE64 });
  });

  it('rejects non-loopback HTTP even when unpackaged with usesDevConfig', async () => {
    const { context, downloadFileImpl } = createHarness({
      isPackaged: false,
      usesDevConfig: true,
      feedUrl: 'http://evil.example.com',
    });

    const result = await downloadUpdate(context);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('insecure-transport');
    expect(downloadFileImpl).not.toHaveBeenCalled();
  });

  it('rejects loopback HTTP when app is packaged', async () => {
    const { context, downloadFileImpl } = createHarness({
      isPackaged: true,
      usesDevConfig: true,
      feedUrl: 'http://127.0.0.1:5505',
    });

    const result = await downloadUpdate(context);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('insecure-transport');
    expect(downloadFileImpl).not.toHaveBeenCalled();
  });
});
