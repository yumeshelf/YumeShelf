import * as http from 'node:http';
import * as https from 'node:https';
import type { downloadFile, DownloadFileFs } from '../core/http-download';
import type { PlatformInput } from '../../shared/path-subsumption';
import type {
    AppUpdateSummary,
    AppUpdateSummaryInput,
    DeferredInstallPrepareResult,
    DeferredInstallRunResult
} from '../app-updates/release-utils';
import type { AppUpdateStatusPayload } from '../../shared/types/ipc';
import { checkForUpdates, type CheckUpdateResult } from './check';
import { downloadUpdate, type DownloadReleaseMetadata } from './download';
import {
    installDownloadedUpdateNow,
    scheduleInstallOnNextLaunch,
    prepareDeferredInstallOnLaunch,
    beginDeferredInstallOnLaunch,
    type InstallActionResult,
    type ScheduleInstallResult
} from './install';
import type { InstallerHandoff, ReleaseMetadataOverride } from './installer-handoff';
import type { UpdaterRuntimeInfo } from './runtime';
import type {
    DownloadedState,
    DownloadUpdateActionResult,
    FeedOverride,
    NsisUpdaterWithRuntime,
    UpdaterState,
    UpdaterStateFiles
} from './state-files';

export interface SetupUpdateFlowOptions {
    app: { isPackaged: boolean; getVersion(): string };
    compareVersions: (a: string, b: string) => number;
    ensureDir: (dirPath: string) => Promise<void>;
    releasePageUrl: string;
    postUpdateMarkerFile: string;
    updateCacheDir: string;
    state: UpdaterState;
    stateFiles: UpdaterStateFiles;
    installerHandoff: InstallerHandoff;
    emitStatus: (payload: AppUpdateStatusPayload) => void;
    summarizeUpdateState: (payload?: AppUpdateSummaryInput | null) => AppUpdateSummary;
    summarizeReadyUpdateFromState: (stateObj: DownloadedState, patch?: Partial<AppUpdateSummary>) => AppUpdateSummary;
    createUpdater: () => NsisUpdaterWithRuntime;
    configureUpdaterFeed: (runtime: UpdaterRuntimeInfo) => Promise<{
        updater: NsisUpdaterWithRuntime;
        feedOverride: FeedOverride | null;
    }>;
    resolveRuntime: () => UpdaterRuntimeInfo;
    appendUpdateLog: (message: string) => Promise<void> | void;
    VERBOSE_UPDATE_LOG?: boolean;
    downloadFileImpl?: typeof downloadFile;
    httpClient?: Pick<typeof http, 'get'>;
    httpsClient?: Pick<typeof https, 'get'>;
    downloadFs?: DownloadFileFs;
    renameFn?: (src: string, dest: string) => Promise<void>;
    targetPlatform?: PlatformInput;
    downloadTimeoutMs?: number;
}

export interface UpdateFlow {
    checkForUpdates: () => Promise<CheckUpdateResult>;
    downloadUpdate: (releaseMetadata?: DownloadReleaseMetadata) => Promise<DownloadUpdateActionResult>;
    installDownloadedUpdateNow: (releaseMetadata?: ReleaseMetadataOverride) => Promise<InstallActionResult>;
    scheduleInstallOnNextLaunch: (releaseMetadata?: ReleaseMetadataOverride) => Promise<ScheduleInstallResult>;
    prepareDeferredInstallOnLaunch: () => Promise<DeferredInstallPrepareResult>;
    beginDeferredInstallOnLaunch: () => Promise<DeferredInstallRunResult>;
}

export function setupUpdateFlow(options: SetupUpdateFlowOptions): UpdateFlow {
    const runCheckForUpdates = (): Promise<CheckUpdateResult> => checkForUpdates(options);
    const context = {
        ...options,
        checkForUpdates: runCheckForUpdates
    };

    return {
        checkForUpdates: runCheckForUpdates,
        downloadUpdate: (releaseMetadata?: DownloadReleaseMetadata) => downloadUpdate(context, releaseMetadata),
        installDownloadedUpdateNow: (releaseMetadata?: ReleaseMetadataOverride) => installDownloadedUpdateNow(context, releaseMetadata),
        scheduleInstallOnNextLaunch: (releaseMetadata?: ReleaseMetadataOverride) => scheduleInstallOnNextLaunch(context, releaseMetadata),
        prepareDeferredInstallOnLaunch: () => prepareDeferredInstallOnLaunch(context),
        beginDeferredInstallOnLaunch: () => beginDeferredInstallOnLaunch(context)
    };
}
