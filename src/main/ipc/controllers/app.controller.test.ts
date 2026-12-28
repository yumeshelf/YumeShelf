import type { IpcMain } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DevAutoLaunchState } from '../../core/startup-config';
import { createIpcRegistrar } from '../router';
import { AppIpcController } from './app.controller';

const TEST_PATHS = {
  indexHtmlPath: '/app/dist/index.html',
  saveEditorHtmlPath: '/app/dist/save-editor.html',
};
const ALLOWED_EVENT = { senderFrame: { url: 'file:///app/dist/index.html' } };

function createAppHarness(overrides: {
  shell?: Record<string, unknown>;
  app?: Record<string, unknown>;
  startupServices?: Record<string, unknown>;
  appUpdateServices?: Record<string, unknown>;
  initialAutoLaunch?: DevAutoLaunchState;
  onSetMinimizeToTray?: (enabled: boolean) => void;
} = {}) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const onHandlers = new Map<string, (...args: unknown[]) => unknown>();
  const mockIpcMain = {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    }),
    on: vi.fn((channel: string, listener: (...args: unknown[]) => unknown) => {
      onHandlers.set(channel, listener);
    }),
  } as unknown as IpcMain;

  const ipcRegistrar = createIpcRegistrar(mockIpcMain, {
    paths: TEST_PATHS,
    platform: 'linux',
    isPackaged: Boolean(overrides.app?.isPackaged ?? true),
  });

  const controller = new AppIpcController({
    ipcMain: mockIpcMain,
    ipcRegistrar,
    paths: TEST_PATHS,
    platform: 'linux',
    app: overrides.app,
    shell: overrides.shell,
    startupServices: overrides.startupServices,
    appUpdateServices: overrides.appUpdateServices,
    initialAutoLaunch: overrides.initialAutoLaunch,
    onSetMinimizeToTray: overrides.onSetMinimizeToTray,
  } as never);
  controller.registerHandlers();

  return { handlers, onHandlers };
}

describe('AppIpcController (open-external-url)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('delegates valid https/http URLs to shell.openExternal and resolves { ok: true }', async () => {
    const mockShell = { openExternal: vi.fn(async () => {}) };
    const { handlers } = createAppHarness({ shell: mockShell });
    const res = await handlers.get('open-external-url')!(ALLOWED_EVENT, 'https://example.com');
    expect(res).toEqual({ __yumeshelfIpc: 'ok', data: { ok: true } });
    expect(mockShell.openExternal).toHaveBeenCalledWith('https://example.com/');
  });

  it('blocks unauthorized protocols with sanitized/redacted warnings and returns unauthorized-protocol', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mockShell = { openExternal: vi.fn(async () => {}) };
    const { handlers } = createAppHarness({ shell: mockShell });
    const handler = handlers.get('open-external-url')!;

    for (const url of [
      'file:///Users/alice/secret.txt?api_key=leak1234',
      'javascript:alert(1)',
      'data:text/html,hi',
    ]) {
      const res = await handler(ALLOWED_EVENT, url);
      expect(res).toEqual({ __yumeshelfIpc: 'ok', data: { ok: false, reason: 'unauthorized-protocol' } });
    }

    expect(mockShell.openExternal).not.toHaveBeenCalled();
    const logged = JSON.stringify(warnSpy.mock.calls);
    expect(logged).not.toContain('alice');
    expect(logged).not.toContain('leak1234');
    expect(logged).toContain('[REDACTED]');
  });

  it('handles malformed or non-string inputs safely and returns invalid-url', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mockShell = { openExternal: vi.fn(async () => {}) };
    const { handlers } = createAppHarness({ shell: mockShell });
    const handler = handlers.get('open-external-url')!;

    for (const bad of ['', null, undefined, 'not a url api_key=malformed99', 123]) {
      const res = await handler(ALLOWED_EVENT, bad);
      expect(res).toEqual({ __yumeshelfIpc: 'ok', data: { ok: false, reason: 'invalid-url' } });
    }

    expect(mockShell.openExternal).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalled();
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('malformed99');
  });

  it('catches shell.openExternal rejections, logs sanitized/redacted warning, and returns open-failed', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { handlers } = createAppHarness({
      shell: {
        openExternal: vi.fn(async () => {
          throw new Error('Failed at C:\\Users\\alice\\browser.exe api_key=openkey55');
        }),
      },
    });

    const res = await handlers.get('open-external-url')!(ALLOWED_EVENT, 'https://example.com/path');
    expect(res).toEqual({ __yumeshelfIpc: 'ok', data: { ok: false, reason: 'open-failed' } });
    const logged = JSON.stringify(warnSpy.mock.calls);
    expect(logged).not.toContain('alice');
    expect(logged).not.toContain('openkey55');
    expect(logged).toContain('<USER_DIR>');
    expect(logged).toContain('[REDACTED]');
  });
});

describe('AppIpcController (bootstrap-app)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('forwards only allowlisted language to bootstrapAppState and forwards deferredAppUpdateInstall + bootChecks modes to triggerBackgroundChecks', async () => {
    const bootstrapAppState = vi.fn<(...args: unknown[]) => Promise<Record<string, unknown>>>(async () => ({
      ok: true,
      deferredAppUpdateInstall: { pending: true },
      bootChecks: {
        appUpdatesMode: 'automatic',
        languagePackUpdatesMode: 'off',
      },
    }));
    const triggerBackgroundChecks = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
    const { handlers } = createAppHarness({
      startupServices: { bootstrapAppState, triggerBackgroundChecks },
    });
    const sender = { id: 1 };
    const maliciousPayload = JSON.parse(
      '{"language":"  JA_JP  ","appUpdatesMode":" AUTOMATIC ","languagePackUpdatesMode":"Off","extra":"drop","__proto__":{"polluted":true}}'
    ) as Record<string, unknown>;

    await handlers.get('bootstrap-app')!({ ...ALLOWED_EVENT, sender }, maliciousPayload);
    await new Promise((resolve) => setImmediate(resolve));

    expect(bootstrapAppState).toHaveBeenCalledWith(sender, { language: 'ja-jp' });
    expect(triggerBackgroundChecks).toHaveBeenCalledWith({
      deferredAppUpdateInstall: { pending: true },
      appUpdatesMode: 'automatic',
      languagePackUpdatesMode: 'off',
    });
    const received = bootstrapAppState.mock.calls[0][1] as Record<string, unknown>;
    expect(Object.keys(received)).toEqual(['language']);
    expect(Object.hasOwn(received, '__proto__')).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('drops non-object payloads, blank/overlong language inputs without throwing', async () => {
    const bootstrapAppState = vi.fn<(...args: unknown[]) => Promise<{ ok: boolean }>>(async () => ({ ok: true }));
    const triggerBackgroundChecks = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
    const { handlers } = createAppHarness({
      startupServices: { bootstrapAppState, triggerBackgroundChecks },
    });
    const handler = handlers.get('bootstrap-app')!;
    const sender = { id: 2 };

    const invalidInputs: unknown[] = [
      null,
      undefined,
      'ja',
      123,
      ['ja'],
      {
        language: '   ',
        appUpdatesMode: 'bogus',
        languagePackUpdatesMode: 'never',
      },
      {
        language: 'a'.repeat(257),
        appUpdatesMode: 42,
        languagePackUpdatesMode: null,
      },
    ];

    for (const input of invalidInputs) {
      bootstrapAppState.mockClear();
      triggerBackgroundChecks.mockClear();
      await handler({ ...ALLOWED_EVENT, sender }, input);
      await new Promise((resolve) => setImmediate(resolve));
      expect(bootstrapAppState).toHaveBeenCalledWith(sender, {});
      expect(triggerBackgroundChecks).toHaveBeenCalledWith({
        deferredAppUpdateInstall: undefined,
        appUpdatesMode: undefined,
        languagePackUpdatesMode: undefined,
      });
    }
  });

  it('catches async rejections and synchronous throws from triggerBackgroundChecks without unhandledRejection and logs redacted/sanitized warnings', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      const bootstrapAppState = vi.fn<(...args: unknown[]) => Promise<Record<string, unknown>>>(async () => ({
        bootChecks: { appUpdatesMode: 'notify', languagePackUpdatesMode: 'automatic' },
      }));
      const triggerBackgroundChecks = vi
        .fn<(...args: unknown[]) => Promise<void>>()
        .mockRejectedValueOnce(new Error('Failed /home/alice/cfg Authorization: Bearer topsecret-async'))
        .mockImplementationOnce(() => {
          throw new Error('Sync boom C:\\Users\\alice\\cfg Authorization: Bearer topsecret-sync');
        });

      const { handlers } = createAppHarness({
        startupServices: { bootstrapAppState, triggerBackgroundChecks },
      });
      const handler = handlers.get('bootstrap-app')!;
      const sender = { id: 3 };

      await handler({ ...ALLOWED_EVENT, sender }, {});
      await new Promise((resolve) => setImmediate(resolve));
      await Promise.resolve();
      await Promise.resolve();

      await handler({ ...ALLOWED_EVENT, sender }, {});
      await new Promise((resolve) => setImmediate(resolve));
      await Promise.resolve();
      await Promise.resolve();

      expect(unhandled).toEqual([]);
      expect(warnSpy).toHaveBeenCalledTimes(2);
      const logged = JSON.stringify(warnSpy.mock.calls);
      expect(logged).toContain('[REDACTED]');
      expect(logged).toContain('<USER_DIR>');
      expect(logged).not.toContain('alice');
      expect(logged).not.toContain('topsecret-async');
      expect(logged).not.toContain('topsecret-sync');
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

describe('AppIpcController (log-app-update-debug & set-auto-launch)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sanitizes, redacts, caps to 4096 chars, and handles circular/null/primitive payloads on log-app-update-debug', async () => {
    const logDebug = vi.fn<(message: string) => Promise<void>>(async () => {});
    const { handlers } = createAppHarness({ appUpdateServices: { logDebug } });
    const handler = handlers.get('log-app-update-debug')!;

    const circular: Record<string, unknown> = {
      note: 'Authorization: Bearer sec999 at /Users/alice/app',
    };
    circular.self = circular;

    for (const payload of [
      null,
      undefined,
      42,
      ['item', 'api_key=arrsecret'],
      circular,
      'x'.repeat(5000),
    ]) {
      await expect(handler(ALLOWED_EVENT, payload)).resolves.toEqual({
        __yumeshelfIpc: 'ok',
        data: { ok: true },
      });
    }

    expect(logDebug).toHaveBeenCalledTimes(6);
    const loggedCircular = logDebug.mock.calls[4][0] as string;
    expect(loggedCircular).toContain('[Circular]');
    expect(loggedCircular).toContain('[REDACTED]');
    expect(loggedCircular).toContain('<USER_DIR>');
    expect(loggedCircular).not.toContain('sec999');
    expect(loggedCircular).not.toContain('alice');

    const loggedOversized = logDebug.mock.calls[5][0] as string;
    expect(loggedOversized.length).toBe(4096);
  });

  it('sanitizes paths and redacts secrets on packaged set-auto-launch Error and non-Error throws', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const setLoginItemSettings = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('denied at C:\\Users\\alice\\login Authorization: Bearer tok123');
      })
      .mockImplementationOnce(() => {
        throw 'non-error api_key=strsecret /home/alice/x';
      });

    const { handlers } = createAppHarness({
      app: { isPackaged: true, setLoginItemSettings },
    });
    const handler = handlers.get('set-auto-launch')!;

    const res1 = await handler(ALLOWED_EVENT, 'on');
    expect(res1).toEqual({
      __yumeshelfIpc: 'ok',
      data: {
        success: false,
        error: 'denied at <USER_DIR>\\login Authorization: [REDACTED]',
      },
    });

    const res2 = await handler(ALLOWED_EVENT, 'on');
    expect(res2).toEqual({
      __yumeshelfIpc: 'ok',
      data: {
        success: false,
        error: 'non-error api_key=[REDACTED] <USER_DIR>/x',
      },
    });

    const logged = JSON.stringify(errorSpy.mock.calls);
    expect(logged).toContain('[REDACTED]');
    expect(logged).toContain('<USER_DIR>');
    expect(logged).not.toContain('alice');
    expect(logged).not.toContain('tok123');
    expect(logged).not.toContain('strsecret');
  });
});

describe('AppIpcController (startup autoLaunch & set-minimize-to-tray)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps devAutoLaunchState off and skips setLoginItemSettings when initialAutoLaunch is omitted', async () => {
    const setLoginItemSettings = vi.fn();
    const devHarness = createAppHarness({
      app: { isPackaged: false, setLoginItemSettings },
    });
    expect(await devHarness.handlers.get('get-auto-launch')!(ALLOWED_EVENT)).toEqual({
      __yumeshelfIpc: 'ok',
      data: 'off',
    });
    expect(setLoginItemSettings).not.toHaveBeenCalled();

    createAppHarness({
      app: { isPackaged: true, setLoginItemSettings },
    });
    expect(setLoginItemSettings).not.toHaveBeenCalled();
  });

  it('syncs explicit initialAutoLaunch in dev mode and packaged mode', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const setLoginItemSettings = vi.fn();

    const devHarness = createAppHarness({
      app: { isPackaged: false, setLoginItemSettings },
      initialAutoLaunch: 'minimized',
    });
    expect(await devHarness.handlers.get('get-auto-launch')!(ALLOWED_EVENT)).toEqual({
      __yumeshelfIpc: 'ok',
      data: 'minimized',
    });
    expect(setLoginItemSettings).not.toHaveBeenCalled();

    for (const [state, expected] of [
      ['off', { openAtLogin: false, args: [] }],
      ['on', { openAtLogin: true, args: [] }],
      ['minimized', { openAtLogin: true, args: ['--minimized'] }],
    ] as const) {
      setLoginItemSettings.mockClear();
      createAppHarness({
        app: { isPackaged: true, setLoginItemSettings },
        initialAutoLaunch: state,
      });
      expect(setLoginItemSettings).toHaveBeenCalledWith(expected);
    }
  });

  it('contains packaged startup setLoginItemSettings throws with redacted cause chain and still registers downstream handlers', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const setLoginItemSettings = vi.fn(() => {
      throw new Error('startup login denied at C:\\Users\\alice\\login api_key=rootsec1', {
        cause: new Error('inner cause /home/alice/autostart Authorization: Bearer innersec2'),
      });
    });

    const { handlers, onHandlers } = createAppHarness({
      app: { isPackaged: true, setLoginItemSettings },
      initialAutoLaunch: 'on',
    });

    expect(errorSpy).toHaveBeenCalledWith(
      '[AUTO-LAUNCH][STARTUP] Failed to sync autoLaunch settings:',
      expect.objectContaining({ errorChain: expect.any(Array) })
    );
    const logged = JSON.stringify(errorSpy.mock.calls);
    expect(logged).toContain('<USER_DIR>');
    expect(logged).toContain('[REDACTED]');
    expect(logged).not.toContain('alice');
    expect(logged).not.toContain('rootsec1');
    expect(logged).not.toContain('innersec2');

    for (const channel of [
      'get-app-version',
      'set-auto-launch',
      'get-auto-launch',
      'open-external-url',
      'bootstrap-app',
    ]) {
      expect(handlers.has(channel), `Expected handler ${channel} to be registered`).toBe(true);
    }
    expect(onHandlers.has('set-minimize-to-tray')).toBe(true);
  });

  it('guards set-minimize-to-tray by sender frame and coerces enabled to boolean', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onSetMinimizeToTray = vi.fn();
    const { onHandlers } = createAppHarness({ onSetMinimizeToTray });
    const listener = onHandlers.get('set-minimize-to-tray')!;
    expect(listener).toBeTypeOf('function');

    listener(undefined, true);
    listener({ senderFrame: { url: 'https://evil.example/index.html' } }, true);
    expect(onSetMinimizeToTray).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(2);

    listener(ALLOWED_EVENT, 1);
    listener(ALLOWED_EVENT, 0);
    expect(onSetMinimizeToTray).toHaveBeenNthCalledWith(1, true);
    expect(onSetMinimizeToTray).toHaveBeenNthCalledWith(2, false);
  });
});
