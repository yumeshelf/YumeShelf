import * as crypto from 'node:crypto';
import * as fsSync from 'node:fs';
import { pickExpectedSha512 } from '../app-updates/release-utils';
import { normalizeText } from './runtime';
import type { DownloadedState } from './state-files';

export interface UpdateInfoFileEntry {
    url?: string;
    name?: string;
    path?: string;
    sha512?: string;
}

export interface UpdateInfoReleaseNoteEntry {
    note?: string | null;
}

export interface NsisUpdateInfoLike {
    version?: string | null;
    releaseName?: string | null;
    releaseDate?: string | null;
    releaseNotes?: string | Array<string | UpdateInfoReleaseNoteEntry> | null;
    files?: UpdateInfoFileEntry[];
    sha512?: string | null;
}

export function pickReleaseName(updateInfo: NsisUpdateInfoLike | null | undefined): string {
    return normalizeText(updateInfo?.releaseName || updateInfo?.version || '', '');
}

export function pickReleaseNotes(updateInfo: NsisUpdateInfoLike | null | undefined): string {
    const raw = updateInfo?.releaseNotes;
    if (Array.isArray(raw)) {
        return raw
            .map((entry) => normalizeText(typeof entry === 'object' && entry !== null ? entry.note || entry : entry))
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

export function buildDownloadedState(
    updateInfo: NsisUpdateInfoLike | null | undefined,
    installerPath: string,
    releaseUrl: string
): DownloadedState {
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

export function normalizeDownloadedState(raw: unknown): DownloadedState | null {
    if (!raw || typeof raw !== 'object') return null;
    const record = raw as Record<string, unknown>;
    const schemaVersion = record.schemaVersion === undefined ? 1 : record.schemaVersion;
    if (schemaVersion !== 1) return null;
    if (!record.version || !record.installerPath) return null;
    return {
        schemaVersion: 1 as const,
        downloadedAt: normalizeText(record.downloadedAt, null),
        expectedSha512: normalizeText(record.expectedSha512, null),
        installerPath: String(record.installerPath),
        releaseName: normalizeText(record.releaseName, ''),
        releaseNotes: normalizeText(record.releaseNotes, ''),
        releaseUrl: normalizeText(record.releaseUrl, ''),
        version: String(record.version)
    };
}
