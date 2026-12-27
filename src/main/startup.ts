import type { App, WebContents } from 'electron';
import type { LocaleStateInput } from '@yumeshelf/i18n';
import type { CategoryNode, LibraryConfig, LogicalGame } from '@yumeshelf/library';
import { isPlainObject } from '../shared/object-guards';
import { extractSanitizedCauseChain, sanitizeUserPaths } from '../shared/path-sanitizer';
import type { BootStatusPayload, BootstrapAppOptions } from '../shared/types/ipc';
import type { AppUpdateCheckResult } from './app-updates/updater-strategy';
import type { DeferredInstallPrepareResult } from './app-updates/release-utils';
import type { PostUpdateNotice } from './app-updates/post-update';
import type {
    HostApplyLanguagePackUpdatesResult,
    HostLanguageManifestFetchResult,
    LanguagePackUpdateCandidate,
    LanguageState,
} from './language-packs/service';

export interface PostUpdateNotificationPayload {
    readonly notice: PostUpdateNotice;
    readonly languageState: LocaleStateInput | null;
    readonly preferredLanguage?: string;
}

export interface StartupServicesOptions {
    app: Pick<App, 'getVersion'>;
    checkForAppUpdate: () => Promise<AppUpdateCheckResult>;
    consumePostUpdateMarker: () => Promise<PostUpdateNotice | null>;
    prepareDeferredInstallOnLaunch: () => Promise<DeferredInstallPrepareResult>;
    preparePlaytimeSessions: () => Promise<void>;
    overlayPlaytimeSessions: <T extends object>(games: T[]) => Array<T & {
        basePlaytime: number;
        isRunning: boolean;
        playtime?: number;
    }>;
    logAppUpdateDebug: (message: string) => Promise<void> | void;
    applyLanguagePackUpdates: (
        candidates: readonly LanguagePackUpdateCandidate[],
        options?: { timeoutMs?: number; signal?: AbortSignal }
    ) => Promise<HostApplyLanguagePackUpdatesResult>;
    buildLanguageState: () => Promise<LanguageState>;
    fetchLanguageManifest: (options?: { timeoutMs?: number; signal?: AbortSignal }) => Promise<HostLanguageManifestFetchResult>;
    getLanguagePackUpdateCandidates: (
        state: LanguageState | null | undefined,
        manifest: HostLanguageManifestFetchResult['manifest']
    ) => LanguagePackUpdateCandidate[];
    getCategoryTree: () => Promise<readonly CategoryNode[]>;
    loadGamesForConfig: (config: LibraryConfig | null) => Promise<LogicalGame[]>;
    resolveLibraryConfig: () => Promise<LibraryConfig | null>;
    startupNetworkTimeoutMs: number;
    notifyPostUpdateComplete?: (payload: PostUpdateNotificationPayload) => void;
}

export interface TriggerBackgroundChecksOptions {
    readonly appUpdatesMode?: string;
    readonly languagePackUpdatesMode?: string;
    readonly deferredAppUpdateInstall?: { readonly pending?: boolean } | null;
}

function emitBootStatus(
    webContents: Pick<WebContents, 'isDestroyed' | 'send'> | null | undefined,
    payload: Omit<BootStatusPayload, 'scope' | 'timestamp'>
): void {
    if (!webContents || webContents.isDestroyed()) return;
    const message: BootStatusPayload = {
        scope: 'startup',
        timestamp: Date.now(),
        ...payload
    };
    webContents.send('boot-status', message);
}

export function createStartupServices({
    app,
    checkForAppUpdate,
    consumePostUpdateMarker,
    prepareDeferredInstallOnLaunch,
    preparePlaytimeSessions,
    overlayPlaytimeSessions,
    logAppUpdateDebug,
    applyLanguagePackUpdates,
    buildLanguageState,
    fetchLanguageManifest,
    getLanguagePackUpdateCandidates,
    getCategoryTree,
    loadGamesForConfig,
    resolveLibraryConfig,
    startupNetworkTimeoutMs,
    notifyPostUpdateComplete
}: StartupServicesOptions) {

    async function bootstrapAppState(
        webContents: Pick<WebContents, 'isDestroyed' | 'send'> | null | undefined,
        options: BootstrapAppOptions | null = {}
    ) {
        const safeOptions: BootstrapAppOptions = isPlainObject(options) ? options : {};
        const appUpdatesMode = String(safeOptions.appUpdatesMode || 'notify').toLowerCase();
        const languagePackUpdatesMode = String(safeOptions.languagePackUpdatesMode || 'automatic').toLowerCase();
        const preferredLanguage =
            typeof safeOptions.language === 'string' && safeOptions.language.trim()
                ? safeOptions.language.trim()
                : undefined;
        const postUpdateNotice = typeof consumePostUpdateMarker === 'function'
            ? await consumePostUpdateMarker()
            : null;
        if (typeof logAppUpdateDebug === 'function') {
            await logAppUpdateDebug(`bootstrapAppState postUpdateNotice=${JSON.stringify(postUpdateNotice ? {
                fromVersion: postUpdateNotice.fromVersion || '',
                installed: !!postUpdateNotice.installed,
                version: postUpdateNotice.version || ''
            } : null)} appUpdatesMode=${appUpdatesMode} languagePackUpdatesMode=${languagePackUpdatesMode}`);
        }
        const appUpdateCheck: AppUpdateCheckResult = {
            attempted: false,
            source: 'skipped',
            offline: false,
            timedOut: false,
            error: null,
            available: false,
            version: null,
            releaseName: '',
            releaseNotes: '',
            releaseUrl: undefined,
            downloadable: false,
            canSelfUpdate: false,
            selfApplicable: false,
            downloadReady: false,
            deferredUntilNextLaunch: false,
            checksumSha256: null,
            fallbackReason: null
        };
        const languagePackCheck = {
            attempted: false,
            source: 'skipped',
            offline: false,
            timedOut: false,
            error: null as string | null,
            updatesChecked: false,
            availableUpdates: [] as LanguagePackUpdateCandidate[],
            installedUpdates: [] as HostApplyLanguagePackUpdatesResult['installed'],
            failedUpdates: [] as HostApplyLanguagePackUpdatesResult['failed']
        };

        emitBootStatus(webContents, {
            key: 'boot_loading_language_state',
            fallbackText: 'Loading language settings'
        });
        let languageState = await buildLanguageState();
        console.log(`[MAIN][BOOT] buildLanguageState finished. app.getVersion() = ${app.getVersion()}, languageState.appVersion = ${languageState ? languageState.appVersion : 'null'}`);
        if (typeof preparePlaytimeSessions === 'function') {
            emitBootStatus(webContents, {
                key: 'boot_recovering_playtime_sessions',
                fallbackText: 'Recovering running game sessions'
            });
            await preparePlaytimeSessions();
        }
        const deferredAppUpdateInstall = typeof prepareDeferredInstallOnLaunch === 'function'
            ? await prepareDeferredInstallOnLaunch()
            : { pending: false, reason: 'not-supported' };

        if (deferredAppUpdateInstall?.pending) {
            emitBootStatus(webContents, {
                key: 'boot_update_preparing_install',
                fallbackText: 'Preparing installation',
                mode: 'update',
                showProgress: true,
                titleKey: 'boot_update_title',
                titleText: 'Installing YumeShelf update'
            });
            return {
                appVersion: app.getVersion(),
                languageState,
                config: null,
                games: [],
                categoryTree: [],
                bootChecks: {
                    appUpdatesMode,
                    appUpdateCheck,
                    languagePackUpdatesMode,
                    languagePackCheck
                },
                deferredAppUpdateInstall,
                postUpdateNotice
            };
        }

        emitBootStatus(webContents, {
            key: 'boot_checking_library_config',
            fallbackText: 'Checking library configuration'
        });
        const config = await resolveLibraryConfig();

        const emitPostUpdateNotificationIfEligible = (): void => {
            if (!postUpdateNotice || typeof notifyPostUpdateComplete !== 'function') {
                return;
            }
            try {
                notifyPostUpdateComplete({
                    notice: postUpdateNotice,
                    languageState: languageState ?? null,
                    ...(preferredLanguage !== undefined ? { preferredLanguage } : {}),
                });
            } catch (err: unknown) {
                console.warn('[MAIN][BOOT] Failed to dispatch post-update OS notification:', {
                    errorChain: extractSanitizedCauseChain(err),
                });
            }
        };

        if (!config?.libraryPath) {
            emitBootStatus(webContents, {
                key: 'boot_waiting_for_library_setup',
                fallbackText: 'Library not configured yet'
            });
            emitPostUpdateNotificationIfEligible();
            return {
                appVersion: app.getVersion(),
                languageState,
                config: config || null,
                games: [],
                categoryTree: [],
                bootChecks: {
                    appUpdatesMode,
                    appUpdateCheck,
                    languagePackUpdatesMode,
                    languagePackCheck
                },
                postUpdateNotice
            };
        }

        emitBootStatus(webContents, {
            key: 'boot_loading_library',
            fallbackText: 'Loading library'
        });
        const loadedGames = await loadGamesForConfig(config);
        const games = typeof overlayPlaytimeSessions === 'function'
            ? overlayPlaytimeSessions(loadedGames)
            : loadedGames;
        const categoryTree = typeof getCategoryTree === 'function'
            ? await getCategoryTree()
            : [];

        emitBootStatus(webContents, {
            key: 'boot_preparing_interface',
            fallbackText: 'Preparing interface'
        });

        emitPostUpdateNotificationIfEligible();
        console.log(`[MAIN][BOOT] bootstrapAppState complete. returning appVersion=${app.getVersion()} and languageState.appVersion=${languageState ? languageState.appVersion : 'null'}`);
        return {
            appVersion: app.getVersion(),
            languageState,
            config,
            games,
            categoryTree,
            bootChecks: {
                appUpdatesMode,
                appUpdateCheck,
                languagePackUpdatesMode,
                languagePackCheck
            },
            postUpdateNotice
        };
    }

    async function triggerBackgroundChecks(options: TriggerBackgroundChecksOptions = {}) {
        const appUpdatesMode = String(options.appUpdatesMode || 'notify').toLowerCase();
        const languagePackUpdatesMode = String(options.languagePackUpdatesMode || 'automatic').toLowerCase();
        const isDeferredPending = !!options.deferredAppUpdateInstall?.pending;

        // 1. App Update Background Check
        if (!isDeferredPending && appUpdatesMode !== 'off' && typeof checkForAppUpdate === 'function') {
            try {
                if (typeof logAppUpdateDebug === 'function') {
                    await logAppUpdateDebug(`triggerBackgroundChecks starting app-update check mode=${appUpdatesMode}`);
                }
                await checkForAppUpdate();
            } catch (error: unknown) {
                if (typeof logAppUpdateDebug === 'function') {
                    const detail = error instanceof Error ? (error.stack || error.message) : String(error ?? '');
                    await logAppUpdateDebug(`triggerBackgroundChecks app-update error=${detail}`);
                }
            }
        }

        // 2. Language Pack Background Check
        if (languagePackUpdatesMode !== 'off' && typeof fetchLanguageManifest === 'function') {
            try {
                const manifestResult = await fetchLanguageManifest({
                    timeoutMs: startupNetworkTimeoutMs
                });
                if (manifestResult?.ok && manifestResult.manifest && typeof getLanguagePackUpdateCandidates === 'function') {
                    const currentLangState = typeof buildLanguageState === 'function' ? await buildLanguageState() : null;
                    if (currentLangState) {
                        const candidates = getLanguagePackUpdateCandidates(currentLangState, manifestResult.manifest);
                        if (languagePackUpdatesMode === 'automatic' && candidates.length > 0 && !manifestResult.offline && typeof applyLanguagePackUpdates === 'function') {
                            await applyLanguagePackUpdates(candidates, { timeoutMs: startupNetworkTimeoutMs });
                        }
                    }
                }
            } catch (error: unknown) {
                if (typeof logAppUpdateDebug === 'function') {
                    const detail = error instanceof Error ? (error.stack || error.message) : String(error ?? '');
                    await logAppUpdateDebug(
                        `triggerBackgroundChecks language-pack error=${sanitizeUserPaths(detail)}`
                    );
                }
            }
        }
    }

    return {
        bootstrapAppState,
        triggerBackgroundChecks
    };
}

export type StartupServices = ReturnType<typeof createStartupServices>;
