import * as fs from 'node:fs/promises';
import { isPlainObject } from '../../shared/object-guards';
import {
    extractRedactedSanitizedCauseChain,
    sanitizeAndRedactText,
} from '../ipc/error-serializer';

export type DevAutoLaunchState = 'off' | 'on' | 'minimized';

export interface ParsedAutoLaunchSetting {
    openAtLogin: boolean;
    args: string[];
    value: DevAutoLaunchState;
}

export interface InitialStartupConfig {
    minimizeToTray: boolean;
    autoLaunch: DevAutoLaunchState;
}

export function parseAutoLaunchSetting(configVal: unknown): ParsedAutoLaunchSetting {
    let value: DevAutoLaunchState = 'off';
    if (configVal === 'minimized') {
        value = 'minimized';
    } else if (configVal === 'on' || configVal === 'true' || configVal === true) {
        value = 'on';
    }
    const openAtLogin = value === 'on' || value === 'minimized';
    const args = value === 'minimized' ? ['--minimized'] : [];
    return { openAtLogin, args, value };
}

function isEnoentError(error: unknown): boolean {
    return (
        error !== null &&
        typeof error === 'object' &&
        (error as NodeJS.ErrnoException).code === 'ENOENT'
    );
}

export async function readInitialStartupConfig(
    dbFilePath?: string
): Promise<InitialStartupConfig> {
    if (!dbFilePath) {
        return { minimizeToTray: false, autoLaunch: 'off' };
    }

    try {
        const raw = await fs.readFile(dbFilePath, 'utf8');
        const data: unknown = JSON.parse(raw);
        const root = isPlainObject(data) ? data : {};
        const config = isPlainObject(root.config) ? root.config : {};
        const minimizeToTray = config.minimizeToTray === true;
        const rawAutoLaunch = config.autoLaunch ?? root.autoLaunch;
        const { value: autoLaunch } = parseAutoLaunchSetting(rawAutoLaunch);
        return { minimizeToTray, autoLaunch };
    } catch (error: unknown) {
        if (!isEnoentError(error)) {
            console.warn('[STARTUP][CONFIG] Failed to read initial startup config:', {
                path: sanitizeAndRedactText(dbFilePath),
                errorChain: extractRedactedSanitizedCauseChain(error),
            });
        }
        return { minimizeToTray: false, autoLaunch: 'off' };
    }
}
