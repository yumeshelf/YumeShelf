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
  const notifyPostUpdateComplete = vi.fn();
  const webContents = {
    isDestroyed: vi.fn(() => false),
    send: vi.fn(),
  };

  const service = createStartupServices({
    app: { getVersion: () => '3.7.0' },
    checkForAppUpdate: vi.fn(async () => ({ attempted: true, available: false })),
    consumePostUpdateMarker: vi.fn(async () => SAMPLE_NOTICE),
    prepareDeferredInstallOnLaunch: vi.fn(async () => ({ pending: false })),
    preparePlaytimeSessions: vi.fn(async () => {}),
    overlayPlaytimeSessions: <T extends object>(games: T[]) =>
      games.map((g) => ({ ...g, basePlaytime: 0, isRunning: false })),
    logAppUpdateDebug: vi.fn(async () => {}),
    applyLanguagePackUpdates: vi.fn(async () => ({ installed: [], failed: [], state: null })),
    buildLanguageState: vi.fn(async () => SAMPLE_LANGUAGE_STATE as any),
    fetchLanguageManifest: vi.fn(async () => ({ ok: false, offline: false, source: 'none' as const, manifest: null, error: null })),
    getLanguagePackUpdateCandidates: vi.fn(() => []),
    getCategoryTree: vi.fn(async () => []),
    loadGamesForConfig: vi.fn(async () => [{ gameKey: 'a' } as any]),
    resolveLibraryConfig: vi.fn(async () => ({ libraryPath: 'D:\\Games', libraryPaths: ['D:\\Games'], maxDepth: 3, autoLaunch: false, minimizeToTray: false })),
    startupNetworkTimeoutMs: 1000,
    notifyPostUpdateComplete,
    ...overrides,
  });

  return { service, notifyPostUpdateComplete, webContents };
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
