import {
    BERGAMOT_MAX_CONCURRENCY,
    BERGAMOT_MIN_CONCURRENCY,
    TranslationError,
    VALID_TRANSLATION_PROVIDERS,
    redactSecrets,
    validateEndpointUrl,
    type UpdateTranslationConfigPatch,
} from '@yumeshelf/translator';
import type { SaveEditorTranslationConfig, TranslationErrorCode } from '@yumeshelf/translator/types';
import { extractSanitizedCauseChain, sanitizeUserPaths } from '../../../shared/path-sanitizer';
import { VALID_TRANSLATION_ERROR_CODES } from '../../../shared/ipc-error';
import {
    extractRedactedSanitizedCauseChain,
    sanitizeAndRedactText,
    serializeIpcError,
} from '../error-serializer';
import { DANGEROUS_RECORD_KEYS, isPlainObject } from '../ingress-guards';
import type { ControllerIpcOptions } from '../types';

const BCP47_REGEX = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/;
const EXTRA_SECRET_KEYS = ['apiKey', 'secret', 'token', 'password', 'key'];

function collectSecretsFromObject(obj: Record<string, unknown>, out: string[]): void {
    for (const k of EXTRA_SECRET_KEYS) {
        const v = obj[k];
        if (typeof v === 'string' && v.trim().length > 0) {
            out.push(v.trim());
        }
    }
}

function parseTranslationConfigPatch(
    payload: unknown,
    allowUndefined: boolean
): { patch?: UpdateTranslationConfigPatch; secrets: string[] } {
    if (payload === undefined) {
        if (allowUndefined) {
            return { patch: undefined, secrets: [] };
        }
        throw new Error('invalid-payload');
    }
    if (!isPlainObject(payload)) {
        throw new Error('invalid-payload');
    }

    const secrets: string[] = [];
    collectSecretsFromObject(payload, secrets);

    let provider: SaveEditorTranslationConfig['provider'] | undefined;
    if (payload.provider !== undefined) {
        if (
            typeof payload.provider !== 'string' ||
            !VALID_TRANSLATION_PROVIDERS.has(payload.provider as SaveEditorTranslationConfig['provider'])
        ) {
            throw new Error('invalid-provider');
        }
        provider = payload.provider as SaveEditorTranslationConfig['provider'];
    }

    let apiKey: string | undefined;
    if (payload.apiKey !== undefined) {
        if (typeof payload.apiKey !== 'string' || payload.apiKey.length > 2048 || /[\0\r\n]/.test(payload.apiKey)) {
            throw new Error('invalid-api-key');
        }
        apiKey = payload.apiKey;
    }

    let clearApiKey: boolean | undefined;
    if (payload.clearApiKey !== undefined) {
        if (typeof payload.clearApiKey !== 'boolean') {
            throw new Error('invalid-payload');
        }
        clearApiKey = payload.clearApiKey;
    }

    let azure: SaveEditorTranslationConfig['azure'] | undefined;
    if (payload.azure !== undefined) {
        if (!isPlainObject(payload.azure)) {
            throw new Error('invalid-payload');
        }
        const regionRaw = payload.azure.region;
        if (typeof regionRaw !== 'string' || regionRaw.length > 256) {
            throw new Error('invalid-payload');
        }
        let endpoint: string | undefined;
        if (payload.azure.endpoint !== undefined) {
            if (typeof payload.azure.endpoint !== 'string' || payload.azure.endpoint.length > 1024) {
                throw new Error('invalid-endpoint');
            }
            const trimmed = payload.azure.endpoint.trim();
            if (trimmed.length > 0) {
                validateEndpointUrl(trimmed, { allowLoopbackHttp: false });
                endpoint = trimmed;
            }
        }
        azure = {
            region: regionRaw.trim(),
            ...(endpoint !== undefined ? { endpoint } : {}),
        };
    }

    let deepl: SaveEditorTranslationConfig['deepl'] | undefined;
    if (payload.deepl !== undefined) {
        if (!isPlainObject(payload.deepl)) {
            throw new Error('invalid-payload');
        }
        let tier: 'auto' | 'free' | 'pro' | undefined;
        if (payload.deepl.tier !== undefined) {
            if (payload.deepl.tier !== 'auto' && payload.deepl.tier !== 'free' && payload.deepl.tier !== 'pro') {
                throw new Error('invalid-payload');
            }
            tier = payload.deepl.tier;
        }
        let endpoint: string | undefined;
        if (payload.deepl.endpoint !== undefined) {
            if (typeof payload.deepl.endpoint !== 'string' || payload.deepl.endpoint.length > 1024) {
                throw new Error('invalid-endpoint');
            }
            const trimmed = payload.deepl.endpoint.trim();
            if (trimmed.length > 0) {
                validateEndpointUrl(trimmed, { allowLoopbackHttp: false });
                endpoint = trimmed;
            }
        }
        deepl = {
            ...(tier !== undefined ? { tier } : {}),
            ...(endpoint !== undefined ? { endpoint } : {}),
        };
    }

    let openai: SaveEditorTranslationConfig['openai'] | undefined;
    if (payload.openai !== undefined) {
        if (!isPlainObject(payload.openai)) {
            throw new Error('invalid-payload');
        }
        if (typeof payload.openai.baseUrl !== 'string' || payload.openai.baseUrl.length > 1024) {
            throw new Error('invalid-endpoint');
        }
        const trimmedBaseUrl = payload.openai.baseUrl.trim();
        if (trimmedBaseUrl.length > 0) {
            validateEndpointUrl(trimmedBaseUrl, { allowLoopbackHttp: true });
        }
        if (typeof payload.openai.model !== 'string' || payload.openai.model.length > 256) {
            throw new Error('invalid-payload');
        }
        openai = {
            baseUrl: trimmedBaseUrl,
            model: payload.openai.model.trim(),
        };
    }

    let bergamot: SaveEditorTranslationConfig['bergamot'] | undefined;
    if (payload.bergamot !== undefined) {
        if (!isPlainObject(payload.bergamot)) {
            throw new Error('invalid-payload');
        }
        let idleTimeoutMs: number | undefined;
        if (payload.bergamot.idleTimeoutMs !== undefined) {
            if (
                typeof payload.bergamot.idleTimeoutMs !== 'number' ||
                !Number.isFinite(payload.bergamot.idleTimeoutMs) ||
                payload.bergamot.idleTimeoutMs <= 0
            ) {
                throw new Error('invalid-payload');
            }
            idleTimeoutMs = payload.bergamot.idleTimeoutMs;
        }
        let concurrency: number | undefined;
        if (payload.bergamot.concurrency !== undefined) {
            const rawConcurrency = payload.bergamot.concurrency;
            if (
                typeof rawConcurrency !== 'number' ||
                !Number.isInteger(rawConcurrency) ||
                rawConcurrency < BERGAMOT_MIN_CONCURRENCY ||
                rawConcurrency > BERGAMOT_MAX_CONCURRENCY
            ) {
                throw new Error('invalid-payload');
            }
            concurrency = rawConcurrency;
        }
        bergamot = {
            ...(idleTimeoutMs !== undefined ? { idleTimeoutMs } : {}),
            ...(concurrency !== undefined ? { concurrency } : {}),
        };
    }

    return {
        patch: {
            ...(provider !== undefined ? { provider } : {}),
            ...(azure !== undefined ? { azure } : {}),
            ...(deepl !== undefined ? { deepl } : {}),
            ...(openai !== undefined ? { openai } : {}),
            ...(bergamot !== undefined ? { bergamot } : {}),
            ...(apiKey !== undefined ? { apiKey } : {}),
            ...(clearApiKey !== undefined ? { clearApiKey } : {}),
        },
        secrets,
    };
}

function stripDangerousTranslationKeys(input: Record<string, string>): Record<string, string> {
    const clean: Record<string, string> = Object.create(null);
    for (const [k, v] of Object.entries(input)) {
        if (!DANGEROUS_RECORD_KEYS.has(k) && typeof v === 'string') {
            clean[k] = v;
        }
    }
    return { ...clean };
}

function collectRawDraftSecrets(payload: unknown): string[] {
    const secrets: string[] = [];
    if (isPlainObject(payload)) {
        collectSecretsFromObject(payload, secrets);
    }
    return secrets;
}

function toConfigStatusDto(status: {
    config: SaveEditorTranslationConfig;
    secretStatus: {
        persistenceMode: 'os-keychain' | 'session-memory';
        configured: Record<'azure' | 'deepl' | 'openai', boolean>;
    };
}) {
    return {
        config: status.config,
        persistenceMode: status.secretStatus.persistenceMode,
        configured: status.secretStatus.configured,
    };
}

function extractTranslationErrorCode(err: unknown): TranslationErrorCode {
    if (err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string') {
        const code = (err as { code: string }).code as TranslationErrorCode;
        if (VALID_TRANSLATION_ERROR_CODES.has(code)) {
            return code;
        }
    }
    if (err instanceof Error) {
        if (err.message === 'invalid-endpoint') {
            return 'INVALID_ENDPOINT';
        }
        if (err.message === 'invalid-api-key') {
            return 'AUTH_FAILED';
        }
    }
    return 'UPSTREAM_ERROR';
}

export class SaveTranslationIpcController {
    private readonly activeTranslations = new Map<string, AbortController>();
    private beforeQuitBound = false;

    constructor(private readonly options: ControllerIpcOptions) {}

    public registerHandlers(): void {
        const { ipcRegistrar, saveEditorService, saveEditorTranslationOrchestrator } = this.options;
        if (!ipcRegistrar) return;

        if (!this.beforeQuitBound && typeof this.options.app?.on === 'function') {
            this.options.app.on('before-quit', () => {
                for (const controller of this.activeTranslations.values()) {
                    controller.abort();
                }
                this.activeTranslations.clear();
            });
            this.beforeQuitBound = true;
        }

        ipcRegistrar.handle('save-editor:translate-batch', async (event, payload: unknown) => {
            if (!isPlainObject(payload)) {
                throw new Error('invalid-payload');
            }
            const rawTexts = payload.texts;
            const rawTargetLang = payload.targetLang;
            const rawOpts = isPlainObject(payload.options) ? payload.options : undefined;

            let jobId: string | undefined;
            if (rawOpts?.jobId !== undefined) {
                if (typeof rawOpts.jobId !== 'string') {
                    throw new Error('invalid-job-id');
                }
                const trimmedJobId = rawOpts.jobId.trim();
                if (trimmedJobId.length === 0 || trimmedJobId.length > 128) {
                    throw new Error('invalid-job-id');
                }
                jobId = trimmedJobId;
            }

            if (!Array.isArray(rawTexts) || !rawTexts.every((t) => typeof t === 'string')) {
                console.warn('[save-editor:translate-batch] Ingress validation failed: texts must be an array of strings');
                throw new Error('invalid-texts-array');
            }

            if (rawTexts.length === 0) {
                return {};
            }

            if (typeof rawTargetLang !== 'string' || !BCP47_REGEX.test(rawTargetLang.trim())) {
                throw new Error('invalid-target-lang');
            }
            const cleanTargetLang = rawTargetLang.trim();

            const maxBatch =
                typeof rawOpts?.maxBatchSize === 'number' &&
                Number.isFinite(rawOpts.maxBatchSize) &&
                rawOpts.maxBatchSize > 0
                    ? Math.min(Math.floor(rawOpts.maxBatchSize), 10_000)
                    : 10_000;
            if (rawTexts.length > maxBatch || rawTexts.some((t: string) => t.length > 500)) {
                throw new Error('batch-query-too-large');
            }

            const timeoutMs =
                typeof rawOpts?.timeoutMs === 'number' &&
                Number.isFinite(rawOpts.timeoutMs) &&
                rawOpts.timeoutMs > 0
                    ? Math.min(Math.max(1, Math.floor(rawOpts.timeoutMs)), 600_000)
                    : 600_000;

            if (!saveEditorTranslationOrchestrator) {
                throw new Error('translation-orchestrator-unavailable');
            }

            const controller = new AbortController();
            if (jobId) {
                const existing = this.activeTranslations.get(jobId);
                if (existing) {
                    existing.abort();
                }
                this.activeTranslations.set(jobId, controller);
            }

            const onDestroyed = () => controller.abort();
            if (event?.sender?.isDestroyed?.()) {
                controller.abort();
            } else {
                try {
                    event?.sender?.once?.('destroyed', onDestroyed);
                } catch {
                    controller.abort();
                }
            }

            try {
                const translated = await saveEditorTranslationOrchestrator.translateBatch(rawTexts, cleanTargetLang, {
                    signal: controller.signal,
                    timeoutMs,
                    onProgress: (progress) => {
                        if (!event?.sender?.isDestroyed?.()) {
                            const safePartial = progress.partialTranslations
                                ? stripDangerousTranslationKeys(progress.partialTranslations)
                                : undefined;
                            event?.sender?.send?.('save-editor:translate-progress', {
                                jobId: jobId ?? '',
                                completed: progress.completed,
                                total: progress.total,
                                status: progress.status,
                                ...(safePartial !== undefined ? { partialTranslations: safePartial } : {}),
                                ...(progress.retryAfterMs !== undefined ? { retryAfterMs: progress.retryAfterMs } : {}),
                            });
                        }
                    },
                });
                return stripDangerousTranslationKeys(translated);
            } catch (err: unknown) {
                if (controller.signal.aborted) {
                    console.log('[save-editor:translate-batch] Translation job cancelled:', {
                        jobId: jobId ?? 'unassigned',
                        reason: event?.sender?.isDestroyed?.() ? 'window-destroyed' : 'client-cancelled',
                    });
                    throw new DOMException('Translation batch cancelled by client', 'AbortError');
                }
                if (err instanceof TranslationError) {
                    throw new TranslationError(
                        err.code,
                        sanitizeAndRedactText(err.message),
                        {
                            statusCode: err.statusCode,
                            retryAfterMs: err.retryAfterMs,
                            bisectCandidate: err.bisectCandidate,
                            missingPairs: err.missingPairs,
                        }
                    );
                }
                throw err;
            } finally {
                try {
                    if (!event?.sender?.isDestroyed?.()) {
                        event?.sender?.removeListener?.('destroyed', onDestroyed);
                    }
                } catch {
                    // Ignore destroyed WebContents object error during cleanup
                }
                if (jobId && this.activeTranslations.get(jobId) === controller) {
                    this.activeTranslations.delete(jobId);
                }
            }
        });

        ipcRegistrar.handle('save-editor:cancel-translate', async (_event, payload: unknown) => {
            const rawJobId = isPlainObject(payload) ? payload.jobId : undefined;
            const jobId = typeof rawJobId === 'string' ? rawJobId.trim() : '';
            if (jobId && jobId.length <= 128 && this.activeTranslations.has(jobId)) {
                this.activeTranslations.get(jobId)?.abort();
                this.activeTranslations.delete(jobId);
                return { cancelled: true };
            }
            return { cancelled: false };
        });

        ipcRegistrar.handle('save-editor:get-translation-config', async () => {
            if (!saveEditorTranslationOrchestrator) {
                throw new Error('translation-orchestrator-unavailable');
            }
            const status = await saveEditorTranslationOrchestrator.getConfigStatus();
            return toConfigStatusDto(status);
        });

        ipcRegistrar.handle('save-editor:update-translation-config', async (_event, payload: unknown) => {
            if (!saveEditorTranslationOrchestrator) {
                throw new Error('translation-orchestrator-unavailable');
            }
            const rawSecrets = collectRawDraftSecrets(payload);
            let parsedSecrets = rawSecrets;
            try {
                const { patch, secrets } = parseTranslationConfigPatch(payload, false);
                parsedSecrets = secrets.length > 0 ? secrets : rawSecrets;
                const status = await saveEditorTranslationOrchestrator.updateConfig(patch!);
                return toConfigStatusDto(status);
            } catch (err: unknown) {
                const rawMsg = err instanceof Error ? err.message : String(err);
                const safeMsg = sanitizeAndRedactText(rawMsg, parsedSecrets);
                const causeChain =
                    err instanceof Error && err.cause
                        ? extractRedactedSanitizedCauseChain(err.cause, parsedSecrets)
                        : undefined;
                console.error('[IPC][save-editor:update-translation-config] Failed to update translation config:', {
                    error: safeMsg,
                    ...(causeChain ? { causeChain } : {}),
                });
                if (err instanceof TranslationError) {
                    throw new TranslationError(err.code, safeMsg, { secrets: parsedSecrets });
                }
                if (err instanceof Error && err.name === 'AbortError') {
                    throw new DOMException(safeMsg, 'AbortError');
                }
                throw new Error(safeMsg);
            }
        });

        ipcRegistrar.handle('save-editor:test-translation-provider', async (_event, payload: unknown) => {
            if (!saveEditorTranslationOrchestrator) {
                return {
                    ok: false,
                    errorCode: 'UPSTREAM_ERROR' as TranslationErrorCode,
                    message: 'translation-orchestrator-unavailable',
                };
            }
            const rawSecrets = collectRawDraftSecrets(payload);
            let parsedSecrets = rawSecrets;
            try {
                const { patch, secrets } = parseTranslationConfigPatch(payload, true);
                parsedSecrets = secrets.length > 0 ? secrets : rawSecrets;
                const result = await saveEditorTranslationOrchestrator.testProvider(patch);
                if (result.ok) {
                    return { ok: true, latencyMs: result.latencyMs };
                }
                const safeError = redactSecrets(sanitizeUserPaths(result.error), parsedSecrets);
                const resolvedCode =
                    typeof result.code === 'string' && VALID_TRANSLATION_ERROR_CODES.has(result.code as TranslationErrorCode)
                        ? (result.code as TranslationErrorCode)
                        : 'UPSTREAM_ERROR';
                return {
                    ok: false,
                    errorCode: resolvedCode,
                    message: safeError,
                };
            } catch (err: unknown) {
                const rawMsg = err instanceof Error ? err.message : String(err);
                const safeMsg = redactSecrets(sanitizeUserPaths(rawMsg), parsedSecrets);
                const causeChain =
                    err instanceof Error && err.cause
                        ? redactSecrets(JSON.stringify(extractSanitizedCauseChain(err.cause)), parsedSecrets)
                        : undefined;
                console.error('[IPC][save-editor:test-translation-provider] Provider test failed:', {
                    error: safeMsg,
                    ...(causeChain ? { causeChain } : {}),
                });
                return {
                    ok: false,
                    errorCode: extractTranslationErrorCode(err),
                    message: safeMsg,
                };
            }
        });

        ipcRegistrar.handle('save-editor:get-translation-cache-stats', async (_event, lang?: unknown) => {
            if (lang !== undefined && (typeof lang !== 'string' || !BCP47_REGEX.test(lang))) {
                throw new Error('invalid-target-lang');
            }
            if (!saveEditorTranslationOrchestrator) {
                return { totalEntries: 0, totalBytes: 0, languages: {} };
            }
            return await saveEditorTranslationOrchestrator.getCacheStats(lang);
        });

        ipcRegistrar.handle('save-editor:clear-translation-cache', async (_event, lang?: unknown) => {
            if (lang !== undefined && (typeof lang !== 'string' || !BCP47_REGEX.test(lang))) {
                return { ok: false, error: 'invalid-target-lang' };
            }
            if (!saveEditorTranslationOrchestrator) {
                return { ok: false, error: 'translation-orchestrator-unavailable' };
            }
            try {
                const before = await saveEditorTranslationOrchestrator.getCacheStats(lang);
                await saveEditorTranslationOrchestrator.clearCache(lang);
                return { ok: true, clearedEntries: before.totalEntries };
            } catch (err: unknown) {
                const serialized = serializeIpcError(err, 'save-editor:clear-translation-cache');
                console.error('[IPC][save-editor:clear-translation-cache] Failed to clear translation cache:', {
                    lang: typeof lang === 'string' ? sanitizeUserPaths(lang) : 'all',
                    error: serialized.message,
                    causeChain: err instanceof Error && err.cause ? extractRedactedSanitizedCauseChain(err.cause) : undefined,
                });
                return { ok: false, error: serialized.message };
            }
        });

        ipcRegistrar.handle('save-editor:load-translations', async (_event, lang: unknown) => {
            if (typeof lang !== 'string' || !BCP47_REGEX.test(lang)) {
                console.warn('[IPC][save-editor:load-translations] Invalid BCP-47 language tag:', {
                    lang: typeof lang === 'string' ? sanitizeUserPaths(lang) : typeof lang,
                });
                return {};
            }
            if (!saveEditorService?.loadTranslations) {
                return {};
            }
            try {
                return await saveEditorService.loadTranslations(lang);
            } catch (err: unknown) {
                const rawMsg = err instanceof Error ? err.message : String(err);
                console.error('[IPC][save-editor:load-translations] Load translations failed:', {
                    lang: sanitizeUserPaths(lang),
                    error: sanitizeAndRedactText(rawMsg),
                    stack: err instanceof Error && err.stack ? sanitizeAndRedactText(err.stack) : undefined,
                    causeChain: err instanceof Error && err.cause ? extractRedactedSanitizedCauseChain(err.cause) : undefined,
                });
                return {};
            }
        });

        ipcRegistrar.handle('save-editor:save-translations', async (_event, payload: unknown) => {
            const { lang, translations } = isPlainObject(payload) ? payload : {};
            if (typeof lang !== 'string' || !BCP47_REGEX.test(lang)) {
                console.warn('[IPC][save-editor:save-translations] Invalid BCP-47 language tag:', {
                    lang: typeof lang === 'string' ? sanitizeUserPaths(lang) : typeof lang,
                });
                return { ok: false, error: 'invalid-payload' };
            }
            if (!isPlainObject(translations)) {
                console.warn('[IPC][save-editor:save-translations] Invalid translations payload:', {
                    lang: sanitizeUserPaths(lang),
                });
                return { ok: false, error: 'invalid-payload' };
            }
            const entries = Object.entries(translations);
            if (entries.length > 10000) {
                console.warn('[IPC][save-editor:save-translations] Translations entry limit exceeded:', {
                    lang: sanitizeUserPaths(lang),
                    count: entries.length,
                });
                return { ok: false, error: 'invalid-payload' };
            }
            if (entries.length === 0) {
                return { ok: true };
            }
            const sanitizedTranslations: Record<string, string> = Object.create(null);
            for (const [k, v] of entries) {
                if (typeof k !== 'string' || DANGEROUS_RECORD_KEYS.has(k) || k.length === 0 || k.length > 300) {
                    continue;
                }
                if (typeof v !== 'string' || v.length > 4096) {
                    continue;
                }
                sanitizedTranslations[k] = v;
            }
            if (Object.keys(sanitizedTranslations).length === 0) {
                console.warn('[IPC][save-editor:save-translations] All translation entries stripped:', {
                    abort_reason: 'ALL_KEYS_STRIPPED',
                    lang: sanitizeUserPaths(lang),
                });
                return { ok: false, error: 'invalid-payload' };
            }
            if (!saveEditorService?.saveTranslations) {
                return { ok: false, error: 'service-unavailable' };
            }
            try {
                return await saveEditorService.saveTranslations(lang, sanitizedTranslations);
            } catch (err: unknown) {
                const serialized = serializeIpcError(err, 'save-editor:save-translations');
                console.error('[IPC][save-editor:save-translations] Save translations failed:', {
                    lang: sanitizeUserPaths(lang),
                    error: serialized.message,
                    stack: err instanceof Error && err.stack ? sanitizeAndRedactText(err.stack) : undefined,
                    causeChain: err instanceof Error && err.cause ? extractRedactedSanitizedCauseChain(err.cause) : undefined,
                });
                return { ok: false, error: serialized.message };
            }
        });
    }
}
