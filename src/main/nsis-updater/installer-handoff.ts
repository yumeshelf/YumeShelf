import { spawn } from 'node:child_process';
import { writeAtomicJson, type AtomicWriteOptions } from '../core/shared-io';
import { normalizeText } from './runtime';
import { pickReleaseName, pickReleaseNotes } from './update-info';

export interface PostUpdateMarkerMetadata {
    schemaVersion: 1;
    fromVersion: string;
    installedAt: string;
    releaseName: string;
    releaseNotes: string;
    releaseUrl: string;
    toVersion: string;
}

export interface InstallerHandoffConfig {
    app: any;
    appendUpdateLog: (message: string) => any;
    atomicWriteOptions?: AtomicWriteOptions;
    delay: (ms: number) => Promise<void>;
    emitStatus: (payload: any) => void;
    getAllWindows?: () => Array<{ isDestroyed(): boolean; hide(): void }>;
    postUpdateMarkerFile: string;
    releasePageUrl: string;
}

export interface LaunchInstallerOptions {
    installerPath: string;
    logPrefix: string;
    onAfterLaunch?: () => Promise<void> | void;
    onBeforeLaunch?: () => Promise<void> | void;
    readyUpdate: any;
    statusPatch?: any;
}

export function createInstallerHandoff({
    app,
    appendUpdateLog,
    atomicWriteOptions,
    delay,
    emitStatus,
    getAllWindows,
    postUpdateMarkerFile,
    releasePageUrl
}: InstallerHandoffConfig) {
    async function launchInstallerAndQuit({
        installerPath,
        logPrefix,
        onAfterLaunch,
        onBeforeLaunch,
        readyUpdate,
        statusPatch = {}
    }: LaunchInstallerOptions) {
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
        } catch (hideError) {
            await appendUpdateLog(`${logPrefix} window-hide-error error=${String(hideError)}`);
        }

        try {
            const child = spawn(installerPath, ['--updated', '/S', '--force-run'], {
                detached: true,
                stdio: 'ignore',
                windowsHide: true
            } as any);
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
            await appendUpdateLog(`${logPrefix} launched pid=${child.pid || 'unknown'} installer=${installerPath}`);
            setTimeout(() => {
                try {
                    app.quit();
                } catch (error) {
                    void appendUpdateLog(`${logPrefix} quit-failed error=${String((error as any)?.stack || error || '')}`);
                }
            }, 80);
            return {
                launched: true,
                pid: child.pid || null
            };
        } catch (error) {
            await appendUpdateLog(`${logPrefix} launch-failed error=${String((error as any)?.stack || error || '')}`);
            throw error;
        }
    }

    function buildReleaseMetadata(updateInfo: any, override: any = {}): PostUpdateMarkerMetadata {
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

    async function writePostUpdateMarker(metadata: PostUpdateMarkerMetadata) {
        await writeAtomicJson(postUpdateMarkerFile, metadata, atomicWriteOptions);
    }

    interface PrepareOptions {
        phase: string;
        update: any;
        logMessage?: string;
    }

    async function prepareInstallPhase({ phase, update, logMessage }: PrepareOptions) {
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
