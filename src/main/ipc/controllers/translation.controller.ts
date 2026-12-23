import type { IpcMainInvokeEvent } from 'electron';
import { parseLanguageCode, type LanguageCode } from '@yumeshelf/i18n';
import { sanitizeUserPaths } from '../../../shared/path-sanitizer';
import { isAllowedWindowNavigation } from '../../window/navigation-guard';
import { RegisterIpcOptions } from '../types';

export class TranslationIpcController {
    constructor(private readonly options: RegisterIpcOptions) {}

    private assertAllowedSenderFrame(
        event: IpcMainInvokeEvent | undefined,
        channel: string,
        options?: { readonly failClosed?: boolean }
    ): void {
        const failClosed = options?.failClosed === true;
        const frameUrl = event?.senderFrame?.url;
        if (!frameUrl) {
            if (failClosed) {
                console.warn(`[IPC][${channel}] Rejected request with missing sender frame URL`);
                throw new Error('disallowed-sender-frame');
            }
            return;
        }
        const allowedHtmlPath =
            this.options.paths?.indexHtmlPath ?? this.options.paths?.saveEditorHtmlPath;
        const devServerUrl = process.env.VITE_DEV_SERVER_URL;
        if (!allowedHtmlPath && !devServerUrl) {
            if (failClosed) {
                console.warn(`[IPC][${channel}] Rejected request because no allowed origin is configured`);
                throw new Error('disallowed-sender-frame');
            }
            return;
        }
        if (
            !isAllowedWindowNavigation(frameUrl, {
                devServerUrl,
                allowedHtmlPath,
                platform: this.options.platform,
            })
        ) {
            console.warn(
                `[IPC][${channel}] Rejected request from disallowed frame:`,
                sanitizeUserPaths(frameUrl)
            );
            throw new Error('disallowed-sender-frame');
        }
    }

    public registerHandlers(): void {
        const { ipcMain, languagePackServices } = this.options;
        if (!ipcMain) return;

        ipcMain.handle('get-language-pack-manifest', async (event: IpcMainInvokeEvent) => {
            this.assertAllowedSenderFrame(event, 'get-language-pack-manifest', { failClosed: true });
            if (!languagePackServices) {
                return {
                    ok: false,
                    offline: false,
                    source: null,
                    error: 'services-unavailable',
                    repoUrl: null,
                    packs: []
                };
            }
            const result = await languagePackServices.fetchLanguageManifest();
            return {
                ok: result.ok,
                offline: result.offline,
                source: result.source,
                error: result.error,
                repoUrl: languagePackServices.repoUrl,
                packs: result.manifest ? result.manifest.packs : []
            };
        });

        ipcMain.handle('install-language-pack', async (event: IpcMainInvokeEvent, code: unknown) => {
            this.assertAllowedSenderFrame(event, 'install-language-pack', { failClosed: true });
            if (!languagePackServices) {
                return {
                    ok: false,
                    reason: 'services-unavailable',
                    error: 'Language pack services unavailable.'
                };
            }
            let validatedCode: LanguageCode;
            try {
                validatedCode = parseLanguageCode(code);
            } catch (err: unknown) {
                const rawMessage = err instanceof Error ? err.message : String(err);
                const safeMessage = sanitizeUserPaths(rawMessage).slice(0, 200);
                console.warn('[IPC][install-language-pack] Rejected invalid language code:', safeMessage);
                return { ok: false, reason: 'invalid-code', error: safeMessage };
            }
            return languagePackServices.installLanguagePack(validatedCode);
        });
    }
}
