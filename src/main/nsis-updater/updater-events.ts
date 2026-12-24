import { normalizeText } from './runtime';

export interface EventLoggingOptions {
    appendUpdateLog: (message: string) => Promise<void>;
    latestDownloadedEventRef: { set(val: any): void; get(): any };
    latestUpdateInfoRef: { set(val: any): void; get(): any };
    updater: any;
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

    updater.on('update-available', (updateInfo: any) => {
        latestUpdateInfoRef.set(updateInfo);
        void appendUpdateLog(`nsis-updater update-available version=${normalizeText(updateInfo?.version, '')} releaseName=${normalizeText(updateInfo?.releaseName, '')} releaseDate=${normalizeText(updateInfo?.releaseDate, '')}`);
    });

    updater.on('update-not-available', () => {
        latestUpdateInfoRef.set(null);
        latestDownloadedEventRef.set(null);
        void appendUpdateLog('nsis-updater update-not-available');
    });

    updater.on('error', (error: any) => {
        void appendUpdateLog(`nsis-updater error=${String(error?.stack || error || '')}`);
    });
}
