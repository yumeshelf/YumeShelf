import { describe, expect, it, vi } from 'vitest';
import {
  isAllowedDevLoopbackHttpUrl,
  isLoopbackHostname,
  setupFeedResolver,
} from './feed-resolver';

describe('feed-resolver dev loopback feed support', () => {
  it('recognizes only exact loopback hostnames for dev HTTP URLs', () => {
    expect(isLoopbackHostname('127.0.0.1')).toBe(true);
    expect(isLoopbackHostname('localhost')).toBe(true);
    expect(isLoopbackHostname('LOCALHOST')).toBe(true);
    expect(isLoopbackHostname('[::1]')).toBe(true);
    expect(isLoopbackHostname('127.0.0.1.evil.com')).toBe(false);
    expect(isLoopbackHostname('example.com')).toBe(false);
    expect(isLoopbackHostname('0.0.0.0')).toBe(false);

    expect(isAllowedDevLoopbackHttpUrl(new URL('http://127.0.0.1:5505/latest.yml'))).toBe(true);
    expect(isAllowedDevLoopbackHttpUrl(new URL('http://localhost:5505'))).toBe(true);
    expect(isAllowedDevLoopbackHttpUrl(new URL('http://[::1]:5505'))).toBe(true);
    expect(isAllowedDevLoopbackHttpUrl(new URL('https://127.0.0.1:5505'))).toBe(false);
    expect(isAllowedDevLoopbackHttpUrl(new URL('http://evil.example.com:5505'))).toBe(false);
  });

  it('resolves dev feed URL from dev-app-update.yml when unpackaged with usesDevConfig', async () => {
    const readFileImpl = vi.fn(async (filePath: string) => {
      if (filePath.endsWith('dist\\dev-app-update.yml') || filePath.endsWith('dist/dev-app-update.yml')) {
        throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      }
      return 'provider: generic\nurl: http://127.0.0.1:5505/\nupdaterCacheDirName: yumeshelf-updater-dev\n';
    });

    const resolver = setupFeedResolver({
      startupNetworkTimeoutMs: 1000,
      appendVerboseUpdateLog: async () => {},
      isPackaged: false,
      devConfigPaths: ['D:/repo/dist/dev-app-update.yml', 'D:/repo/dev-app-update.yml'],
      readFileImpl,
    });

    const override = await resolver.resolveEffectiveFeedOverride({
      currentVersion: '3.6.2',
      runtime: { channel: 'development', provider: 'generic', supported: true, usesDevConfig: true },
    });

    expect(override).toEqual({
      channel: 'dev-local-feed',
      provider: 'generic',
      url: 'http://127.0.0.1:5505',
    });
    expect(readFileImpl).toHaveBeenCalledTimes(2);
  });

  it('prefers YUMESHELF_DEV_UPDATE_FEED_URL env when unpackaged and rejects non-loopback HTTP', async () => {
    const logs: string[] = [];
    const readFileImpl = vi.fn(async () => 'url: http://127.0.0.1:5505\n');

    const validResolver = setupFeedResolver({
      startupNetworkTimeoutMs: 1000,
      appendVerboseUpdateLog: async () => {},
      isPackaged: false,
      devConfigPaths: ['D:/repo/dev-app-update.yml'],
      devFeedUrlEnv: 'http://localhost:6000/',
      readFileImpl,
    });
    expect(
      await validResolver.resolveEffectiveFeedOverride({
        currentVersion: '3.6.2',
        runtime: { channel: 'development', provider: 'generic', supported: true, usesDevConfig: true },
      })
    ).toEqual({
      channel: 'dev-local-feed',
      provider: 'generic',
      url: 'http://localhost:6000',
    });
    expect(readFileImpl).not.toHaveBeenCalled();

    const rejectedResolver = setupFeedResolver({
      startupNetworkTimeoutMs: 1000,
      appendUpdateLog: async (msg) => { logs.push(msg); },
      appendVerboseUpdateLog: async () => {},
      isPackaged: false,
      devFeedUrlEnv: 'http://evil.example.com/feed',
    });
    expect(
      await rejectedResolver.resolveDevFeedOverride({
        runtime: { channel: 'development', provider: 'generic', supported: true, usesDevConfig: true },
      })
    ).toBeNull();
    expect(logs.some((line) => line.includes('rejected-url'))).toBe(true);
  });

  it('never resolves dev feed when isPackaged is true', async () => {
    const readFileImpl = vi.fn(async () => 'url: http://127.0.0.1:5505\n');
    const resolver = setupFeedResolver({
      startupNetworkTimeoutMs: 1000,
      appendVerboseUpdateLog: async () => {},
      isPackaged: true,
      devConfigPaths: ['D:/repo/dev-app-update.yml'],
      devFeedUrlEnv: 'http://127.0.0.1:5505',
      readFileImpl,
    });

    expect(
      await resolver.resolveDevFeedOverride({
        runtime: { channel: 'development', provider: 'generic', supported: true, usesDevConfig: true },
      })
    ).toBeNull();
    expect(readFileImpl).not.toHaveBeenCalled();
  });

  it('rejects non-loopback HTTP and non-HTTP schemes inside dev-app-update.yml', async () => {
    const logs: string[] = [];
    const resolver = setupFeedResolver({
      startupNetworkTimeoutMs: 1000,
      appendUpdateLog: async (msg) => { logs.push(msg); },
      appendVerboseUpdateLog: async () => {},
      isPackaged: false,
      devConfigPaths: ['D:/repo/dev-app-update.yml'],
      readFileImpl: async () => 'url: file:///C:/updates\n',
    });

    expect(
      await resolver.resolveDevFeedOverride({
        runtime: { channel: 'development', provider: 'generic', supported: true, usesDevConfig: true },
      })
    ).toBeNull();
    expect(logs.some((line) => line.includes('rejected-url'))).toBe(true);
  });
});
