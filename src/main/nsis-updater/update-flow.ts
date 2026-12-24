import * as http from 'node:http';
import * as https from 'node:https';
import type { downloadFile, DownloadFileFs } from '../core/http-download';
import type { PlatformInput } from '../../shared/path-subsumption';
import { checkForUpdates } from './check';
import { downloadUpdate } from './download';
import {
    installDownloadedUpdateNow,
    scheduleInstallOnNextLaunch,
    prepareDeferredInstallOnLaunch,
    beginDeferredInstallOnLaunch
} from './install';

export interface SetupUpdateFlowOptions {
    downloadFileImpl?: typeof downloadFile;
    httpClient?: Pick<typeof http, 'get'>;
    httpsClient?: Pick<typeof https, 'get'>;
    downloadFs?: DownloadFileFs;
    renameFn?: (src: string, dest: string) => Promise<void>;
    targetPlatform?: PlatformInput;
    [key: string]: any;
}

export function setupUpdateFlow(options: SetupUpdateFlowOptions): any {
    const context: any = {
        ...options,
        checkForUpdates: null,
        downloadUpdate: null,
        installDownloadedUpdateNow: null,
        scheduleInstallOnNextLaunch: null,
        prepareDeferredInstallOnLaunch: null,
        beginDeferredInstallOnLaunch: null
    };

    context.checkForUpdates = () => checkForUpdates(context);
    context.downloadUpdate = (releaseMetadata: any) => downloadUpdate(context, releaseMetadata);
    context.installDownloadedUpdateNow = (releaseMetadata: any) => installDownloadedUpdateNow(context, releaseMetadata);
    context.scheduleInstallOnNextLaunch = (releaseMetadata: any) => scheduleInstallOnNextLaunch(context, releaseMetadata);
    context.prepareDeferredInstallOnLaunch = () => prepareDeferredInstallOnLaunch(context);
    context.beginDeferredInstallOnLaunch = () => beginDeferredInstallOnLaunch(context);

    return {
        checkForUpdates: context.checkForUpdates,
        downloadUpdate: context.downloadUpdate,
        installDownloadedUpdateNow: context.installDownloadedUpdateNow,
        scheduleInstallOnNextLaunch: context.scheduleInstallOnNextLaunch,
        prepareDeferredInstallOnLaunch: context.prepareDeferredInstallOnLaunch,
        beginDeferredInstallOnLaunch: context.beginDeferredInstallOnLaunch
    };
}
