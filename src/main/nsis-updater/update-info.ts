import * as crypto from 'node:crypto';
import * as fsSync from 'node:fs';
import { pickExpectedSha512 } from '../app-updates/release-utils';
import { normalizeText } from './runtime';
import type { DownloadedState } from './state-files';

export function pickReleaseName(updateInfo: any): string {
    return normalizeText(updateInfo?.releaseName || updateInfo?.version || '', '');
}

export function pickReleaseNotes(updateInfo: any): string {
    const raw = updateInfo?.releaseNotes;
    if (Array.isArray(raw)) {
        return raw
            .map((entry) => normalizeText(entry?.note || entry))
            .filter(Boolean)
            .join('\n\n---\n\n');
    }
    return normalizeText(raw, '');
}

export async function sha512FileBase64(filePath: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha512');
        const stream = fsSync.createReadStream(filePath);
        stream.on('data', chunk => hash.update(chunk));
        stream.on('error', reject);
        stream.on('end', () => resolve(hash.digest('base64')));
    });
}

export function buildDownloadedState(updateInfo: any, installerPath: string, releaseUrl: string): DownloadedState {
    return {
        schemaVersion: 1 as const,
        downloadedAt: new Date().toISOString(),
        expectedSha512: pickExpectedSha512(updateInfo),
        installerPath: String(installerPath),
        releaseName: pickReleaseName(updateInfo),
        releaseNotes: pickReleaseNotes(updateInfo),
        releaseUrl: normalizeText(releaseUrl, ''),
        version: normalizeText(updateInfo?.version, '')
    };
}

export function normalizeDownloadedState(raw: any): DownloadedState | null {
    if (!raw || typeof raw !== 'object') return null;
    const schemaVersion = raw.schemaVersion === undefined ? 1 : raw.schemaVersion;
    if (schemaVersion !== 1) return null;
    if (!raw.version || !raw.installerPath) return null;
    return {
        schemaVersion: 1 as const,
        downloadedAt: normalizeText(raw.downloadedAt, null),
        expectedSha512: normalizeText(raw.expectedSha512, null),
        installerPath: String(raw.installerPath),
        releaseName: normalizeText(raw.releaseName, ''),
        releaseNotes: normalizeText(raw.releaseNotes, ''),
        releaseUrl: normalizeText(raw.releaseUrl, ''),
        version: String(raw.version)
    };
}
