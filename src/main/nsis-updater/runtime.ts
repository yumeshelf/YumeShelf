import { sanitizeUserPaths } from '../../shared/path-sanitizer';
import { formatSafeUrlForLog } from '../core/http-download';

export interface UpdaterRuntimeInfo {
    channel: string;
    provider: string;
    supported: boolean;
    usesDevConfig: boolean;
}

export function toBoolean(value: unknown): boolean {
    return value === true;
}

export function isFakeVersionRun(): boolean {
    return process.argv.some(arg => /^-\d+\.\d+\.\d+$/.test(String(arg || '').trim()));
}

export function normalizeText(value: unknown, fallback: null): string | null;
export function normalizeText(value: unknown, fallback?: string): string;
export function normalizeText(value: unknown, fallback: string | null = ''): string | null {
    const text = String(value || '').trim();
    return text || fallback;
}

export function classifyErrorReason(error: unknown): string {
    const errObj = typeof error === 'object' && error !== null
        ? (error as { code?: unknown; message?: unknown })
        : null;
    const code = String(errObj?.code || '').toLowerCase();
    const message = String(errObj?.message || error || '').toLowerCase();
    if (message.includes('insecure-transport') || message.includes('non-https') || message.includes('insecure transport')) {
        return 'insecure-transport';
    }
    if (message.includes('checksum') || message.includes('sha512') || message.includes('integrity mismatch') || message.includes('security error')) {
        return 'checksum';
    }
    if (message.includes('signature')) return 'signature';
    if (code === 'enoent' || message.includes('no such file')) return 'missing-installer';
    if (message.includes('timed out') || message.includes('timeout') || message.includes('stalled') || code === 'etimedout' || code === 'esockettimedout') {
        return 'timeout';
    }
    if (code === 'econnreset' || code === 'econnrefused' || code === 'enetunreach' || code === 'ehostunreach' || code === 'eai_again' || message.includes('network') || message.includes('offline')) {
        return 'offline';
    }
    return code || 'download';
}

export function delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

export interface UpdaterLogger {
    debug(message: unknown): void;
    error(message: unknown): void;
    info(message: unknown): void;
    warn(message: unknown): void;
}

export function createUpdaterLogger(
    appendUpdateLog: (message: string) => unknown,
    verboseUpdateLog: boolean
): UpdaterLogger {
    function forward(level: string, message: unknown): void {
        if (level === 'debug' && !verboseUpdateLog) return;
        const text = normalizeText(message, '');
        if (!text) return;
        void appendUpdateLog(`nsis-updater:${level} ${text}`);
    }

    return {
        debug(message: unknown) {
            forward('debug', message);
        },
        error(message: unknown) {
            forward('error', message);
        },
        info(message: unknown) {
            forward('info', message);
        },
        warn(message: unknown) {
            forward('warn', message);
        }
    };
}

export function formatFeedConfigLog(
    currentVersion: string,
    runtimeChannel: string,
    feedUrl: string,
    targetVersion?: unknown,
    tagName?: unknown
): string {
    return `nsis-updater feed-config current=${currentVersion} runtime=${runtimeChannel} provider=generic url=${formatSafeUrlForLog(feedUrl)} target=${normalizeText(targetVersion, '')} tag=${normalizeText(tagName, '')}`;
}

export function formatInstallerLaunchLog(
    logPrefix: string,
    pid: number | string | undefined,
    installerPath: string
): string {
    return `${logPrefix} launched pid=${pid || 'unknown'} installer=${sanitizeUserPaths(installerPath)}`;
}

export function resolveUpdaterRuntime(app: { isPackaged: boolean }, isFakeRun: () => boolean): UpdaterRuntimeInfo {
    if (app.isPackaged) {
        return {
            channel: 'nsis',
            provider: 'github',
            supported: true,
            usesDevConfig: false
        };
    }

    if (isFakeRun()) {
        return {
            channel: 'development',
            provider: 'generic',
            supported: true,
            usesDevConfig: true
        };
    }

    return {
        channel: 'development',
        provider: 'none',
        supported: false,
        usesDevConfig: false
    };
}
