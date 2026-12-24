import * as fs from 'node:fs/promises';
import { formatSanitizedErrorForLog, sanitizeUserPaths } from '../../shared/path-sanitizer';
import type {
    AppUpdateSummary,
    AppUpdateSummaryInput,
    DeferredInstallPrepareResult,
    DeferredInstallRunResult
} from '../app-updates/release-utils';
import type { AppUpdateStatusPayload } from '../../shared/types/ipc';
import type { CheckUpdateResult } from './check';
import type { InstallerHandoff, ReleaseMetadataOverride } from './installer-handoff';
import type { UpdaterRuntimeInfo } from './runtime';
import type { DownloadedState, UpdaterStateFiles } from './state-files';

export interface InstallActionResult {
    ok: boolean;
    reason?: string;
    error?: string;
}

export interface ScheduleInstallResult {
    ok: boolean;
    reason?: string;
    update?: AppUpdateSummary;
}

export interface InstallContext {
    postUpdateMarkerFile: string;
    releasePageUrl: string;
    stateFiles: Pick<
        UpdaterStateFiles,
        | 'getValidatedDownloadedStateForVersion'
        | 'clearDeferredInstallState'
        | 'clearDownloadedState'
        | 'getValidatedDeferredInstallState'
        | 'writeDeferredInstallState'
    >;
    installerHandoff: InstallerHandoff;
    summarizeReadyUpdateFromState: (state: DownloadedState, patch?: Partial<AppUpdateSummary>) => AppUpdateSummary;
    checkForUpdates: () => Promise<CheckUpdateResult>;
    emitStatus: (payload: AppUpdateStatusPayload) => void;
    summarizeUpdateState: (payload?: AppUpdateSummaryInput | null) => AppUpdateSummary;
    VERBOSE_UPDATE_LOG?: boolean;
    appendUpdateLog: (message: string) => Promise<void> | void;
    app: { getVersion(): string };
    compareVersions: (a: string, b: string) => number;
    resolveRuntime: () => UpdaterRuntimeInfo;
}

export async function installDownloadedUpdateNow(
    context: InstallContext,
    releaseMetadata: ReleaseMetadataOverride = {}
): Promise<InstallActionResult> {
    const {
        postUpdateMarkerFile,
        stateFiles,
        installerHandoff,
        summarizeReadyUpdateFromState
    } = context;

    const {
        getValidatedDownloadedStateForVersion,
        clearDeferredInstallState,
        clearDownloadedState
    } = stateFiles;

    const {
        buildReleaseMetadata,
        launchInstallerAndQuit,
        prepareInstallPhase,
        writePostUpdateMarker
    } = installerHandoff;

    const updateState = await context.checkForUpdates();
    if (!updateState.available || !updateState.updateInfo) {
        return { ok: false, reason: 'no-update' };
    }

    const candidateDownloaded = updateState.downloadedState !== undefined
        ? updateState.downloadedState
        : (updateState.updateInfo.version
            ? await getValidatedDownloadedStateForVersion(updateState.updateInfo.version)
            : null);
    const downloadedState =
        candidateDownloaded && candidateDownloaded.version === updateState.updateInfo.version
            ? candidateDownloaded
            : null;
    if (!downloadedState) {
        return { ok: false, reason: 'no-downloaded-update' };
    }

    const readyUpdate = summarizeReadyUpdateFromState(downloadedState);
    await clearDeferredInstallState();
    await writePostUpdateMarker(buildReleaseMetadata(updateState.updateInfo, {
        ...releaseMetadata,
        releaseName: releaseMetadata.releaseName || downloadedState.releaseName,
        releaseNotes: releaseMetadata.releaseNotes || downloadedState.releaseNotes,
        releaseUrl: releaseMetadata.releaseUrl || downloadedState.releaseUrl
    }));
    await prepareInstallPhase({
        logMessage: `nsis-updater preparing installer-launch version=${downloadedState.version} installer=${downloadedState.installerPath}`,
        phase: 'install-preparing',
        update: readyUpdate
    });

    try {
        await launchInstallerAndQuit({
            installerPath: downloadedState.installerPath,
            logPrefix: 'nsis-updater immediate-install',
            onAfterLaunch: () => clearDownloadedState(),
            readyUpdate
        });
        return { ok: true };
    } catch (error: unknown) {
        try {
            await fs.unlink(postUpdateMarkerFile);
        } catch {}
        const errObj = typeof error === 'object' && error !== null ? (error as { message?: unknown }) : null;
        return {
            error: sanitizeUserPaths(String(errObj?.message || error || '')),
            ok: false,
            reason: 'launch-failed'
        };
    }
}

export async function scheduleInstallOnNextLaunch(
    context: InstallContext,
    releaseMetadata: ReleaseMetadataOverride = {}
): Promise<ScheduleInstallResult> {
    const {
        releasePageUrl,
        stateFiles,
        emitStatus,
        summarizeUpdateState,
        VERBOSE_UPDATE_LOG,
        appendUpdateLog
    } = context;

    const {
        getValidatedDownloadedStateForVersion,
        writeDeferredInstallState
    } = stateFiles;

    const updateState = await context.checkForUpdates();
    if (!updateState.available || !updateState.updateInfo) {
        return { ok: false, reason: 'no-update' };
    }

    const candidateDownloaded = updateState.downloadedState !== undefined
        ? updateState.downloadedState
        : (updateState.updateInfo.version
            ? await getValidatedDownloadedStateForVersion(updateState.updateInfo.version)
            : null);
    const downloadedState =
        candidateDownloaded && candidateDownloaded.version === updateState.updateInfo.version
            ? candidateDownloaded
            : null;
    if (!downloadedState) {
        return { ok: false, reason: 'no-downloaded-update' };
    }

    const deferredState = {
        ...downloadedState,
        releaseName: releaseMetadata.releaseName || downloadedState.releaseName,
        releaseNotes: releaseMetadata.releaseNotes || downloadedState.releaseNotes,
        releaseUrl: releaseMetadata.releaseUrl || downloadedState.releaseUrl
    };
    await writeDeferredInstallState(deferredState);
    if (VERBOSE_UPDATE_LOG) {
        await appendUpdateLog(`nsis-updater deferred-install version=${deferredState.version} installer=${deferredState.installerPath}`);
    }

    const scheduledUpdate = summarizeUpdateState({
        available: true,
        canSelfUpdate: true,
        deferredUntilNextLaunch: true,
        downloadable: true,
        downloadReady: true,
        releaseName: deferredState.releaseName,
        releaseNotes: deferredState.releaseNotes,
        releaseUrl: deferredState.releaseUrl || releasePageUrl,
        selfApplicable: true,
        version: deferredState.version
    });
    emitStatus({
        phase: 'install-deferred',
        update: scheduledUpdate
    });

    return {
        ok: true,
        update: scheduledUpdate
    };
}

type ResolvedDeferredInstall =
    | { pending: true; update: AppUpdateSummary; deferredState: DownloadedState }
    | { pending: false; reason: string };

async function resolveValidatedDeferredInstall(context: InstallContext): Promise<ResolvedDeferredInstall> {
    const {
        app,
        compareVersions,
        stateFiles,
        resolveRuntime,
        appendUpdateLog,
        summarizeReadyUpdateFromState
    } = context;

    const {
        getValidatedDeferredInstallState,
        clearDeferredInstallState
    } = stateFiles;

    const runtime = resolveRuntime();
    if (!runtime.supported) {
        return { pending: false, reason: 'unsupported-runtime' };
    }

    const deferredState = await getValidatedDeferredInstallState();
    if (!deferredState) {
        return { pending: false, reason: 'no-deferred-update' };
    }

    if (compareVersions(app.getVersion(), deferredState.version) >= 0) {
        await clearDeferredInstallState();
        await appendUpdateLog(`deferred-install already-satisfied current=${app.getVersion()} target=${deferredState.version}`);
        return { pending: false, reason: 'already-installed' };
    }

    return {
        pending: true,
        deferredState,
        update: summarizeReadyUpdateFromState(deferredState, {
            deferredUntilNextLaunch: true
        })
    };
}

export async function prepareDeferredInstallOnLaunch(context: InstallContext): Promise<DeferredInstallPrepareResult> {
    const resolved = await resolveValidatedDeferredInstall(context);
    if (!resolved.pending) {
        return { pending: false, reason: resolved.reason };
    }
    return {
        pending: true,
        update: resolved.update
    };
}

export async function beginDeferredInstallOnLaunch(context: InstallContext): Promise<DeferredInstallRunResult> {
    const {
        app,
        releasePageUrl,
        postUpdateMarkerFile,
        stateFiles,
        installerHandoff,
        summarizeReadyUpdateFromState,
        appendUpdateLog
    } = context;

    const {
        clearDeferredInstallState
    } = stateFiles;

    const {
        writePostUpdateMarker,
        prepareInstallPhase,
        launchInstallerAndQuit
    } = installerHandoff;

    const resolved = await resolveValidatedDeferredInstall(context);
    if (!resolved.pending) {
        return {
            launched: false,
            pending: false,
            reason: resolved.reason
        };
    }

    const { deferredState } = resolved;

    await writePostUpdateMarker({
        schemaVersion: 1 as const,
        fromVersion: app.getVersion(),
        installedAt: new Date().toISOString(),
        releaseName: deferredState.releaseName,
        releaseNotes: deferredState.releaseNotes,
        releaseUrl: deferredState.releaseUrl || releasePageUrl,
        toVersion: deferredState.version
    });
    await prepareInstallPhase({
        logMessage: `deferred-install preparing version=${deferredState.version} installer=${deferredState.installerPath}`,
        phase: 'install-preparing',
        update: summarizeReadyUpdateFromState(deferredState, {
            deferredUntilNextLaunch: true
        })
    });

    try {
        await clearDeferredInstallState();
        const launchResult = await launchInstallerAndQuit({
            installerPath: deferredState.installerPath,
            logPrefix: 'deferred-install',
            readyUpdate: summarizeReadyUpdateFromState(deferredState, {
                deferredUntilNextLaunch: true
            }),
            statusPatch: {
                deferredUntilNextLaunch: true
            }
        });
        return {
            launched: launchResult.launched,
            pending: false,
            pid: launchResult.pid || null
        };
    } catch (error: unknown) {
        try {
            await fs.unlink(postUpdateMarkerFile);
        } catch {}
        await clearDeferredInstallState();
        const errObj = typeof error === 'object' && error !== null ? (error as { message?: unknown }) : null;
        await appendUpdateLog(`deferred-install launch-failed error=${formatSanitizedErrorForLog(error)}`);
        return {
            error: sanitizeUserPaths(String(errObj?.message || error || '')),
            launched: false,
            pending: false,
            reason: 'launch-failed'
        };
    }
}
