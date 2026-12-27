import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PostUpdateNotice } from './app-updates/post-update';
import { createStartupServices } from './startup';

const SAMPLE_NOTICE: PostUpdateNotice = {
  actionState: 'installed',
  available: false,
  deferredUntilNextLaunch: false,
  fromVersion: '3.6.2',
  installed: true,
  installedAt: '2026-12-26T12:00:00.000Z',
  releaseName: 'v3.7.0',
  releaseNotes: 'Notes',
  releaseUrl: 'https://github.com/yumeshelf/YumeShelf/releases/tag/v3.7.0',
  selfApplicable: true,
  version: '3.7.0',
};

const SAMPLE_LANGUAGE_STATE = {
  builtIn: [{ code: 'en', strings: { post_update_notification_title: 'Updated' } }],
  installed: [],
  locales: { en: { post_update_notification_title: 'Updated' } },
};

function createHarness(overrides: Record<string, any> = {}) {
  const notifyPostUpdateComplete = overrides.notifyPostUpdateComplete ?? vi.fn();
  const checkForAppUpdate =
    overrides.checkForAppUpdate ?? vi.fn(async () => ({ attempted: true, available: false }));
  const startAppUpdateDownload = overrides.startAppUpdateDownload ?? vi.fn(async () => ({ ok: true }));
  const logAppUpdateDebug = overrides.logAppUpdateDebug ?? vi.fn(async () => {});
  const fetchLanguageManifest =
    overrides.fetchLanguageManifest ??
    vi.fn(async () => ({ ok: false, offline: false, source: 'none' as const, manifest: null, error: null }));
  const applyLanguagePackUpdates =
    overrides.applyLanguagePackUpdates ?? vi.fn(async () => ({ installed: [], failed: [], state: null }));
  const webContents = {
    isDestroyed: vi.fn(() => false),
    send: vi.fn(),
  };

  const service = createStartupServices({
    app: { getVersion: () => '3.7.0' },
    consumePostUpdateMarker: vi.fn(async () => SAMPLE_NOTICE),
    prepareDeferredInstallOnLaunch: vi.fn(async () => ({ pending: false })),
    preparePlaytimeSessions: vi.fn(async () => {}),
    overlayPlaytimeSessions: <T extends object>(games: T[]) =>
      games.map((g) => ({ ...g, basePlaytime: 0, isRunning: false })),
    buildLanguageState: vi.fn(async () => SAMPLE_LANGUAGE_STATE as any),
    getLanguagePackUpdateCandidates: vi.fn(() => []),
    getCategoryTree: vi.fn(async () => []),
    loadGamesForConfig: vi.fn(async () => [{ gameKey: 'a' } as any]),
    resolveLibraryConfig: vi.fn(async () => ({ libraryPath: 'D:\\Games', libraryPaths: ['D:\\Games'], maxDepth: 3, autoLaunch: false, minimizeToTray: false })),
    startupNetworkTimeoutMs: 1000,
    ...overrides,
    checkForAppUpdate,
    startAppUpdateDownload,
    logAppUpdateDebug,
    applyLanguagePackUpdates,
    fetchLanguageManifest,
    notifyPostUpdateComplete,
  });

  return {
    service,
    notifyPostUpdateComplete,
    checkForAppUpdate,
    startAppUpdateDownload,
    logAppUpdateDebug,
    fetchLanguageManifest,
    applyLanguagePackUpdates,
    webContents,
  };
}

describe('startupServices post-update OS notification wiring', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('invokes notifyPostUpdateComplete once after library load with notice, languageState, and preferredLanguage', async () => {
    const { service, notifyPostUpdateComplete, webContents } = createHarness();

    const result = await service.bootstrapAppState(webContents, { language: 'ja' });

    expect(result.postUpdateNotice).toEqual(SAMPLE_NOTICE);
    expect(notifyPostUpdateComplete).toHaveBeenCalledTimes(1);
    expect(notifyPostUpdateComplete).toHaveBeenCalledWith({
      notice: SAMPLE_NOTICE,
      languageState: SAMPLE_LANGUAGE_STATE,
      preferredLanguage: 'ja',
    });
  });

  it('invokes notifyPostUpdateComplete once on unconfigured-library fallback', async () => {
    const { service, notifyPostUpdateComplete, webContents } = createHarness({
      resolveLibraryConfig: vi.fn(async () => null),
    });

    const result = await service.bootstrapAppState(webContents, null);

    expect(result.config).toBeNull();
    expect(result.postUpdateNotice).toEqual(SAMPLE_NOTICE);
    expect(notifyPostUpdateComplete).toHaveBeenCalledTimes(1);
    expect(notifyPostUpdateComplete).toHaveBeenCalledWith({
      notice: SAMPLE_NOTICE,
      languageState: SAMPLE_LANGUAGE_STATE,
    });
  });

  it('skips notifyPostUpdateComplete when deferredAppUpdateInstall.pending is true or postUpdateNotice is null', async () => {
    const deferredHarness = createHarness({
      prepareDeferredInstallOnLaunch: vi.fn(async () => ({ pending: true })),
    });
    const deferredResult = await deferredHarness.service.bootstrapAppState(
      deferredHarness.webContents,
      { language: 'en' }
    );
    expect(deferredResult.deferredAppUpdateInstall?.pending).toBe(true);
    expect(deferredHarness.notifyPostUpdateComplete).not.toHaveBeenCalled();

    const noNoticeHarness = createHarness({
      consumePostUpdateMarker: vi.fn(async () => null),
    });
    const noNoticeResult = await noNoticeHarness.service.bootstrapAppState(
      noNoticeHarness.webContents,
      { language: 'en' }
    );
    expect(noNoticeResult.postUpdateNotice).toBeNull();
    expect(noNoticeHarness.notifyPostUpdateComplete).not.toHaveBeenCalled();
  });

  it('logs a sanitized warning without rejecting when notifyPostUpdateComplete throws', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { service, webContents } = createHarness({
      notifyPostUpdateComplete: vi.fn(() => {
        throw new Error('Toast failed for C:\\Users\\alice\\app', {
          cause: new Error('OS rejected /Users/alice/notif'),
        });
      }),
    });

    const result = await service.bootstrapAppState(webContents, { language: 'vi' });

    expect(result.postUpdateNotice).toEqual(SAMPLE_NOTICE);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const serialized = JSON.stringify(warnSpy.mock.calls[0]);
    expect(serialized).not.toContain('alice');
    expect(serialized).toContain('<USER_DIR>');
    expect(serialized).toContain('OS rejected');
  });
});

describe('startupServices persisted update modes & deferred install gate', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('derives bootChecks update modes from resolveLibraryConfig on bootstrapAppState', async () => {
    const { service, webContents } = createHarness({
      resolveLibraryConfig: vi.fn(async () => ({
        libraryPath: 'D:\\Games',
        libraryPaths: ['D:\\Games'],
        maxDepth: 3,
        autoLaunch: false,
        minimizeToTray: false,
        appUpdatesMode: 'off',
        languagePackUpdatesMode: 'notify',
      })),
    });

    const result = await service.bootstrapAppState(webContents, { language: 'en' });
    expect(result.bootChecks.appUpdatesMode).toBe('off');
    expect(result.bootChecks.languagePackUpdatesMode).toBe('notify');
  });

  it('succeeds with default fallback bootChecks modes when resolveLibraryConfig rejects during deferred install and skips boot_checking_library_config', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { service, webContents } = createHarness({
      prepareDeferredInstallOnLaunch: vi.fn(async () => ({ pending: true })),
      resolveLibraryConfig: vi.fn(async () => {
        throw new Error('Corrupt DB at C:\\Users\\alice\\library_db.json');
      }),
    });

    const result = await service.bootstrapAppState(webContents, { language: 'en' });
    expect(result.deferredAppUpdateInstall?.pending).toBe(true);
    expect(result.bootChecks.appUpdatesMode).toBe('notify');
    expect(result.bootChecks.languagePackUpdatesMode).toBe('automatic');
    expect(
      webContents.send.mock.calls.some(
        (call) => call[0] === 'boot-status' && (call[1] as { key?: string }).key === 'boot_checking_library_config'
      )
    ).toBe(false);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(warnSpy.mock.calls[0]);
    expect(logged).toContain('<USER_DIR>');
    expect(logged).not.toContain('alice');
  });

  it('rethrows resolveLibraryConfig errors on non-deferred startup instead of falling through to unconfigured setup', async () => {
    const { service, webContents } = createHarness({
      resolveLibraryConfig: vi.fn(async () => {
        throw new Error('DB unreadable');
      }),
    });

    await expect(service.bootstrapAppState(webContents, { language: 'en' })).rejects.toThrow('DB unreadable');
    expect(
      webContents.send.mock.calls.some(
        (call) => call[0] === 'boot-status' && (call[1] as { key?: string }).key === 'boot_waiting_for_library_setup'
      )
    ).toBe(false);
  });

  it('suppresses app-update and language-pack network checks when modes are off, and never downloads on notify', async () => {
    const offHarness = createHarness();
    await offHarness.service.triggerBackgroundChecks({
      appUpdatesMode: 'off',
      languagePackUpdatesMode: 'off',
    });
    expect(offHarness.checkForAppUpdate).not.toHaveBeenCalled();
    expect(offHarness.startAppUpdateDownload).not.toHaveBeenCalled();
    expect(offHarness.fetchLanguageManifest).not.toHaveBeenCalled();

    const notifyHarness = createHarness({
      checkForAppUpdate: vi.fn(async () => ({
        attempted: true,
        available: true,
        downloadable: true,
        downloadReady: false,
      })),
    });
    await notifyHarness.service.triggerBackgroundChecks({
      appUpdatesMode: 'notify',
      languagePackUpdatesMode: 'off',
    });
    expect(notifyHarness.checkForAppUpdate).toHaveBeenCalledTimes(1);
    expect(notifyHarness.startAppUpdateDownload).not.toHaveBeenCalled();
  });

  it('falls back to resolveLibraryConfig when triggerBackgroundChecks is called without explicit modes', async () => {
    const harness = createHarness({
      resolveLibraryConfig: vi.fn(async () => ({
        libraryPath: 'D:\\Games',
        libraryPaths: ['D:\\Games'],
        maxDepth: 3,
        autoLaunch: false,
        minimizeToTray: false,
        appUpdatesMode: 'off',
        languagePackUpdatesMode: 'off',
      })),
    });

    await harness.service.triggerBackgroundChecks();
    expect(harness.checkForAppUpdate).not.toHaveBeenCalled();
    expect(harness.fetchLanguageManifest).not.toHaveBeenCalled();
  });

  it('triggers startAppUpdateDownload on automatic only when available && downloadable && !downloadReady', async () => {
    const readyHarness = createHarness({
      checkForAppUpdate: vi.fn(async () => ({
        attempted: true,
        available: true,
        downloadable: true,
        downloadReady: true,
      })),
    });
    await readyHarness.service.triggerBackgroundChecks({
      appUpdatesMode: 'automatic',
      languagePackUpdatesMode: 'off',
    });
    expect(readyHarness.startAppUpdateDownload).not.toHaveBeenCalled();

    const notDownloadableHarness = createHarness({
      checkForAppUpdate: vi.fn(async () => ({
        attempted: true,
        available: true,
        downloadable: false,
        downloadReady: false,
      })),
    });
    await notDownloadableHarness.service.triggerBackgroundChecks({
      appUpdatesMode: 'automatic',
      languagePackUpdatesMode: 'off',
    });
    expect(notDownloadableHarness.startAppUpdateDownload).not.toHaveBeenCalled();

    const okDownloadHarness = createHarness({
      checkForAppUpdate: vi.fn(async () => ({
        attempted: true,
        available: true,
        downloadable: true,
        downloadReady: false,
      })),
      startAppUpdateDownload: vi.fn(async () => ({ ok: true })),
    });
    await okDownloadHarness.service.triggerBackgroundChecks({
      appUpdatesMode: 'automatic',
      languagePackUpdatesMode: 'off',
    });
    expect(okDownloadHarness.startAppUpdateDownload).toHaveBeenCalledTimes(1);
    expect(
      okDownloadHarness.logAppUpdateDebug.mock.calls.some((call: unknown[]) =>
        String(call[0]).includes('download-failed')
      )
    ).toBe(false);
  });

  it('logs download-failed reason cleanly without rejecting when startAppUpdateDownload returns ok: false', async () => {
    const harness = createHarness({
      checkForAppUpdate: vi.fn(async () => ({
        attempted: true,
        available: true,
        downloadable: true,
        downloadReady: false,
      })),
      startAppUpdateDownload: vi.fn(async () => ({ ok: false, reason: 'disk-full' })),
    });

    await expect(
      harness.service.triggerBackgroundChecks({
        appUpdatesMode: 'automatic',
        languagePackUpdatesMode: 'off',
      })
    ).resolves.toBeUndefined();

    expect(harness.startAppUpdateDownload).toHaveBeenCalledTimes(1);
    expect(
      harness.logAppUpdateDebug.mock.calls.some(
        (call: unknown[]) => call[0] === 'triggerBackgroundChecks app-update download-failed reason=disk-full'
      )
    ).toBe(true);
  });

  it('suppresses checkForAppUpdate and startAppUpdateDownload when deferredAppUpdateInstall.pending is true', async () => {
    const harness = createHarness({
      checkForAppUpdate: vi.fn(async () => ({
        attempted: true,
        available: true,
        downloadable: true,
        downloadReady: false,
      })),
    });

    await harness.service.triggerBackgroundChecks({
      appUpdatesMode: 'automatic',
      languagePackUpdatesMode: 'off',
      deferredAppUpdateInstall: { pending: true },
    });

    expect(harness.checkForAppUpdate).not.toHaveBeenCalled();
    expect(harness.startAppUpdateDownload).not.toHaveBeenCalled();
  });

  it('redacts secrets and sanitizes user paths in app-update and language-pack error logs', async () => {
    const harness = createHarness({
      checkForAppUpdate: vi.fn(async () => {
        throw new Error('GET /home/alice/feed failed Authorization: Bearer secret-tok-42');
      }),
      fetchLanguageManifest: vi.fn(async () => {
        throw new Error('Manifest C:\\Users\\alice\\lang.json api_key=lang-secret-99');
      }),
    });

    await harness.service.triggerBackgroundChecks({
      appUpdatesMode: 'notify',
      languagePackUpdatesMode: 'automatic',
    });

    const combined = harness.logAppUpdateDebug.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
    expect(combined).toContain('<USER_DIR>');
    expect(combined).toContain('[REDACTED]');
    expect(combined).not.toContain('alice');
    expect(combined).not.toContain('secret-tok-42');
    expect(combined).not.toContain('lang-secret-99');
  });
});
