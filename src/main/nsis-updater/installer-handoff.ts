import { spawn } from 'node:child_process';
import { formatSanitizedErrorForLog } from '../../shared/path-sanitizer';
import type { AppUpdateSummary } from '../app-updates/release-utils';
import type { AppUpdateStatusPayload } from '../../shared/types/ipc';
import { writeAtomicJson, type AtomicWriteOptions } from '../core/shared-io';
import { writeInstallerContract } from '../core/installer-contract-io';
import { formatInstallerLaunchLog, normalizeText } from './runtime';
import { pickReleaseName, pickReleaseNotes, type NsisUpdateInfoLike } from './update-info';

export interface PostUpdateMarkerMetadata {
    schemaVersion: 1;
    fromVersion: string;
    installedAt: string;
    releaseName: string;
    releaseNotes: string;
    releaseUrl: string;
    toVersion: string;
}

export interface ReleaseMetadataOverride {
    releaseName?: string;
    releaseNotes?: string;
    releaseUrl?: string;
    version?: string;
    fromVersion?: string;
}

export interface LaunchInstallerResult {
    launched: boolean;
    pid: number | null;
}

export interface InstallerHandoffConfig {
    app: Pick<Electron.App, 'getVersion' | 'quit'>;
    appendUpdateLog: (message: string) => Promise<void> | void;
    atomicWriteOptions?: AtomicWriteOptions;
    delay: (ms: number) => Promise<void>;
    emitStatus: (payload: AppUpdateStatusPayload) => void;
    getAllWindows?: () => Array<{ isDestroyed(): boolean; hide(): void }>;
    postUpdateMarkerFile: string;
    installHandoffMarkerFile?: string;
    writeInstallerContractFn?: typeof writeInstallerContract;
    releasePageUrl: string;
    spawnFn?: typeof spawn;
    quitDelayMs?: number;
}

export interface LaunchInstallerOptions {
    installerPath: string;
    logPrefix: string;
    onAfterLaunch?: () => Promise<void> | void;
    onBeforeLaunch?: () => Promise<void> | void;
    readyUpdate: Partial<AppUpdateSummary>;
    statusPatch?: Record<string, unknown>;
}

export interface PrepareInstallPhaseOptions {
    phase: 'install-preparing' | 'install-deferred' | 'install-handoff';
    update: Partial<AppUpdateSummary>;
    logMessage?: string;
}

export interface InstallerHandoff {
    buildReleaseMetadata: (updateInfo: NsisUpdateInfoLike | null | undefined, override?: ReleaseMetadataOverride) => PostUpdateMarkerMetadata;
    launchInstallerAndQuit: (options: LaunchInstallerOptions) => Promise<LaunchInstallerResult>;
    prepareInstallPhase: (options: PrepareInstallPhaseOptions) => Promise<void>;
    writePostUpdateMarker: (metadata: PostUpdateMarkerMetadata) => Promise<void>;
}

export function createInstallerHandoff({
    app,
    appendUpdateLog,
    atomicWriteOptions,
    delay,
    emitStatus,
    getAllWindows,
    postUpdateMarkerFile,
    installHandoffMarkerFile,
    writeInstallerContractFn,
    releasePageUrl,
    spawnFn,
    quitDelayMs
}: InstallerHandoffConfig): InstallerHandoff {
    async function launchInstallerAndQuit({
        installerPath,
        logPrefix,
        onAfterLaunch,
        onBeforeLaunch,
        readyUpdate,
        statusPatch = {}
    }: LaunchInstallerOptions): Promise<LaunchInstallerResult> {
        if (typeof onBeforeLaunch === 'function') {
            await onBeforeLaunch();
        }

        // Hide all active windows to avoid visual glitches or frozen white screens during handover
        try {
            const windows = (getAllWindows ?? (() => (require('electron') as typeof import('electron')).BrowserWindow.getAllWindows()))();
            windows.forEach(w => {
                if (w && !w.isDestroyed()) {
                    w.hide();
                }
            });
        } catch (hideError: unknown) {
            await appendUpdateLog(`${logPrefix} window-hide-error error=${formatSanitizedErrorForLog(hideError)}`);
        }

        if (installHandoffMarkerFile) {
            try {
                await (writeInstallerContractFn ?? writeInstallerContract)(
                    installHandoffMarkerFile,
                    {
                        install: {
                            source: installerPath,
                            deleteSetupFile: true
                        }
                    },
                    atomicWriteOptions
                );
                await appendUpdateLog(`${logPrefix} handoff-marker-written path=${installHandoffMarkerFile}`);
            } catch (markerError: unknown) {
                await appendUpdateLog(`${logPrefix} handoff-marker-write-failed error=${formatSanitizedErrorForLog(markerError)}`);
            }
        }

        try {
            const child = (spawnFn ?? spawn)(installerPath, ['--updated', '/S', '--force-run'], {
                detached: true,
                stdio: 'ignore',
                windowsHide: true
            });
            child.on('error', (spawnError: Error) => {
                void appendUpdateLog(
                    `${logPrefix} spawn-error error=${formatSanitizedErrorForLog(spawnError)}`
                );
            });
            child.unref();
            if (typeof onAfterLaunch === 'function') {
                await onAfterLaunch();
            }
            emitStatus({
                phase: 'install-handoff',
                update: {
                    ...readyUpdate,
                    ...statusPatch
                }
            });
            await appendUpdateLog(formatInstallerLaunchLog(logPrefix, child.pid, installerPath));
            const timer = setTimeout(() => {
                try {
                    app.quit();
                } catch (error: unknown) {
                    void appendUpdateLog(`${logPrefix} quit-failed error=${formatSanitizedErrorForLog(error)}`);
                }
            }, quitDelayMs ?? 80);
            timer.unref?.();
            return {
                launched: true,
                pid: child.pid || null
            };
        } catch (error: unknown) {
            await appendUpdateLog(`${logPrefix} launch-failed error=${formatSanitizedErrorForLog(error)}`);
            throw error;
        }
    }

    function buildReleaseMetadata(
        updateInfo: NsisUpdateInfoLike | null | undefined,
        override: ReleaseMetadataOverride = {}
    ): PostUpdateMarkerMetadata {
        return {
            schemaVersion: 1 as const,
            installedAt: new Date().toISOString(),
            releaseName: normalizeText(override.releaseName || pickReleaseName(updateInfo), ''),
            releaseNotes: normalizeText(override.releaseNotes || pickReleaseNotes(updateInfo), ''),
            releaseUrl: normalizeText(override.releaseUrl, releasePageUrl),
            toVersion: normalizeText(override.version || updateInfo?.version, ''),
            fromVersion: normalizeText(override.fromVersion || app.getVersion(), '')
        };
    }

    async function writePostUpdateMarker(metadata: PostUpdateMarkerMetadata): Promise<void> {
        await writeAtomicJson(postUpdateMarkerFile, metadata, atomicWriteOptions);
    }

    async function prepareInstallPhase({ phase, update, logMessage }: PrepareInstallPhaseOptions): Promise<void> {
        emitStatus({ phase, update });
        if (logMessage) {
            await appendUpdateLog(logMessage);
        }
        await delay(160);
    }

    return {
        buildReleaseMetadata,
        launchInstallerAndQuit,
        prepareInstallPhase,
        writePostUpdateMarker
    };
}
