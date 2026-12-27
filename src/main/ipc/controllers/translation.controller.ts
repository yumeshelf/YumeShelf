import { parseLanguageCode, type LanguageCode } from '@yumeshelf/i18n';
import { sanitizeAndRedactText } from '../error-serializer';
import type { ControllerIpcOptions } from '../types';

export class TranslationIpcController {
    constructor(private readonly options: ControllerIpcOptions) {}

    public registerHandlers(): void {
        const { ipcRegistrar, languagePackServices } = this.options;
        if (!ipcRegistrar) return;

        ipcRegistrar.handle('get-language-pack-manifest', async () => {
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

        ipcRegistrar.handle('install-language-pack', async (_event, code: unknown) => {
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
                const safeMessage = sanitizeAndRedactText(rawMessage).slice(0, 200);
                console.warn('[IPC][install-language-pack] Rejected invalid language code:', safeMessage);
                return { ok: false, reason: 'invalid-code', error: safeMessage };
            }
            return languagePackServices.installLanguagePack(validatedCode);
        });
    }
}
