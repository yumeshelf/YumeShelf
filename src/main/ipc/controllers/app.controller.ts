import * as fsSync from 'node:fs';
import { MAX_NORMALIZED_LOCALE_DISPLAY_LENGTH, normalizeLanguageCode } from '@yumeshelf/i18n';
import { redactSecrets } from '@yumeshelf/translator';
import { isPlainObject } from '../../../shared/object-guards';
import { sanitizeUserPaths } from '../../../shared/path-sanitizer';
import type { BootstrapAppOptions, IpcBootstrapResult } from '../../../shared/types/ipc';
import {
    extractRedactedSanitizedCauseChain,
    sanitizeAndRedactText,
    serializeIpcError,
} from '../error-serializer';
import type { ControllerIpcOptions } from '../types';

export type DevAutoLaunchState = 'off' | 'on' | 'minimized';

const MAX_UPDATE_DEBUG_LOG_CHARS = 4096;

function safeSerializeDebugMessage(message: unknown): string {
    if (typeof message === 'string') return message;
    if (message === undefined || message === null) return '';
    const seen = new WeakSet<object>();
    try {
        const serialized = JSON.stringify(message, (_key, value: unknown) => {
            if (typeof value === 'object' && value !== null) {
                if (seen.has(value)) return '[Circular]';
                seen.add(value);
            }
            if (typeof value === 'bigint') return value.toString();
            return value;
        });
        return typeof serialized === 'string' ? serialized : String(message);
    } catch {
        return sanitizeUserPaths(message);
    }
}

function sanitizeBootstrapAppOptions(options: unknown): BootstrapAppOptions {
    if (!isPlainObject(options)) {
        return {};
    }
    const sanitized: {
        language?: string;
    } = {};

    if (
        typeof options.language === 'string' &&
        options.language.length <= MAX_NORMALIZED_LOCALE_DISPLAY_LENGTH
    ) {
        const normalizedLanguage = normalizeLanguageCode(options.language);
        if (normalizedLanguage) {
            sanitized.language = normalizedLanguage;
        }
    }

    return sanitized;
}

export class AppIpcController {
    private devAutoLaunchState: DevAutoLaunchState = 'off';

    constructor(private readonly options: ControllerIpcOptions) {}

    private isAppPackaged(): boolean {
        const app = this.options.app;
        if (!app) return false;
        const packaged: unknown = app.isPackaged;
        if (typeof packaged === 'boolean') return packaged;
        if (typeof packaged === 'function') return Boolean((packaged as () => unknown)());
        return false;
    }

    private parseAutoLaunchSetting(configVal: unknown): { openAtLogin: boolean; args: string[]; value: DevAutoLaunchState } {
        let value: DevAutoLaunchState = 'off';
        if (configVal === 'minimized') {
            value = 'minimized';
        } else if (configVal === 'on' || configVal === 'true' || configVal === true) {
            value = 'on';
        }
        const openAtLogin = (value === 'on' || value === 'minimized');
        const args = (value === 'minimized') ? ['--minimized'] : [];
        return { openAtLogin, args, value };
    }

    public initStartupAutoLaunch(): void {
        const { app, paths } = this.options;
        if (!app || !paths?.dbFile || !fsSync.existsSync(paths.dbFile)) return;

        try {
            const raw = fsSync.readFileSync(paths.dbFile, 'utf8');
            const data = JSON.parse(raw);
            const rawAutoLaunch = data.config?.autoLaunch ?? data.autoLaunch;
            const { openAtLogin, args, value } = this.parseAutoLaunchSetting(rawAutoLaunch);

            if (!this.isAppPackaged()) {
                this.devAutoLaunchState = value;
                console.log(`[AUTO-LAUNCH][DEV][STARTUP] Synced devAutoLaunchState: ${this.devAutoLaunchState}`);
                return;
            }

            if (typeof app.setLoginItemSettings === 'function') {
                app.setLoginItemSettings({ openAtLogin, args });
                console.log(`[AUTO-LAUNCH][STARTUP] Synced OS startup settings: openAtLogin=${openAtLogin}, args=${JSON.stringify(args)}`);
            }
        } catch (error) {
            console.error('[AUTO-LAUNCH][STARTUP] Failed to sync autoLaunch settings:', {
                errorChain: extractRedactedSanitizedCauseChain(error),
            });
        }
    }

    public registerHandlers(): void {
        const { ipcRegistrar, app, shell, startupServices, appUpdateServices, languagePackServices } = this.options;
        if (!ipcRegistrar) return;

        this.initStartupAutoLaunch();

        ipcRegistrar.handle('get-app-version', () => (typeof app?.getVersion === 'function' ? app.getVersion() : '1.5.12'));
        ipcRegistrar.handle('is-dev', () => !this.isAppPackaged());

        ipcRegistrar.handle('get-language-state', async () => languagePackServices?.buildLanguageState());
        ipcRegistrar.handle('bootstrap-app', async (event, options = {}) => {
            const sanitizedOptions = sanitizeBootstrapAppOptions(options);
            const bootstrapData = await startupServices?.bootstrapAppState(event.sender, sanitizedOptions);
            if (typeof startupServices?.triggerBackgroundChecks === 'function') {
                setImmediate(() => {
                    Promise.resolve()
                        .then(() =>
                            startupServices.triggerBackgroundChecks({
                                deferredAppUpdateInstall: bootstrapData?.deferredAppUpdateInstall,
                                appUpdatesMode: bootstrapData?.bootChecks?.appUpdatesMode,
                                languagePackUpdatesMode: bootstrapData?.bootChecks?.languagePackUpdatesMode,
                            })
                        )
                        .catch((error: unknown) => {
                            const rawMsg = error instanceof Error ? error.message : String(error);
                            console.warn(
                                '[IPC][bootstrap-app] triggerBackgroundChecks failed:',
                                sanitizeUserPaths(redactSecrets(rawMsg))
                            );
                        });
                });
            }
            return bootstrapData as unknown as IpcBootstrapResult;
        });

        ipcRegistrar.handle('log-app-update-debug', async (_event, message: unknown) => {
            if (typeof appUpdateServices?.logDebug === 'function') {
                const rawText = safeSerializeDebugMessage(message);
                const sanitized = sanitizeAndRedactText(rawText).slice(0, MAX_UPDATE_DEBUG_LOG_CHARS);
                await appUpdateServices.logDebug(sanitized);
            }
            return { ok: true };
        });

        ipcRegistrar.handle('start-app-update-download', async () => appUpdateServices?.startBackgroundDownload());
        ipcRegistrar.handle('restart-and-install-app-update', async () => appUpdateServices?.restartAndInstallDownloadedUpdate());
        ipcRegistrar.handle('schedule-app-update-next-launch', async () => appUpdateServices?.scheduleInstallOnNextLaunch());
        ipcRegistrar.handle('begin-deferred-app-update-install', async () => appUpdateServices?.beginDeferredInstallOnLaunch());
        ipcRegistrar.handle('open-app-update-download-page', async () => appUpdateServices?.openAppUpdateDownloadPage());

        ipcRegistrar.handle('open-external-url', async (_event, url: unknown) => {
            const normalizedUrl = typeof url === 'string' ? url.trim() : '';
            if (!normalizedUrl) {
                return { ok: false, reason: 'invalid-url' };
            }

            let parsed: URL;
            try {
                parsed = new URL(normalizedUrl);
            } catch {
                console.warn('[IPC][app:open-external-url] Blocked malformed URL:', sanitizeAndRedactText(normalizedUrl));
                return { ok: false, reason: 'invalid-url' };
            }

            if (!['https:', 'http:'].includes(parsed.protocol)) {
                console.warn('[IPC][app:open-external-url] Blocked unauthorized protocol:', sanitizeAndRedactText(normalizedUrl));
                return { ok: false, reason: 'unauthorized-protocol' };
            }

            try {
                await shell?.openExternal(parsed.href);
                return { ok: true };
            } catch (openErr) {
                console.warn(
                    '[IPC][app:open-external-url] Failed to open external URL:',
                    sanitizeAndRedactText(openErr instanceof Error ? openErr.message : String(openErr))
                );
                return { ok: false, reason: 'open-failed' };
            }
        });

        ipcRegistrar.handle('update:check', async () => appUpdateServices?.checkForAppUpdate());

        ipcRegistrar.handle('set-auto-launch', async (_event, enabled: unknown) => {
            const { openAtLogin, args, value } = this.parseAutoLaunchSetting(enabled);

            if (!this.isAppPackaged()) {
                this.devAutoLaunchState = value;
                console.log(`[AUTO-LAUNCH][DEV] Dev mode detected, mocking setAutoLaunch to: ${this.devAutoLaunchState}`);
                return { success: true, devMode: true, state: this.devAutoLaunchState };
            }

            try {
                if (typeof app?.setLoginItemSettings === 'function') {
                    app.setLoginItemSettings({ openAtLogin, args });
                }
                return { success: true };
            } catch (error: unknown) {
                const serialized = serializeIpcError(error, 'set-auto-launch');
                console.error('[AUTO-LAUNCH] Failed to set login item settings:', {
                    error: serialized.message,
                    errorChain: extractRedactedSanitizedCauseChain(error),
                });
                return { success: false, error: serialized.message };
            }
        });

        ipcRegistrar.handle('get-auto-launch', async () => {
            if (!this.isAppPackaged()) {
                console.log(`[AUTO-LAUNCH][DEV] Dev mode detected, returning mocked state: ${this.devAutoLaunchState}`);
                return this.devAutoLaunchState;
            }

            try {
                if (typeof app?.getLoginItemSettings === 'function') {
                    const settings = app.getLoginItemSettings() as { openAtLogin?: boolean; args?: readonly string[] };
                    const openAtLogin = settings.openAtLogin;
                    const hasMinimizedArg = Array.isArray(settings.args) && settings.args.includes('--minimized');
                    if (openAtLogin && hasMinimizedArg) return 'minimized';
                    if (openAtLogin) return 'on';
                    return 'off';
                }
                return 'off';
            } catch (error: unknown) {
                console.error('[AUTO-LAUNCH] Failed to get login item settings:', {
                    errorChain: extractRedactedSanitizedCauseChain(error),
                });
                return 'off';
            }
        });
    }
}
