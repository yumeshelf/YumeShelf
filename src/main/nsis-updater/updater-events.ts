import { formatSanitizedErrorForLog } from '../../shared/path-sanitizer';
import { normalizeText, type UpdaterRuntimeInfo } from './runtime';
import type { NsisUpdateInfoLike } from './update-info';

export interface UpdaterEventEmitterLike {
    __yumeshelfRuntime?: UpdaterRuntimeInfo;
    on(event: 'checking-for-update', listener: () => void): unknown;
    on(event: 'update-available', listener: (updateInfo: NsisUpdateInfoLike) => void): unknown;
    on(event: 'update-not-available', listener: () => void): unknown;
    on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface EventLoggingOptions {
    appendUpdateLog: (message: string) => Promise<void> | void;
    latestDownloadedEventRef: { set(val: unknown): void; get(): unknown };
    latestUpdateInfoRef: { set(val: NsisUpdateInfoLike | null): void; get(): NsisUpdateInfoLike | null };
    updater: UpdaterEventEmitterLike;
}

export function attachUpdaterEventLogging({
    appendUpdateLog,
    latestDownloadedEventRef,
    latestUpdateInfoRef,
    updater
}: EventLoggingOptions): void {
    updater.on('checking-for-update', () => {
        void appendUpdateLog(`nsis-updater checking-for-update runtime=${JSON.stringify(updater.__yumeshelfRuntime || null)}`);
    });

    updater.on('update-available', (updateInfo: NsisUpdateInfoLike) => {
        latestUpdateInfoRef.set(updateInfo);
        void appendUpdateLog(`nsis-updater update-available version=${normalizeText(updateInfo?.version, '')} releaseName=${normalizeText(updateInfo?.releaseName, '')} releaseDate=${normalizeText(updateInfo?.releaseDate, '')}`);
    });

    updater.on('update-not-available', () => {
        latestUpdateInfoRef.set(null);
        latestDownloadedEventRef.set(null);
        void appendUpdateLog('nsis-updater update-not-available');
    });

    updater.on('error', (error: Error) => {
        void appendUpdateLog(`nsis-updater error=${formatSanitizedErrorForLog(error)}`);
    });
}
