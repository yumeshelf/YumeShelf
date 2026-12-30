import fs from 'node:fs';
import path from 'path';
import { BrowserWindow, BrowserWindow as electronBrowserWindow, dialog as electronDialog, shell as electronShell } from 'electron';
import { isValidSaveUpdateKey, resolveEffectiveEngineExePath } from '@yumeshelf/engine';
import type { SaveFolderInfo } from '../../../shared/types/ipc';
import { sanitizeUserPaths } from '../../../shared/path-sanitizer';
import {
    extractRedactedSanitizedCauseChain,
    sanitizeAndRedactText,
    serializeIpcError,
} from '../error-serializer';
import {
    DANGEROUS_RECORD_KEYS,
    isPlainObject,
    isValidFileName,
    isValidGameKey,
} from '../ingress-guards';
import type { ControllerIpcOptions } from '../types';

const VALID_TAB_ID_REGEX = /^[a-zA-Z0-9_-]+$/;

const ALLOWED_SAVE_OPTIONS = new Set([
    'outerKey',
    'outerIv',
    'innerKey',
    'innerIv',
    'rawPlaintextFields',
    'earlyExit',
    'stalenessTimeoutMs',
    'isUpdates',
    'createBackup',
    'encoding',
    'maxBufferSizeBytes',
    'allowLargeSaves',
]);

function sanitizeSaveOptions(
    rawOptions: unknown,
    opts?: { allowPassword?: boolean }
): Record<string, unknown> {
    const safeOptions = isPlainObject(rawOptions) ? rawOptions : {};
    const sanitized: Record<string, unknown> = {};
    for (const key of Object.keys(safeOptions)) {
        if (DANGEROUS_RECORD_KEYS.has(key)) {
            continue;
        }
        if (ALLOWED_SAVE_OPTIONS.has(key)) {
            sanitized[key] = safeOptions[key];
        }
    }
    if (opts?.allowPassword === true && typeof safeOptions.password === 'string') {
        sanitized.password = safeOptions.password;
    }
    return sanitized;
}

export interface SaveEditorControllerOptions extends ControllerIpcOptions {
    readonly getWindow?: (gameKey: string) => BrowserWindow | undefined;
}

export class SaveEditorIpcController {
    private readonly activeLoads = new Map<string, Set<() => void>>();
    private beforeQuitBound = false;

    constructor(private readonly options: SaveEditorControllerOptions) {}

    public registerHandlers(): void {
        const { ipcRegistrar, libraryState, saveFolderResolver, saveEditorService } = this.options;
        if (!ipcRegistrar) return;

        if (!this.beforeQuitBound && typeof this.options.app?.on === 'function') {
            this.options.app.on('before-quit', () => {
                for (const cancelFns of this.activeLoads.values()) {
                    for (const fn of cancelFns) {
                        fn();
                    }
                }
                this.activeLoads.clear();
                try {
                    saveEditorService?.evictCachedSave?.();
                } catch (err: unknown) {
                    console.warn('[IPC][save-editor] Failed to evict cached saves on before-quit:', {
                        errorChain: extractRedactedSanitizedCauseChain(err),
                    });
                }
            });
            this.beforeQuitBound = true;
        }

        ipcRegistrar.handle('get-save-folder', async (_event, gameKey) => {
            console.log(`[IPC][get-save-folder] Received request for: ${sanitizeUserPaths(gameKey)}`);
            const record = await libraryState?.getGameRecord(gameKey);
            if (!record) {
                console.warn(`[IPC][get-save-folder] Could not resolve record for key: ${sanitizeUserPaths(gameKey)}`);
                return { path: null, engine: null, confidence: 'none' };
            }
            if (!record.exePath) {
                console.warn(`[IPC][get-save-folder] Record found but has no exePath: ${sanitizeUserPaths(record.name)}`);
                return { path: null, engine: null, confidence: 'none' };
            }
            console.log(`[IPC][get-save-folder] Resolved to record: ${sanitizeUserPaths(record.name)} (${sanitizeUserPaths(record.exePath)})`);
            const resolved = await saveFolderResolver?.resolveSaveFolder(resolveEffectiveEngineExePath(record), record.saveFolderOverride);
            if (!resolved) {
                return { path: null, engine: null, confidence: 'none' };
            }
            const asFolderInfo = resolved as unknown as SaveFolderInfo;
            return { ...asFolderInfo, confidence: asFolderInfo.confidence ?? 'none' };
        });

        ipcRegistrar.handle('save-editor:select-directory', async (_event) => {
            const dialog = this.options.dialog || electronDialog;
            if (!dialog?.showOpenDialog) {
                return { canceled: true, folderPath: null };
            }
            try {
                const BrowserWindowConstructor = this.options.browserWindow || electronBrowserWindow;
                const win = typeof BrowserWindowConstructor?.fromWebContents === 'function'
                    ? (BrowserWindowConstructor.fromWebContents(_event?.sender) || BrowserWindowConstructor.getFocusedWindow?.() || null)
                    : null;
                const result = win
                    ? await dialog.showOpenDialog(win, {
                        properties: ['openDirectory'],
                        title: 'Select Save Folder',
                    })
                    : await dialog.showOpenDialog({
                        properties: ['openDirectory'],
                        title: 'Select Save Folder',
                    });
                return {
                    canceled: Boolean(result?.canceled || !result?.filePaths?.length),
                    folderPath: result?.filePaths?.[0] || null,
                };
            } catch (err) {
                console.warn('[IPC][save-editor:select-directory] Dialog open failed:', {
                    errorChain: extractRedactedSanitizedCauseChain(err),
                });
                return { canceled: true, folderPath: null };
            }
        });

        ipcRegistrar.handle('save-editor:export-json', async (_event, payload) => {
            if (
                !isPlainObject(payload) ||
                !isValidGameKey(payload.gameKey) ||
                typeof payload.defaultFileName !== 'string' ||
                !payload.defaultFileName.trim() ||
                typeof payload.content !== 'string'
            ) {
                return { ok: false, canceled: false, error: 'invalid-payload' };
            }

            const dialog = this.options.dialog || electronDialog;
            if (!dialog?.showSaveDialog) {
                return { ok: false, canceled: true };
            }

            const safeName = path.basename(payload.defaultFileName.trim()) || 'save.fields.json';
            let defaultPath = safeName;
            try {
                const record = await this.options.libraryState?.getGameRecord?.(payload.gameKey);
                if (record) {
                    const resolved = await this.options.saveFolderResolver?.resolveSaveFolder?.(
                        resolveEffectiveEngineExePath(record),
                        record.saveFolderOverride
                    );
                    if (resolved?.path) {
                        defaultPath = path.join(resolved.path, safeName);
                    }
                }
            } catch (err) {
                console.warn(
                    '[IPC][save-editor:export-json] Failed to resolve save folder:',
                    sanitizeAndRedactText(err instanceof Error ? err.message : String(err))
                );
            }

            try {
                const BrowserWindowCtor = this.options.browserWindow || electronBrowserWindow;
                const candidateWin = this.options.getWindow?.(payload.gameKey);
                const win =
                    (candidateWin && !candidateWin.isDestroyed() ? candidateWin : undefined) ||
                    BrowserWindowCtor?.getFocusedWindow?.() ||
                    undefined;
                const dialogOptions: Electron.SaveDialogOptions = {
                    defaultPath,
                    filters: [{ name: 'JSON', extensions: ['json'] }],
                };
                const result = win
                    ? await dialog.showSaveDialog(win, dialogOptions)
                    : await dialog.showSaveDialog(dialogOptions);

                if (result?.canceled || !result?.filePath) {
                    return { ok: true, canceled: true };
                }

                const fsImpl = (this.options as { fsPromises?: typeof fs.promises }).fsPromises ?? fs.promises;
                await fsImpl.writeFile(result.filePath, payload.content, 'utf8');
                return { ok: true, canceled: false, filePath: sanitizeUserPaths(result.filePath) };
            } catch (err) {
                const serialized = serializeIpcError(err, 'save-editor:export-json');
                console.warn('[IPC][save-editor:export-json] Export failed:', {
                    error: serialized.message,
                    errorChain: extractRedactedSanitizedCauseChain(err),
                });
                return {
                    ok: false,
                    canceled: false,
                    error: serialized.message,
                };
            }
        });

        ipcRegistrar.handle('save-folder:open', async (_event, gameKey) => {
            try {
                if (!isValidGameKey(gameKey)) {
                    return { ok: false, error: 'invalid-payload' };
                }
                const shell = this.options.shell || electronShell;
                if (!shell?.openPath) return { ok: false, error: 'no-shell' };
                const record = await libraryState?.getGameRecord(gameKey);
                if (!record?.exePath) return { ok: false, error: 'no-record' };
                const resolved = await saveFolderResolver?.resolveSaveFolder(resolveEffectiveEngineExePath(record), record.saveFolderOverride);
                if (resolved?.path && !resolved.overrideMissing) {
                    const normalizedPath = path.normalize(resolved.path);
                    const openError = await shell.openPath(normalizedPath);
                    if (openError) {
                        return { ok: false, error: sanitizeAndRedactText(openError) };
                    }
                    return { ok: true, path: normalizedPath };
                }
                return { ok: false, error: resolved?.overrideMissing ? 'override-missing' : 'not-found' };
            } catch (err: unknown) {
                const serialized = serializeIpcError(err, 'save-folder:open');
                console.warn('[IPC][save-folder:open] Error opening save folder:', {
                    error: serialized.message,
                    errorChain: extractRedactedSanitizedCauseChain(err),
                });
                return { ok: false, error: serialized.message };
            }
        });

        const handleSetSaveFolderOverride = async (_event: unknown, payload: unknown) => {
            try {
                const record = isPlainObject(payload) ? payload : null;
                const gameKey = record?.gameKey;
                if (!isValidGameKey(gameKey)) {
                    return { ok: false, error: 'invalid-payload' };
                }
                if (record?.folderPath !== null && typeof record?.folderPath !== 'string') {
                    return { ok: false, error: 'invalid-payload' };
                }
                let folderPath = record.folderPath === null ? '' : record.folderPath.trim().replace(/\0|%00/g, '');
                if (folderPath) {
                    const isUnc = /^(\\\\|\/\/|\\\/|\/\\)/.test(folderPath) || (path.win32.isAbsolute(folderPath) && folderPath.startsWith('\\\\'));
                    const isAbsolute = path.isAbsolute(folderPath) || path.win32.isAbsolute(folderPath) || path.posix.isAbsolute(folderPath) || /^[a-zA-Z]:[\\/]/.test(folderPath);
                    if (isUnc || !isAbsolute) {
                        return { ok: false, error: 'invalid-payload' };
                    }
                    if (/^[a-zA-Z]:[\\/]/.test(folderPath)) {
                        folderPath = path.win32.normalize(folderPath);
                    } else {
                        folderPath = path.resolve(folderPath);
                    }
                }
                const result = await libraryState?.setSaveFolderOverride(gameKey, folderPath);
                if (!result || !result.ok) {
                    return { ok: false, error: 'game-not-found' };
                }
                return { ok: true, saveFolderOverride: folderPath || null };
            } catch (err: unknown) {
                const serialized = serializeIpcError(err, 'save-editor:set-save-folder-override');
                console.warn('[IPC][save-editor:set-save-folder-override] Error setting override:', {
                    error: serialized.message,
                    errorChain: extractRedactedSanitizedCauseChain(err),
                });
                return { ok: false, error: serialized.message };
            }
        };

        ipcRegistrar.handle('save-editor:set-save-folder-override', handleSetSaveFolderOverride);

        ipcRegistrar.handle('save-editor:list-files', async (_event, gameKey) => {
            if (!isValidGameKey(gameKey)) {
                console.warn('[IPC][save-editor:list-files] Invalid gameKey:', {
                    gameKey: typeof gameKey === 'string' ? sanitizeUserPaths(gameKey) : typeof gameKey,
                });
                throw new Error('invalid-payload');
            }
            try {
                return await saveEditorService?.listSaveFiles(gameKey);
            } catch (err: unknown) {
                const rawMsg = err instanceof Error ? err.message : String(err);
                const errorChain = extractRedactedSanitizedCauseChain(err);
                console.error('[IPC][save-editor:list-files] Failed to list save files:', {
                    gameKey: sanitizeUserPaths(gameKey),
                    error: sanitizeAndRedactText(rawMsg),
                    stack: err instanceof Error && err.stack ? sanitizeAndRedactText(err.stack) : undefined,
                    ...(errorChain.length > 1 ? { causeChain: errorChain.slice(1) } : {}),
                });
                throw err;
            }
        });

        ipcRegistrar.handle('save-editor:load-data', async (event, payload: unknown) => {
            const { gameKey, fileName, earlyExit, stalenessTimeoutMs, options } =
                isPlainObject(payload) ? payload : {};
            if (!isValidGameKey(gameKey) || !isValidFileName(fileName)) {
                console.warn('[IPC][save-editor:load-data] Invalid payload:', {
                    gameKey: typeof gameKey === 'string' ? sanitizeUserPaths(gameKey) : typeof gameKey,
                    fileName: typeof fileName === 'string' ? sanitizeUserPaths(fileName) : typeof fileName,
                });
                throw new Error('invalid-payload');
            }
            const key = `${gameKey}:${fileName}`;
            let cancelled = false;
            const abortController = new AbortController();
            const cancelFn = () => {
                cancelled = true;
                abortController.abort();
            };
            let loadSet = this.activeLoads.get(key);
            if (!loadSet) {
                loadSet = new Set();
                this.activeLoads.set(key, loadSet);
            }
            loadSet.add(cancelFn);

            const sanitizedOptions = sanitizeSaveOptions(options, { allowPassword: true });
            let resolvedEarlyExit = true;
            if (earlyExit !== undefined) {
                resolvedEarlyExit = Boolean(earlyExit);
            } else if (sanitizedOptions.earlyExit !== undefined) {
                resolvedEarlyExit = Boolean(sanitizedOptions.earlyExit);
            }

            let resolvedStalenessTimeoutMs = 10000;
            if (stalenessTimeoutMs !== undefined) {
                resolvedStalenessTimeoutMs = Number(stalenessTimeoutMs);
            } else if (sanitizedOptions.stalenessTimeoutMs !== undefined) {
                resolvedStalenessTimeoutMs = Number(sanitizedOptions.stalenessTimeoutMs);
            }

            const libConfig = await libraryState?.resolveLibraryConfig?.();
            const allowLarge =
                sanitizedOptions.allowLargeSaves === true || libConfig?.autoAllowLargeSaves === true;

            const mergedOptions = {
                ...sanitizedOptions,
                ...(allowLarge
                    ? { allowLargeSaves: true, maxBufferSizeBytes: Number.POSITIVE_INFINITY }
                    : {}),
                earlyExit: resolvedEarlyExit,
                stalenessTimeoutMs: resolvedStalenessTimeoutMs,
                onProgress: (prog: { current?: number; total?: number; percent?: number; unit?: string; pos?: number; totalBytes?: number; iterations?: number }) => {
                    if (!event?.sender?.isDestroyed?.()) {
                        const current = prog.current ?? prog.pos ?? 0;
                        const total = prog.total ?? prog.totalBytes ?? 0;
                        const percent = prog.percent ?? (total > 0 ? Math.min(100, Math.round((current / total) * 100)) : 0);
                        const unit = prog.unit ?? 'bytes';
                        event?.sender?.send?.('save-editor:load-progress', {
                            gameKey,
                            fileName,
                            current,
                            total,
                            percent,
                            unit,
                            pos: current,
                            totalBytes: total,
                        });
                    }
                },
                signal: abortController.signal,
                shouldCancel: () => cancelled,
            };

            try {
                const loaded = await saveEditorService?.loadSaveData(gameKey, fileName, mergedOptions);
                if (!loaded || typeof loaded !== 'object') {
                    return loaded;
                }
                const { data: _legacyData, metadata: _legacyMetadata, ...normalizedDto } = loaded;
                return normalizedDto;
            } catch (err: unknown) {
                const rawMsg = err instanceof Error ? err.message : String(err);
                console.error('[IPC][save-editor:load-data] Failed to load save file:', {
                    gameKey: sanitizeUserPaths(gameKey),
                    fileName: sanitizeUserPaths(fileName),
                    error: sanitizeAndRedactText(rawMsg),
                    stack: err instanceof Error && err.stack ? sanitizeAndRedactText(err.stack) : undefined,
                    causeChain: err instanceof Error && err.cause ? extractRedactedSanitizedCauseChain(err.cause) : undefined,
                });
                throw err;
            } finally {
                const currentSet = this.activeLoads.get(key);
                if (currentSet) {
                    currentSet.delete(cancelFn);
                    if (currentSet.size === 0) {
                        this.activeLoads.delete(key);
                    }
                }
            }
        });

        ipcRegistrar.handle('save-editor:load-tab', async (_event, payload: unknown) => {
            const { gameKey, fileName, tabId, options } = isPlainObject(payload) ? payload : {};
            if (
                !isValidGameKey(gameKey) ||
                !isValidFileName(fileName) ||
                typeof tabId !== 'string' ||
                !VALID_TAB_ID_REGEX.test(tabId) ||
                DANGEROUS_RECORD_KEYS.has(tabId) ||
                tabId === '$type' ||
                tabId === '_userMappings'
            ) {
                console.warn('[IPC][save-editor:load-tab] Invalid payload:', {
                    gameKey: typeof gameKey === 'string' ? sanitizeUserPaths(gameKey) : typeof gameKey,
                    fileName: typeof fileName === 'string' ? sanitizeUserPaths(fileName) : typeof fileName,
                    tabId: typeof tabId === 'string' ? sanitizeUserPaths(tabId) : typeof tabId,
                });
                throw new Error('invalid-payload');
            }

            const key = `${gameKey}:${fileName}`;
            let cancelled = false;
            const abortController = new AbortController();
            const cancelFn = () => {
                cancelled = true;
                abortController.abort();
            };
            let loadSet = this.activeLoads.get(key);
            if (!loadSet) {
                loadSet = new Set();
                this.activeLoads.set(key, loadSet);
            }
            loadSet.add(cancelFn);

            try {
                const sanitizedOptions = sanitizeSaveOptions(options, { allowPassword: true });
                const libConfig = await libraryState?.resolveLibraryConfig?.();
                const allowLarge =
                    sanitizedOptions.allowLargeSaves === true || libConfig?.autoAllowLargeSaves === true;

                const mergedOptions = {
                    ...sanitizedOptions,
                    ...(allowLarge
                        ? { allowLargeSaves: true, maxBufferSizeBytes: Number.POSITIVE_INFINITY }
                        : {}),
                    signal: abortController.signal,
                    shouldCancel: () => cancelled,
                };

                return await saveEditorService?.loadSaveTab(gameKey, fileName, tabId, mergedOptions);
            } catch (err: unknown) {
                const rawMsg = err instanceof Error ? err.message : String(err);
                console.error('[IPC][save-editor:load-tab] Failed to load save tab:', {
                    gameKey: sanitizeUserPaths(gameKey),
                    fileName: sanitizeUserPaths(fileName),
                    tabId: sanitizeUserPaths(tabId),
                    error: sanitizeAndRedactText(rawMsg),
                    stack: err instanceof Error && err.stack ? sanitizeAndRedactText(err.stack) : undefined,
                    causeChain: err instanceof Error && err.cause ? extractRedactedSanitizedCauseChain(err.cause) : undefined,
                });
                throw err;
            } finally {
                const currentSet = this.activeLoads.get(key);
                if (currentSet) {
                    currentSet.delete(cancelFn);
                    if (currentSet.size === 0) {
                        this.activeLoads.delete(key);
                    }
                }
            }
        });

        ipcRegistrar.handle('save-editor:cancel-load', async (_event, payload: unknown) => {
            const { gameKey, fileName } = isPlainObject(payload) ? payload : {};
            if (!isValidGameKey(gameKey) || !isValidFileName(fileName)) {
                return { cancelled: false };
            }
            const key = `${gameKey}:${fileName}`;
            const cancelFns = this.activeLoads.get(key);
            if (cancelFns && cancelFns.size > 0) {
                for (const fn of cancelFns) {
                    fn();
                }
                this.activeLoads.delete(key);
                return { cancelled: true };
            }
            return { cancelled: false };
        });

        ipcRegistrar.handle('save-editor:write-data', async (_event, payload: unknown) => {
            const { gameKey, fileName, updates, options } = isPlainObject(payload) ? payload : {};

            if (!isValidGameKey(gameKey) || !isValidFileName(fileName)) {
                console.warn('[IPC][save-editor:write-data] Invalid gameKey or fileName:', {
                    gameKey: typeof gameKey === 'string' ? sanitizeUserPaths(gameKey) : typeof gameKey,
                    fileName: typeof fileName === 'string' ? sanitizeUserPaths(fileName) : typeof fileName,
                });
                return { ok: false, error: 'invalid-payload' };
            }

            if (!isPlainObject(updates)) {
                console.warn('[IPC][save-editor:write-data] Invalid updates payload type:', {
                    gameKey: sanitizeUserPaths(gameKey),
                    fileName: sanitizeUserPaths(fileName),
                    updatesType: updates === undefined ? 'undefined' : updates === null ? 'null' : Array.isArray(updates) ? 'array' : typeof updates,
                });
                return { ok: false, error: 'invalid-payload' };
            }

            const sanitizedOptions = sanitizeSaveOptions(options, { allowPassword: false });
            if (sanitizedOptions.isUpdates === false) {
                console.warn('[IPC][save-editor:write-data] Rejecting mismatched write envelope and isUpdates option:', {
                    abort_reason: 'ENVELOPE_OPTION_MISMATCH',
                    envelope: 'updates',
                    optionIsUpdates: sanitizedOptions.isUpdates,
                    gameKey: sanitizeUserPaths(gameKey),
                    fileName: sanitizeUserPaths(fileName),
                });
                return { ok: false, error: 'invalid-payload' };
            }
            sanitizedOptions.isUpdates = true;

            const rawEntries = Object.entries(updates);
            if (rawEntries.length === 0) {
                return { ok: true };
            }

            const sanitizedUpdates: Record<string, string | number | boolean | null> = Object.create(null);
            for (const [rawKey, value] of rawEntries) {
                if (!isValidSaveUpdateKey(rawKey)) {
                    console.warn('[IPC][save-editor:write-data] Rejecting batch with invalid update key:', {
                        abort_reason: 'INVALID_UPDATE_KEY',
                        gameKey: sanitizeUserPaths(gameKey),
                        fileName: sanitizeUserPaths(fileName),
                    });
                    return { ok: false, error: 'invalid-payload' };
                }

                const isScalar =
                    value === null ||
                    typeof value === 'boolean' ||
                    typeof value === 'string' ||
                    (typeof value === 'number' && Number.isFinite(value));

                if (!isScalar) {
                    console.warn('[IPC][save-editor:write-data] Rejecting batch with non-scalar update value:', {
                        abort_reason: 'INVALID_UPDATE_VALUE',
                        gameKey: sanitizeUserPaths(gameKey),
                        fileName: sanitizeUserPaths(fileName),
                    });
                    return { ok: false, error: 'invalid-payload' };
                }

                sanitizedUpdates[rawKey] = value;
            }

            try {
                const libConfig = await libraryState?.resolveLibraryConfig?.();
                const allowLarge =
                    sanitizedOptions.allowLargeSaves === true || libConfig?.autoAllowLargeSaves === true;
                const effectiveOptions = allowLarge
                    ? { ...sanitizedOptions, allowLargeSaves: true, maxBufferSizeBytes: Number.POSITIVE_INFINITY }
                    : sanitizedOptions;
                return await saveEditorService?.writeSaveData(gameKey, fileName, sanitizedUpdates, effectiveOptions);
            } catch (err: unknown) {
                const errorCode =
                    err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
                        ? (err as { code: string }).code
                        : undefined;
                const serialized = serializeIpcError(err, 'save-editor:write-data');
                console.error('[IPC][save-editor:write-data] Write save data failed:', {
                    gameKey: sanitizeUserPaths(gameKey),
                    fileName: sanitizeUserPaths(fileName),
                    error: serialized.message,
                    code: errorCode,
                    stack: err instanceof Error && err.stack ? sanitizeAndRedactText(err.stack) : undefined,
                    causeChain: err instanceof Error && err.cause ? extractRedactedSanitizedCauseChain(err.cause) : undefined,
                });
                return {
                    ok: false,
                    error: serialized.message,
                    ...(errorCode ? { code: errorCode } : {}),
                };
            }
        });

        ipcRegistrar.handle('save-editor:clear-es3-password', async (_event, gameKey: unknown) => {
            if (!isValidGameKey(gameKey)) {
                return { ok: false, error: 'invalid-payload' };
            }
            try {
                return await saveEditorService?.clearEs3Password(gameKey);
            } catch (err: unknown) {
                const serialized = serializeIpcError(err, 'save-editor:clear-es3-password');
                console.error('[IPC][save-editor:clear-es3-password] Failed to clear ES3 password:', {
                    gameKey: sanitizeUserPaths(gameKey),
                    error: serialized.message,
                    stack: err instanceof Error && err.stack ? sanitizeAndRedactText(err.stack) : undefined,
                    causeChain: err instanceof Error && err.cause ? extractRedactedSanitizedCauseChain(err.cause) : undefined,
                });
                return { ok: false, error: serialized.message };
            }
        });

        ipcRegistrar.handle('save-editor:rename-file', async (_event, payload: unknown) => {
            const { gameKey, oldFileName, newFileName, overwrite } = isPlainObject(payload) ? payload : {};
            if (!isValidGameKey(gameKey) || !isValidFileName(oldFileName) || !isValidFileName(newFileName)) {
                console.warn('[IPC][save-editor:rename-file] Invalid payload:', {
                    gameKey: typeof gameKey === 'string' ? sanitizeUserPaths(gameKey) : typeof gameKey,
                    oldFileName: typeof oldFileName === 'string' ? sanitizeUserPaths(oldFileName) : typeof oldFileName,
                    newFileName: typeof newFileName === 'string' ? sanitizeUserPaths(newFileName) : typeof newFileName,
                });
                return { ok: false, error: 'invalid-payload' };
            }
            try {
                return await saveEditorService?.renameSaveFile(gameKey, oldFileName, newFileName, Boolean(overwrite));
            } catch (err: unknown) {
                const serialized = serializeIpcError(err, 'save-editor:rename-file');
                console.error('[IPC][save-editor:rename-file] Failed to rename save file:', {
                    gameKey: sanitizeUserPaths(gameKey),
                    oldFileName: sanitizeUserPaths(oldFileName),
                    newFileName: sanitizeUserPaths(newFileName),
                    error: serialized.message,
                    stack: err instanceof Error && err.stack ? sanitizeAndRedactText(err.stack) : undefined,
                    causeChain: err instanceof Error && err.cause ? extractRedactedSanitizedCauseChain(err.cause) : undefined,
                });
                return { ok: false, error: serialized.message, code: serialized.code };
            }
        });

        ipcRegistrar.handle('save-editor:delete-file', async (_event, payload: unknown) => {
            const { gameKey, fileName } = isPlainObject(payload) ? payload : {};
            if (!isValidGameKey(gameKey) || !isValidFileName(fileName)) {
                console.warn('[IPC][save-editor:delete-file] Invalid payload:', {
                    gameKey: typeof gameKey === 'string' ? sanitizeUserPaths(gameKey) : typeof gameKey,
                    fileName: typeof fileName === 'string' ? sanitizeUserPaths(fileName) : typeof fileName,
                });
                return { ok: false, error: 'invalid-payload' };
            }
            try {
                return await saveEditorService?.deleteSaveFile(gameKey, fileName);
            } catch (err: unknown) {
                const serialized = serializeIpcError(err, 'save-editor:delete-file');
                console.error('[IPC][save-editor:delete-file] Failed to delete save file:', {
                    gameKey: sanitizeUserPaths(gameKey),
                    fileName: sanitizeUserPaths(fileName),
                    error: serialized.message,
                    stack: err instanceof Error && err.stack ? sanitizeAndRedactText(err.stack) : undefined,
                    causeChain: err instanceof Error && err.cause ? extractRedactedSanitizedCauseChain(err.cause) : undefined,
                });
                return { ok: false, error: serialized.message, code: serialized.code };
            }
        });
    }
}
