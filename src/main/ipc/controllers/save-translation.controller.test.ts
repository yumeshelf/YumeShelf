import { afterEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { pathToFileURL } from 'node:url';

vi.mock('electron', () => ({
    app: undefined,
    BrowserWindow: undefined,
    dialog: undefined,
    shell: undefined,
}));

import { TranslationError } from '@yumeshelf/translator';
import { IpcDomainError, type IpcWireResponse } from '../../../shared/ipc-error';
import { createIpcRegistrar } from '../router';
import { SaveTranslationIpcController } from './save-translation.controller';

function unwrapForTest(
    fn: (...args: unknown[]) => Promise<IpcWireResponse<unknown>>,
    allowedUrl: string
) {
    return async (event: unknown, ...args: unknown[]) => {
        const effectiveEvent =
            event && typeof event === 'object' && !('senderFrame' in event)
                ? { ...(event as Record<string, unknown>), senderFrame: { url: allowedUrl } }
                : event;
        const res = await fn(effectiveEvent, ...args);
        if (res && typeof res === 'object' && '__yumeshelfIpc' in res) {
            if (res.__yumeshelfIpc === 'err') {
                throw new IpcDomainError(res.error);
            }
            return res.data;
        }
        return res;
    };
}

function createMockOrchestrator(overrides: Record<string, unknown> = {}) {
    return {
        translateBatch: vi.fn(async (texts: readonly string[]) => {
            const out: Record<string, string> = {};
            for (const t of texts) {
                out[t] = `T:${t}`;
            }
            return out;
        }),
        getConfigStatus: vi.fn(async () => ({
            config: { provider: 'google-gtx' as const },
            secretStatus: {
                persistenceMode: 'os-keychain' as const,
                configured: { azure: false, deepl: false, openai: false },
            },
        })),
        updateConfig: vi.fn(async (patch: { provider?: string; openai?: unknown; apiKey?: string; bergamot?: unknown }) => ({
            config: {
                provider: patch?.provider ?? 'google-gtx',
                ...(patch?.openai ? { openai: patch.openai } : {}),
                ...(patch?.bergamot ? { bergamot: patch.bergamot } : {}),
            },
            secretStatus: {
                persistenceMode: 'os-keychain' as const,
                configured: { azure: false, deepl: false, openai: Boolean(patch?.apiKey) },
            },
        })),
        testProvider: vi.fn(async () => ({ ok: true as const, latencyMs: 42 })),
        getCacheStats: vi.fn(async () => ({
            totalEntries: 12,
            totalBytes: 2048,
            languages: { ja: { entries: 12, bytes: 2048 } },
        })),
        clearCache: vi.fn(async () => {}),
        flushCache: vi.fn(async () => {}),
        ...overrides,
    };
}

function createEventSender() {
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    let destroyed = false;
    return {
        sender: {
            isDestroyed: vi.fn(() => destroyed),
            send: vi.fn(),
            once: vi.fn((ev: string, fn: (...args: unknown[]) => void) => {
                if (!listeners.has(ev)) listeners.set(ev, new Set());
                listeners.get(ev)!.add(fn);
            }),
            removeListener: vi.fn((ev: string, fn: (...args: unknown[]) => void) => {
                listeners.get(ev)?.delete(fn);
            }),
        },
        destroy: () => {
            destroyed = true;
            const set = listeners.get('destroyed');
            if (set) {
                for (const fn of [...set]) {
                    set.delete(fn);
                    fn();
                }
            }
        },
        listenerCount: (ev: string) => listeners.get(ev)?.size ?? 0,
    };
}

function createTranslationHarness(customOverrides: Record<string, unknown> = {}) {
    const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
    const rawHandlers = new Map<string, (...args: unknown[]) => Promise<IpcWireResponse<unknown>>>();
    const appListeners = new Map<string, (...args: unknown[]) => void>();
    const defaultSaveEditorHtml = path.resolve('/Projects/YumeShelf/dist/renderer/save-editor.html');
    const resolvedPaths = {
        preloadPath: 'preload.js',
        mainWindowIconPath: 'icon.png',
        indexHtmlPath: path.resolve('/Projects/YumeShelf/dist/renderer/index.html'),
        saveEditorHtmlPath: defaultSaveEditorHtml,
    };
    const allowedUrl = pathToFileURL(defaultSaveEditorHtml).href;

    const mockIpcMain = {
        handle: vi.fn((channel: string, handler: (...args: unknown[]) => Promise<IpcWireResponse<unknown>>) => {
            rawHandlers.set(channel, handler);
            handlers.set(channel, unwrapForTest(handler, allowedUrl));
        }),
        on: vi.fn(),
    };

    const mockApp = {
        on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
            appListeners.set(event, listener);
        }),
        emit: (event: string, ...args: unknown[]) => {
            appListeners.get(event)?.(...args);
        },
    };

    const ipcRegistrar = createIpcRegistrar(mockIpcMain as unknown as Electron.IpcMain, {
        paths: resolvedPaths,
        platform: process.platform,
        isPackaged: true,
    });

    const controller = new SaveTranslationIpcController({
        app: mockApp as unknown as Electron.App,
        ipcMain: mockIpcMain as unknown as Electron.IpcMain,
        ipcRegistrar,
        paths: resolvedPaths as never,
        saveEditorService: {} as never,
        ...customOverrides,
    } as never);
    controller.registerHandlers();

    return { controller, handlers, rawHandlers, allowedUrl, mockApp };
}

describe('SaveTranslationIpcController', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('save-editor:load-translations and save-editor:save-translations validate BCP-47, limits, prototype keys, and sanitize errors', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const mockSaveEditorService = {
            loadTranslations: vi.fn(async () => ({ 'hero/name': 'Hero' })),
            saveTranslations: vi.fn(async () => ({ ok: true })),
        };
        const { handlers } = createTranslationHarness({ saveEditorService: mockSaveEditorService });
        const loadHandler = handlers.get('save-editor:load-translations')!;
        const saveHandler = handlers.get('save-editor:save-translations')!;

        // Invalid BCP-47 returns {} cleanly with sanitized warn
        expect(await loadHandler({}, 'C:\\Users\\John Doe\\bad')).toEqual({});
        expect(warnSpy).toHaveBeenCalledWith(
            '[IPC][save-editor:load-translations] Invalid BCP-47 language tag:',
            expect.objectContaining({ lang: expect.not.stringContaining('John Doe') })
        );
        expect(await loadHandler({}, 'en-US')).toEqual({ 'hero/name': 'Hero' });

        // Empty translations -> { ok: true } without calling service
        expect(await saveHandler({}, { lang: 'en', translations: {} })).toEqual({ ok: true });
        expect(mockSaveEditorService.saveTranslations).not.toHaveBeenCalled();

        // > 10,000 entries rejected
        const huge: Record<string, string> = {};
        for (let i = 0; i < 10001; i++) huge[`k${i}`] = 'v';
        expect(await saveHandler({}, { lang: 'en', translations: huge })).toEqual({
            ok: false,
            error: 'invalid-payload',
        });

        // All entries stripped (prototype keys / oversized key or value)
        const allBad = JSON.parse('{"__proto__":"x","constructor":"y"}');
        allBad['k'.repeat(301)] = 'ok';
        allBad['ok'] = 'v'.repeat(4097);
        expect(await saveHandler({}, { lang: 'en', translations: allBad })).toEqual({
            ok: false,
            error: 'invalid-payload',
        });

        // Slashes allowed in variable keys
        expect(
            await saveHandler({}, { lang: 'ja', translations: { 'hero/hp': 'HP', constructor: 'bad' } })
        ).toEqual({ ok: true });
        expect(mockSaveEditorService.saveTranslations).toHaveBeenCalledWith('ja', { 'hero/hp': 'HP' });

        // Service rejection is caught, logged, and sanitized
        mockSaveEditorService.saveTranslations.mockRejectedValueOnce(
            new Error('EACCES: C:\\Users\\John Doe\\translations.json denied')
        );
        const failRes = (await saveHandler({}, { lang: 'ja', translations: { 'hero/hp': 'HP' } })) as {
            ok: boolean;
            error: string;
        };
        expect(failRes.ok).toBe(false);
        expect(failRes.error).not.toContain('John Doe');
        expect(failRes.error).toContain('<USER_DIR>');
        expect(errSpy).toHaveBeenCalledWith(
            '[IPC][save-editor:save-translations] Save translations failed:',
            expect.objectContaining({
                lang: 'ja',
                error: expect.not.stringContaining('John Doe'),
            })
        );
    });

    it('rejects legacy positional and non-plain-object payloads on save-editor:translate-batch with invalid-payload', async () => {
        const orchestrator = createMockOrchestrator();
        const { handlers } = createTranslationHarness({ saveEditorTranslationOrchestrator: orchestrator });
        const handler = handlers.get('save-editor:translate-batch')!;

        await expect(handler({}, ['hello'], 'ja')).rejects.toThrow('invalid-payload');
        await expect(handler({}, ['hello'], 'ja', { jobId: 'legacy' })).rejects.toThrow('invalid-payload');
        await expect(handler({}, [], 'ja')).rejects.toThrow('invalid-payload');
        await expect(handler({}, null)).rejects.toThrow('invalid-payload');
        await expect(handler({}, undefined)).rejects.toThrow('invalid-payload');
        await expect(handler({}, 'hello')).rejects.toThrow('invalid-payload');
        await expect(handler({}, 123)).rejects.toThrow('invalid-payload');
        expect(orchestrator.translateBatch).not.toHaveBeenCalled();
    });

    it('returns {} immediately on empty texts without calling orchestrator', async () => {
        const orchestrator = createMockOrchestrator();
        const { handlers } = createTranslationHarness({ saveEditorTranslationOrchestrator: orchestrator });
        const handler = handlers.get('save-editor:translate-batch')!;

        expect(await handler({}, { texts: [], targetLang: 'ja' })).toEqual({});
        expect(orchestrator.translateBatch).not.toHaveBeenCalled();
    });

    it('validates canonical object payloads, BCP-47 targetLang, jobId, and DoS batch bounds', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const orchestrator = createMockOrchestrator();
        const { handlers } = createTranslationHarness({ saveEditorTranslationOrchestrator: orchestrator });
        const handler = handlers.get('save-editor:translate-batch')!;

        for (const bad of [null, 123, 'hello', ['ok', 42]]) {
            await expect(handler({}, { texts: bad, targetLang: 'ja' })).rejects.toThrow('invalid-texts-array');
        }

        for (const badLang of ['', 'english', '123', 'ja/en', null, undefined]) {
            await expect(handler({}, { texts: ['hello'], targetLang: badLang })).rejects.toThrow('invalid-target-lang');
        }

        // Invalid jobId bounds
        await expect(handler({}, { texts: ['hello'], targetLang: 'ja', options: { jobId: '' } })).rejects.toThrow('invalid-job-id');
        await expect(handler({}, { texts: ['hello'], targetLang: 'ja', options: { jobId: '   ' } })).rejects.toThrow('invalid-job-id');
        await expect(handler({}, { texts: ['hello'], targetLang: 'ja', options: { jobId: 'j'.repeat(129) } })).rejects.toThrow('invalid-job-id');

        // > 10_000 items
        await expect(
            handler({}, { texts: Array.from({ length: 10_001 }, () => 'a'), targetLang: 'ja' })
        ).rejects.toThrow('batch-query-too-large');
        // custom maxBatchSize
        await expect(
            handler({}, { texts: ['a', 'b', 'c'], targetLang: 'ja', options: { maxBatchSize: 2 } })
        ).rejects.toThrow('batch-query-too-large');
        // single string > 500 chars
        await expect(handler({}, { texts: ['x'.repeat(501)], targetLang: 'ja' })).rejects.toThrow('batch-query-too-large');

        expect(orchestrator.translateBatch).not.toHaveBeenCalled();

        // Canonical object payload clamps timeoutMs to <= 600_000
        const res = await handler({}, { texts: ['hello'], targetLang: 'ja', options: { jobId: 'job-1', timeoutMs: 999_999 } });
        expect(res).toEqual({ hello: 'T:hello' });
        expect(orchestrator.translateBatch).toHaveBeenCalledTimes(1);
        expect(orchestrator.translateBatch).toHaveBeenCalledWith(
            ['hello'],
            'ja',
            expect.objectContaining({ timeoutMs: 600_000 })
        );
        expect(warnSpy).toHaveBeenCalled();
    });

    it('forwards save-editor:translate-progress events and strips DANGEROUS_RECORD_KEYS from progress and final results', async () => {
        const ev = createEventSender();
        const orchestrator = createMockOrchestrator({
            translateBatch: vi.fn(
                async (
                    _texts: readonly string[],
                    _lang: string,
                    opts: { onProgress?: (p: Record<string, unknown>) => void }
                ) => {
                    opts.onProgress?.({
                        completed: 1,
                        total: 2,
                        status: 'translating',
                        partialTranslations: Object.assign(Object.create(null), {
                            hello: 'こんにちは',
                            __proto__: 'evil',
                            constructor: 'evil',
                            prototype: 'evil',
                        }),
                    });
                    return Object.assign(Object.create(null), {
                        hello: 'こんにちは',
                        __proto__: 'evil',
                        constructor: 'evil',
                        prototype: 'evil',
                    });
                }
            ),
        });

        const { handlers } = createTranslationHarness({ saveEditorTranslationOrchestrator: orchestrator });
        const handler = handlers.get('save-editor:translate-batch')!;

        const res = (await handler(
            { sender: ev.sender },
            { texts: ['hello'], targetLang: 'ja', options: { jobId: 'job-prog' } }
        )) as Record<string, string>;
        expect(res).toEqual({ hello: 'こんにちは' });
        expect(Object.prototype.hasOwnProperty.call(res, '__proto__')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(res, 'constructor')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(res, 'prototype')).toBe(false);

        expect(ev.sender.send).toHaveBeenCalledWith(
            'save-editor:translate-progress',
            expect.objectContaining({
                jobId: 'job-prog',
                completed: 1,
                total: 2,
                status: 'translating',
                partialTranslations: { hello: 'こんにちは' },
            })
        );
        const sentPartial = ev.sender.send.mock.calls[0][1].partialTranslations;
        expect(Object.prototype.hasOwnProperty.call(sentPartial, '__proto__')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(sentPartial, 'constructor')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(sentPartial, 'prototype')).toBe(false);
    });

    it('supports save-editor:cancel-translate, duplicate jobId replacement, window-destroy abort, before-quit abort, and sender cleanup', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const signals: AbortSignal[] = [];
        const hangingOrchestrator = createMockOrchestrator({
            translateBatch: vi.fn((_texts: readonly string[], _lang: string, opts: { signal: AbortSignal }) => {
                const sig = opts.signal;
                signals.push(sig);
                return new Promise<Record<string, string>>((_resolve, reject) => {
                    if (sig.aborted) {
                        reject(new DOMException('Aborted', 'AbortError'));
                        return;
                    }
                    sig.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
                });
            }),
        });

        const { handlers, mockApp } = createTranslationHarness({ saveEditorTranslationOrchestrator: hangingOrchestrator });
        const translate = handlers.get('save-editor:translate-batch')!;
        const cancel = handlers.get('save-editor:cancel-translate')!;

        // Invalid / unknown / oversized jobIds resolve { cancelled: false }
        expect(await cancel({}, {})).toEqual({ cancelled: false });
        expect(await cancel({}, { jobId: '' })).toEqual({ cancelled: false });
        expect(await cancel({}, { jobId: 123 })).toEqual({ cancelled: false });
        expect(await cancel({}, { jobId: 'j'.repeat(129) })).toEqual({ cancelled: false });
        expect(await cancel({}, { jobId: 'unknown-job' })).toEqual({ cancelled: false });

        // Duplicate jobId replacement aborts job1 while keeping job2 cancellable
        const ev1 = createEventSender();
        const ev2 = createEventSender();
        const job1 = translate({ sender: ev1.sender }, { texts: ['hello'], targetLang: 'ja', options: { jobId: 'job-dup' } });
        await vi.waitFor(() => expect(signals.length).toBe(1));

        const job2 = translate({ sender: ev2.sender }, { texts: ['world'], targetLang: 'ja', options: { jobId: 'job-dup' } });
        await vi.waitFor(() => expect(signals.length).toBe(2));

        expect(signals[0].aborted).toBe(true);
        await expect(job1).rejects.toMatchObject({ name: 'AbortError' });
        expect(ev1.listenerCount('destroyed')).toBe(0);

        expect(signals[1].aborted).toBe(false);
        expect(await cancel({}, { jobId: 'job-dup' })).toEqual({ cancelled: true });
        expect(signals[1].aborted).toBe(true);
        await expect(job2).rejects.toMatchObject({ name: 'AbortError' });
        expect(ev2.listenerCount('destroyed')).toBe(0);
        expect(await cancel({}, { jobId: 'job-dup' })).toEqual({ cancelled: false });

        // Window destruction mid-flight aborts and cleans up
        const evDestroy = createEventSender();
        const destroyJob = translate({ sender: evDestroy.sender }, { texts: ['hi'], targetLang: 'ja', options: { jobId: 'job-win' } });
        await vi.waitFor(() => expect(signals.length).toBe(3));
        evDestroy.destroy();
        await expect(destroyJob).rejects.toMatchObject({ name: 'AbortError' });
        expect(await cancel({}, { jobId: 'job-win' })).toEqual({ cancelled: false });

        // App before-quit aborts all active translations immediately
        const evQuit = createEventSender();
        const quitJob = translate({ sender: evQuit.sender }, { texts: ['bye'], targetLang: 'ja', options: { jobId: 'job-quit' } });
        await vi.waitFor(() => expect(signals.length).toBe(4));
        mockApp.emit('before-quit');
        expect(signals[3].aborted).toBe(true);
        await expect(quitJob).rejects.toMatchObject({ name: 'AbortError' });
        expect(evQuit.listenerCount('destroyed')).toBe(0);
    });

    it('registers and validates the 5 translation config, test, and cache IPC handlers with secret redaction via console spies', async () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const orchestrator = createMockOrchestrator();
        const { handlers } = createTranslationHarness({ saveEditorTranslationOrchestrator: orchestrator });

        const getConfig = handlers.get('save-editor:get-translation-config')!;
        const updateConfig = handlers.get('save-editor:update-translation-config')!;
        const testProvider = handlers.get('save-editor:test-translation-provider')!;
        const getCacheStats = handlers.get('save-editor:get-translation-cache-stats')!;
        const clearCache = handlers.get('save-editor:clear-translation-cache')!;

        expect(getConfig).toBeTypeOf('function');
        expect(updateConfig).toBeTypeOf('function');
        expect(testProvider).toBeTypeOf('function');
        expect(getCacheStats).toBeTypeOf('function');
        expect(clearCache).toBeTypeOf('function');

        // get-translation-config flattens secretStatus
        expect(await getConfig({})).toEqual({
            config: { provider: 'google-gtx' },
            persistenceMode: 'os-keychain',
            configured: { azure: false, deepl: false, openai: false },
        });

        // update-translation-config happy path (allows loopback HTTP for openai)
        const updated = await updateConfig({}, {
            provider: 'openai',
            openai: { baseUrl: 'http://localhost:11434/v1', model: 'llama3' },
            apiKey: 'sk-test-secret-1234',
        });
        expect(updated).toEqual({
            config: { provider: 'openai', openai: { baseUrl: 'http://localhost:11434/v1', model: 'llama3' } },
            persistenceMode: 'os-keychain',
            configured: { azure: false, deepl: false, openai: true },
        });

        // update-translation-config rejects invalid ingress
        await expect(updateConfig({}, null)).rejects.toThrow('invalid-payload');
        await expect(updateConfig({}, { provider: 'unknown-engine' })).rejects.toThrow('invalid-provider');
        await expect(updateConfig({}, { apiKey: 'bad\nkey' })).rejects.toThrow('invalid-api-key');
        await expect(updateConfig({}, { azure: { region: 'eastus', endpoint: 'http://127.0.0.1:8080' } })).rejects.toThrow();

        // test-translation-provider supports undefined payload (probe saved config) and draft payload
        expect(await testProvider({}, undefined)).toEqual({ ok: true, latencyMs: 42 });
        expect(orchestrator.testProvider).toHaveBeenCalledWith(undefined);

        const badUrlRes = (await testProvider({}, {
            provider: 'openai',
            openai: { baseUrl: 'ftp://evil.example', model: 'gpt-4o-mini' },
        })) as { ok: boolean };
        expect(badUrlRes.ok).toBe(false);

        // Secret redaction when updateConfig or testProvider throws containing raw apiKey
        const secretValue = 'sk-super-secret-value-9999';
        orchestrator.updateConfig.mockRejectedValueOnce(new Error(`Upstream rejected key ${secretValue}`));
        await expect(updateConfig({}, { provider: 'openai', apiKey: secretValue })).rejects.toThrow(/\[REDACTED\]/);
        expect(JSON.stringify(errSpy.mock.calls)).not.toContain(secretValue);

        errSpy.mockClear();
        orchestrator.testProvider.mockRejectedValueOnce(new Error(`Auth failed for ${secretValue}`));
        const failedTest = (await testProvider({}, { provider: 'openai', apiKey: secretValue })) as {
            ok: boolean;
            message?: string;
        };
        expect(failedTest.ok).toBe(false);
        expect(failedTest.message).not.toContain(secretValue);
        expect(JSON.stringify(errSpy.mock.calls)).not.toContain(secretValue);

        // Cache stats & clear cache
        expect(await getCacheStats({}, undefined)).toEqual({
            totalEntries: 12,
            totalBytes: 2048,
            languages: { ja: { entries: 12, bytes: 2048 } },
        });
        await expect(getCacheStats({}, 'not/valid')).rejects.toThrow('invalid-target-lang');

        expect(await clearCache({}, 'ja')).toEqual({ ok: true, clearedEntries: 12 });
        expect(orchestrator.clearCache).toHaveBeenCalledWith('ja');
        expect(await clearCache({}, 'not/valid')).toEqual({ ok: false, error: 'invalid-target-lang' });
    });

    it('save-editor:test-translation-provider preserves MODEL_MISSING and WORKER_CRASHED error codes', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const testProvider = vi
            .fn()
            .mockResolvedValueOnce({
                ok: false,
                code: 'MODEL_MISSING',
                error: 'Missing local models: ja-en',
            })
            .mockResolvedValueOnce({
                ok: false,
                code: 'WORKER_CRASHED',
                error: 'Worker exited with code 1',
            })
            .mockRejectedValueOnce(
                new TranslationError('MODEL_MISSING', 'Missing model under C:\\Users\\alice\\AppData\\models', {
                    missingPairs: ['ja-en'],
                })
            )
            .mockRejectedValueOnce(new TranslationError('WORKER_CRASHED', 'Worker crashed'));

        const { handlers } = createTranslationHarness({
            saveEditorTranslationOrchestrator: { testProvider },
        });
        const handler = handlers.get('save-editor:test-translation-provider')!;

        expect(await handler({}, { provider: 'bergamot' })).toEqual({
            ok: false,
            errorCode: 'MODEL_MISSING',
            message: 'Missing local models: ja-en',
        });

        expect(await handler({}, { provider: 'bergamot' })).toEqual({
            ok: false,
            errorCode: 'WORKER_CRASHED',
            message: 'Worker exited with code 1',
        });

        const thrownMissing = (await handler({}, { provider: 'bergamot' })) as {
            ok: boolean;
            errorCode: string;
            message: string;
        };
        expect(thrownMissing.ok).toBe(false);
        expect(thrownMissing.errorCode).toBe('MODEL_MISSING');
        expect(thrownMissing.message).not.toContain('alice');
        expect(thrownMissing.message).toContain('<USER_DIR>');

        expect(await handler({}, { provider: 'bergamot' })).toEqual({
            ok: false,
            errorCode: 'WORKER_CRASHED',
            message: 'Worker crashed',
        });
    });

    it('save-editor:translate-batch encodes TranslationError wire payload with missingPairs and sanitized paths', async () => {
        const translateBatch = vi
            .fn()
            .mockRejectedValueOnce(
                new TranslationError(
                    'MODEL_MISSING',
                    'Missing models in C:\\Users\\alice\\AppData\\Local\\bergamot',
                    { missingPairs: ['ja-en', 'en-vi'] }
                )
            )
            .mockRejectedValueOnce(new TranslationError('WORKER_CRASHED', 'Bergamot worker crashed'));

        const { rawHandlers, allowedUrl } = createTranslationHarness({
            saveEditorTranslationOrchestrator: { translateBatch },
        });
        const handler = rawHandlers.get('save-editor:translate-batch')!;

        const missingEnv = await handler(
            { senderFrame: { url: allowedUrl } },
            { texts: ['勇者'], targetLang: 'vi' }
        );
        expect(missingEnv).toMatchObject({
            __yumeshelfIpc: 'err',
            error: {
                code: 'MODEL_MISSING',
                domain: 'translator',
                message: expect.stringContaining('<USER_DIR>'),
                meta: { missingPairs: ['ja-en', 'en-vi'] },
            },
        });
        if (missingEnv.__yumeshelfIpc === 'err') {
            expect(missingEnv.error.message).not.toContain('alice');
        }

        const crashedEnv = await handler(
            { senderFrame: { url: allowedUrl } },
            { texts: ['勇者'], targetLang: 'en' }
        );
        expect(crashedEnv).toMatchObject({
            __yumeshelfIpc: 'err',
            error: {
                code: 'WORKER_CRASHED',
                domain: 'translator',
                message: 'Bergamot worker crashed',
            },
        });
    });

    it('save-editor:update-translation-config forwards valid bergamot.idleTimeoutMs and rejects invalid boundary values', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const updateConfig = vi.fn(async (patch: { provider?: string; bergamot?: unknown }) => ({
            config: {
                provider: patch.provider ?? 'bergamot',
                ...(patch.bergamot ? { bergamot: patch.bergamot } : {}),
            },
            secretStatus: {
                persistenceMode: 'os-keychain' as const,
                configured: { azure: false, deepl: false, openai: false },
            },
        }));

        const { handlers } = createTranslationHarness({
            saveEditorTranslationOrchestrator: { updateConfig },
        });
        const handler = handlers.get('save-editor:update-translation-config')!;

        const okRes = (await handler({}, { provider: 'bergamot', bergamot: { idleTimeoutMs: 120_000 } })) as {
            config: unknown;
        };
        expect(updateConfig).toHaveBeenCalledTimes(1);
        expect(updateConfig).toHaveBeenCalledWith({
            provider: 'bergamot',
            bergamot: { idleTimeoutMs: 120_000 },
        });
        expect(okRes.config).toEqual({
            provider: 'bergamot',
            bergamot: { idleTimeoutMs: 120_000 },
        });

        updateConfig.mockClear();

        for (const badPayload of [
            { provider: 'bergamot', bergamot: { idleTimeoutMs: -1 } },
            { provider: 'bergamot', bergamot: { idleTimeoutMs: 0 } },
            { provider: 'bergamot', bergamot: { idleTimeoutMs: Number.NaN } },
            { provider: 'bergamot', bergamot: { idleTimeoutMs: Number.POSITIVE_INFINITY } },
            { provider: 'bergamot', bergamot: { idleTimeoutMs: Number.NEGATIVE_INFINITY } },
            { provider: 'bergamot', bergamot: { idleTimeoutMs: '120000' } },
            { provider: 'bergamot', bergamot: { idleTimeoutMs: null } },
            { provider: 'bergamot', bergamot: 'invalid' },
            { provider: 'bergamot', bergamot: null },
            { provider: 'bergamot', bergamot: [] },
        ]) {
            await expect(handler({}, badPayload)).rejects.toThrow('invalid-payload');
        }
        expect(updateConfig).not.toHaveBeenCalled();
    });

    it('save-editor:update-translation-config accepts valid bergamot.concurrency 1..4 and rejects invalid values', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const updateConfig = vi.fn(async (patch: { provider?: string; bergamot?: unknown }) => ({
            config: {
                provider: patch.provider ?? 'bergamot',
                ...(patch.bergamot ? { bergamot: patch.bergamot } : {}),
            },
            secretStatus: {
                persistenceMode: 'os-keychain' as const,
                configured: { azure: false, deepl: false, openai: false },
            },
        }));

        const { handlers } = createTranslationHarness({
            saveEditorTranslationOrchestrator: { updateConfig },
        });
        const handler = handlers.get('save-editor:update-translation-config')!;

        for (const valid of [1, 2, 3, 4]) {
            updateConfig.mockClear();
            const res = (await handler({}, { provider: 'bergamot', bergamot: { concurrency: valid } })) as {
                config: unknown;
            };
            expect(updateConfig).toHaveBeenCalledTimes(1);
            expect(updateConfig).toHaveBeenCalledWith({
                provider: 'bergamot',
                bergamot: { concurrency: valid },
            });
            expect(res.config).toEqual({
                provider: 'bergamot',
                bergamot: { concurrency: valid },
            });
        }

        updateConfig.mockClear();
        for (const invalid of [
            0,
            -0,
            -1,
            5,
            1.5,
            '2',
            Number.NaN,
            Number.POSITIVE_INFINITY,
            Number.NEGATIVE_INFINITY,
            null,
        ]) {
            await expect(handler({}, { provider: 'bergamot', bergamot: { concurrency: invalid } })).rejects.toThrow(
                'invalid-payload'
            );
        }
        expect(updateConfig).not.toHaveBeenCalled();
    });

    it('redacts secrets and user paths in clear-translation-cache, load-translations, save-translations, and update-translation-config', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const secret = 'Authorization: Bearer outcome-secret-77';
        const rawErr = new Error(`boom at C:\\Users\\alice\\save.json ${secret}`, {
            cause: new Error('inner /home/alice/x api_key=inner-secret-88'),
        });
        const opaqueSecret = 'opaque-custom-provider-key-9999';

        const { rawHandlers, allowedUrl } = createTranslationHarness({
            saveEditorService: {
                loadTranslations: vi.fn(async () => {
                    throw rawErr;
                }),
                saveTranslations: vi.fn(async () => {
                    throw rawErr;
                }),
            },
            saveEditorTranslationOrchestrator: {
                getCacheStats: vi.fn(async () => {
                    throw rawErr;
                }),
                clearCache: vi.fn(async () => {
                    throw rawErr;
                }),
                updateConfig: vi.fn(async () => {
                    throw new TranslationError('AUTH_FAILED', `bad key ${opaqueSecret} /Users/alice/cfg`);
                }),
            },
        });
        const evt = { senderFrame: { url: allowedUrl } };

        const resClearCache = await rawHandlers.get('save-editor:clear-translation-cache')!(evt, 'en');
        expect(resClearCache.__yumeshelfIpc).toBe('ok');
        if (resClearCache.__yumeshelfIpc === 'ok') {
            expect((resClearCache.data as { error: string }).error).toContain('[REDACTED]');
        }

        const resLoadTr = await rawHandlers.get('save-editor:load-translations')!(evt, 'en');
        expect(resLoadTr).toEqual({ __yumeshelfIpc: 'ok', data: {} });

        const resSaveTr = await rawHandlers.get('save-editor:save-translations')!(evt, {
            lang: 'en',
            translations: { a: 'b' },
        });
        expect(resSaveTr.__yumeshelfIpc).toBe('ok');
        if (resSaveTr.__yumeshelfIpc === 'ok') {
            expect((resSaveTr.data as { error: string }).error).toContain('[REDACTED]');
        }

        const resCfg = await rawHandlers.get('save-editor:update-translation-config')!(evt, {
            provider: 'openai',
            apiKey: opaqueSecret,
        });
        expect(resCfg).toMatchObject({
            __yumeshelfIpc: 'err',
            error: { code: 'AUTH_FAILED', domain: 'translator' },
        });
        if (resCfg.__yumeshelfIpc === 'err') {
            expect(resCfg.error.message).toContain('[REDACTED]');
            expect(resCfg.error.message).not.toContain(opaqueSecret);
        }

        const allLogs = JSON.stringify([...warnSpy.mock.calls, ...errSpy.mock.calls]);
        expect(allLogs).toContain('[REDACTED]');
        expect(allLogs).toContain('<USER_DIR>');
        expect(allLogs).not.toContain('outcome-secret-77');
        expect(allLogs).not.toContain('inner-secret-88');
        expect(allLogs).not.toContain(opaqueSecret);
        expect(allLogs).not.toContain('alice');
    });
});
