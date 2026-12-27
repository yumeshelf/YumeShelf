import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { formatSanitizedErrorForLog } from '../../shared/path-sanitizer';
import { appendUpdateLog, enrichUpdateInfo, summarizeAppUpdate } from './helpers';
import {
    APP_UPDATE_RELEASE_PAGE_URL,
    formatDefaultAppUpdateSummary,
    normalizeRelease,
    pickExpectedSha512,
    sanitizeHttpsReleaseUrl
} from './release-utils';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

afterEach(async () => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop()!;
        await fs.rm(dir, { recursive: true, force: true });
    }
});

describe('sanitizeHttpsReleaseUrl', () => {
    it('preserves trimmed case-insensitive https URLs', () => {
        expect(
            sanitizeHttpsReleaseUrl('  HTTPS://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0  ')
        ).toBe('HTTPS://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0');
    });

    it('rejects non-https and credentialed URLs, falling back to validated fallback', () => {
        const validFallback = 'https://github.com/yumeshelf/YumeShelf/releases/tag/v2.0.0';
        const badInputs = [
            'http://evil.example/',
            'file:///etc/passwd',
            'javascript:alert(1)',
            'https://user:pass@evil.example/',
            'https://user@evil.example/',
            'https://:pass@evil.example/',
            '',
            '   ',
            null,
            undefined,
            42
        ];

        for (const bad of badInputs) {
            expect(sanitizeHttpsReleaseUrl(bad, validFallback)).toBe(validFallback);
        }
    });

    it('falls back to APP_UPDATE_RELEASE_PAGE_URL when fallback is invalid or credentialed', () => {
        expect(sanitizeHttpsReleaseUrl('http://evil.example/', 'http://also-evil.example/')).toBe(
            APP_UPDATE_RELEASE_PAGE_URL
        );
        expect(sanitizeHttpsReleaseUrl('javascript:alert(1)', 'https://user:pass@evil.example/')).toBe(
            APP_UPDATE_RELEASE_PAGE_URL
        );
        expect(sanitizeHttpsReleaseUrl('', '')).toBe(APP_UPDATE_RELEASE_PAGE_URL);
    });
});

describe('releaseUrl boundary enforcement', () => {
    it('normalizeRelease sanitizes html_url/url and validates fallbackReleasePageUrl', () => {
        const validFallback = 'https://github.com/yumeshelf/YumeShelf/releases/tag/v1.0.0';

        expect(
            normalizeRelease(
                { tag_name: 'v2.1.0', html_url: '  HTTPS://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0  ' },
                validFallback
            ).htmlUrl
        ).toBe('HTTPS://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0');

        expect(
            normalizeRelease({ tag_name: 'v2.1.0', html_url: 'http://evil.example/' }, validFallback).htmlUrl
        ).toBe(validFallback);

        expect(
            normalizeRelease({ tag_name: 'v2.1.0', url: 'https://user:pass@evil.example/' }, validFallback).htmlUrl
        ).toBe(validFallback);

        expect(
            normalizeRelease({ tag_name: 'v2.1.0', html_url: 'javascript:alert(1)' }, 'http://bad-fallback.example/')
                .htmlUrl
        ).toBe(APP_UPDATE_RELEASE_PAGE_URL);
    });

    it('formatDefaultAppUpdateSummary sanitizes releaseUrl and defaults empty fallback to APP_UPDATE_RELEASE_PAGE_URL', () => {
        expect(
            formatDefaultAppUpdateSummary({ releaseUrl: 'http://evil.example/' }).releaseUrl
        ).toBe(APP_UPDATE_RELEASE_PAGE_URL);

        expect(
            formatDefaultAppUpdateSummary({ releaseUrl: 'https://user:pass@evil.example/' }, 'http://bad.example/')
                .releaseUrl
        ).toBe(APP_UPDATE_RELEASE_PAGE_URL);

        expect(
            formatDefaultAppUpdateSummary({
                releaseUrl: '  HTTPS://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0  '
            }).releaseUrl
        ).toBe('HTTPS://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0');
    });

    it('summarizeAppUpdate rejects non-https/credentialed releaseUrl and preserves trimmed https', () => {
        expect(summarizeAppUpdate({}, { available: true, releaseUrl: 'http://evil.example/' }).releaseUrl).toBe(
            APP_UPDATE_RELEASE_PAGE_URL
        );
        expect(
            summarizeAppUpdate({}, { available: true, releaseUrl: 'https://user:pass@evil.example/' }).releaseUrl
        ).toBe(APP_UPDATE_RELEASE_PAGE_URL);
        expect(
            summarizeAppUpdate(
                {},
                { available: true, releaseUrl: '  HTTPS://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0  ' }
            ).releaseUrl
        ).toBe('HTTPS://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0');
    });

    it('enrichUpdateInfo sanitizes both initial update.releaseUrl and newerReleases[0].htmlUrl', async () => {
        const tempDir = await makeTempDir('yumeshelf-enrich-');
        const makeContext = (htmlUrl: string) => ({
            app: { getVersion: () => '2.0.0' },
            updateCacheDir: tempDir,
            updateLogFile: path.join(tempDir, 'portable-update.log'),
            resolver: {
                resolveNewerReleases: async () => [
                    {
                        assets: [],
                        body: 'notes',
                        htmlUrl,
                        name: 'v2.1.0',
                        publishedAt: '2026-09-02T00:00:00Z',
                        tagName: 'v2.1.0',
                        version: '2.1.0'
                    }
                ]
            }
        });

        // Initial bad releaseUrl + bad newerReleases[0].htmlUrl -> APP_UPDATE_RELEASE_PAGE_URL
        const badBoth = await enrichUpdateInfo(
            makeContext('javascript:alert(1)'),
            { attempted: true, available: true, version: '2.1.0', releaseUrl: 'http://evil.example/' },
            { channel: 'nsis' }
        );
        expect(badBoth.releaseUrl).toBe(APP_UPDATE_RELEASE_PAGE_URL);

        // Initial valid trimmed HTTPS + bad newerReleases[0].htmlUrl -> preserves initial
        const badRefresh = await enrichUpdateInfo(
            makeContext('https://user:pass@evil.example/'),
            {
                attempted: true,
                available: true,
                version: '2.1.0',
                releaseUrl: '  HTTPS://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0  '
            },
            { channel: 'nsis' }
        );
        expect(badRefresh.releaseUrl).toBe('HTTPS://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0');

        // Initial bad + valid trimmed HTTPS newerReleases[0].htmlUrl -> uses refreshed URL
        const goodRefresh = await enrichUpdateInfo(
            makeContext('  HTTPS://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.1  '),
            { attempted: true, available: true, version: '2.1.0', releaseUrl: 'http://evil.example/' },
            { channel: 'nsis' }
        );
        expect(goodRefresh.releaseUrl).toBe('HTTPS://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.1');
    });
});

describe('pickExpectedSha512', () => {
    it('returns null for non-string and whitespace-only values', () => {
        expect(pickExpectedSha512({ sha512: 12345 })).toBeNull();
        expect(pickExpectedSha512({ sha512: '   \t  ' })).toBeNull();
        expect(pickExpectedSha512({ files: [{ url: 'app.exe', sha512: '' }] })).toBeNull();
        expect(pickExpectedSha512(null)).toBeNull();
    });
});

describe('appendUpdateLog redaction, rotation, and EISDIR resilience', () => {
    it('redacts Windows, macOS, and Linux user directories across multiline stacks', async () => {
        const tempDir = await makeTempDir('yumeshelf-log-redact-');
        const logFile = path.join(tempDir, 'portable-update.log');
        const ctx = { updateCacheDir: tempDir, updateLogFile: logFile };
        const stack = [
            'Error: boom',
            '    at win (C:\\Users\\Alice\\AppData\\Local\\Temp\\update.yml:1:1)',
            '    at mac (/Users/alice/Library/Application Support/YumeShelf/cache.yml:2:2)',
            '    at lin (/home/alice/.config/YumeShelf/cache.yml:3:3)'
        ].join('\n');

        await appendUpdateLog(ctx, `failure error=${stack}`);
        const content = await fs.readFile(logFile, 'utf8');

        expect(content).toContain('<USER_DIR>');
        expect(content).not.toContain('Alice');
        expect(content).not.toContain('alice');
        expect(content.match(/<USER_DIR>/g)?.length).toBeGreaterThanOrEqual(3);
    });

    it('creates missing log file and enforces size === maxLogBytes - 1 vs maxLogBytes rotation boundaries', async () => {
        const tempDir = await makeTempDir('yumeshelf-log-rotate-');
        const logFile = path.join(tempDir, 'portable-update.log');
        const backupFile = `${logFile}.1`;
        const maxLogBytes = 32;
        const ctx = { updateCacheDir: tempDir, updateLogFile: logFile, maxLogBytes };

        // First write creates the missing file cleanly without backup
        await appendUpdateLog(ctx, 'first');
        expect(await fs.readFile(logFile, 'utf8')).toContain('first');
        await expect(fs.access(backupFile)).rejects.toThrow();

        // size === maxLogBytes - 1 does NOT rotate
        const underContent = 'x'.repeat(maxLogBytes - 1);
        await fs.writeFile(logFile, underContent, 'utf8');
        await appendUpdateLog(ctx, 'still-here');
        await expect(fs.access(backupFile)).rejects.toThrow();
        const combined = await fs.readFile(logFile, 'utf8');
        expect(combined.startsWith(underContent)).toBe(true);
        expect(combined).toContain('still-here');

        // size === maxLogBytes rotates <logFile> to <logFile>.1 preserving prior content
        const exactContent = 'y'.repeat(maxLogBytes);
        await fs.writeFile(logFile, exactContent, 'utf8');
        await appendUpdateLog(ctx, 'after-rotate');
        expect(await fs.readFile(backupFile, 'utf8')).toBe(exactContent);
        const fresh = await fs.readFile(logFile, 'utf8');
        expect(fresh).toContain('after-rotate');
        expect(fresh).not.toContain(exactContent);
    });

    it('does not throw or rename directory when updateLogFile points at an existing directory (EISDIR)', async () => {
        const tempDir = await makeTempDir('yumeshelf-log-eisdir-');
        const dirAsLogFile = path.join(tempDir, 'dir-as-log');
        await fs.mkdir(dirAsLogFile);
        const ctx = { updateCacheDir: tempDir, updateLogFile: dirAsLogFile, maxLogBytes: 1 };

        await expect(appendUpdateLog(ctx, 'test')).resolves.toBeUndefined();
        const stat = await fs.stat(dirAsLogFile);
        expect(stat.isDirectory()).toBe(true);
        await expect(fs.access(`${dirAsLogFile}.1`)).rejects.toThrow();
    });
});

describe('formatSanitizedErrorForLog', () => {
    it('preserves nested Error.cause chains with path redaction', () => {
        const inner = new Error('inner ECONNRESET C:\\Users\\Alice\\cache');
        const outer = new Error('outer failure', { cause: inner });
        const formatted = formatSanitizedErrorForLog(outer);

        expect(formatted).toContain('outer failure');
        expect(formatted).toContain('causedBy[1]=');
        expect(formatted).toContain('inner ECONNRESET');
        expect(formatted).toContain('<USER_DIR>');
        expect(formatted).not.toContain('Alice');
    });

    it('terminates cleanly on cyclic causes', () => {
        const cyclic = new Error('cyclic failure') as Error & { cause?: unknown };
        cyclic.cause = cyclic;
        const formatted = formatSanitizedErrorForLog(cyclic);

        expect(formatted).toContain('cyclic failure');
        expect(formatted).not.toContain('causedBy[1]=');
    });

    it('redacts non-Error string cause paths', () => {
        const outer = new Error('outer failure', { cause: 'raw failure at /Users/alice/tmp/file' });
        const formatted = formatSanitizedErrorForLog(outer);

        expect(formatted).toContain('outer failure');
        expect(formatted).toContain('<USER_DIR>');
        expect(formatted).not.toContain('alice');
    });

    it('returns Unknown error for null and undefined', () => {
        expect(formatSanitizedErrorForLog(null)).toBe('Unknown error');
        expect(formatSanitizedErrorForLog(undefined)).toBe('Unknown error');
    });
});

describe('appendUpdateLog secret redaction', () => {
    it('redacts header-style secrets and sanitizes user paths', async () => {
        const dir = await makeTempDir('yumeshelf-update-redact-');
        const logFile = path.join(dir, 'update.log');
        await appendUpdateLog(
            { updateCacheDir: dir, updateLogFile: logFile },
            'fetch failed Authorization: Bearer secret-tok-123 at C:\\Users\\alice\\update.yml'
        );
        const content = await fs.readFile(logFile, 'utf8');
        expect(content).toContain('[REDACTED]');
        expect(content).toContain('<USER_DIR>');
        expect(content).not.toContain('secret-tok-123');
        expect(content).not.toContain('alice');
    });
});
