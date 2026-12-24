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
