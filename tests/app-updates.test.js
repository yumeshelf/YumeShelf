const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const crypto = require('node:crypto');

const {
    createAppUpdaterStrategy,
    MacUpdaterStrategyAdapter,
    NoopUpdaterStrategy,
    NsisUpdaterStrategyAdapter,
    createAppUpdateServices
} = require('../dist/main/app-updates');
const { setupFeedResolver } = require('../dist/main/app-updates/feed-resolver');
const { enrichUpdateInfo, appendUpdateLog } = require('../dist/main/app-updates/helpers');
const {
    APP_UPDATE_RELEASE_PAGE_URL,
    compareAppReleaseVersions,
    formatDefaultAppUpdateSummary
} = require('../dist/main/app-updates/release-utils');
const { resolveRuntimeUpdateStrategy } = require('../dist/main/app-updates/runtime-strategy');
const { checkForAppUpdate } = require('../dist/main/app-updates/check-service');
const { setupPostUpdateMarker } = require('../dist/main/app-updates/post-update');
const { createNsisUpdaterService } = require('../dist/main/nsis-updater');

const SAMPLE_DMG_BUFFER = Buffer.from('MOCK_DMG_CONTENT_YUMESHELF_FIXED_FIXTURE');
const SAMPLE_DMG_SHA512_BASE64 = crypto.createHash('sha512').update(SAMPLE_DMG_BUFFER).digest('base64');
const SAMPLE_DMG_SHA512_HEX = crypto.createHash('sha512').update(SAMPLE_DMG_BUFFER).digest('hex');
const MISMATCH_SHA512_BASE64 = crypto.createHash('sha512').update(Buffer.from('DIFFERENT_PAYLOAD_BYTES')).digest('base64');

function createMockHttpsClient(handler) {
    return {
        get(url, opts, cb) {
            const req = new EventEmitter();
            req.destroyed = false;
            req.setTimeout = () => req;
            req.destroy = (err) => {
                req.destroyed = true;
                if (err) {
                    queueMicrotask(() => req.emit('error', err));
                }
                return req;
            };
            queueMicrotask(() => handler(url, opts, req, cb));
            return req;
        }
    };
}

function createMockIncomingResponse(statusCode, headers, bodyBuffer) {
    const res = new PassThrough();
    res.statusCode = statusCode;
    res.headers = headers;
    res.complete = true;
    if (bodyBuffer !== undefined) {
        res.end(bodyBuffer);
    }
    return res;
}

function createMockFetchResponse(manifestUrl, manifestText, overrides = {}) {
    return {
        ok: true,
        status: 200,
        statusText: 'OK',
        url: manifestUrl,
        headers: { get: () => null },
        text: async () => manifestText,
        ...overrides
    };
}

test('MacUpdaterStrategyAdapter: createAppUpdaterStrategy routes darwin platform to MacUpdaterStrategyAdapter', () => {
    const strategy = createAppUpdaterStrategy({}, 'darwin');
    assert.ok(strategy instanceof MacUpdaterStrategyAdapter);
    strategy.dispose();
});

test('MacUpdaterStrategyAdapter: checkForUpdates parses latest-mac.yml and reports honest non-self-updating capabilities', async (t) => {
    const manifestUrl = 'https://github.com/yumeshelf/YumeShelf/releases/latest/download/latest-mac.yml';
    const manifestYaml = `
version: 2.1.0
files:
  - url: YumeShelf-2.1.0.dmg
    sha512: ${SAMPLE_DMG_SHA512_BASE64}
    size: ${SAMPLE_DMG_BUFFER.length}
path: YumeShelf-2.1.0.dmg
sha512: ${SAMPLE_DMG_SHA512_BASE64}
releaseDate: '2026-09-02T12:00:00.000Z'
releaseNotes: 'Fixed macOS process monitoring and added DMG updater.'
`;

    const mockFetch = async (url) => {
        assert.ok(url.includes('latest-mac.yml'));
        return createMockFetchResponse(manifestUrl, manifestYaml);
    };

    const logs = [];
    const adapter = new MacUpdaterStrategyAdapter({
        app: { getVersion: () => '2.0.5', isPackaged: true },
        fetch: mockFetch,
        feedUrl: manifestUrl,
        appendUpdateLog: (msg) => logs.push(msg)
    });
    t.afterEach(() => adapter.dispose());

    const result = await adapter.checkForUpdates();
    assert.equal(result.attempted, true);
    assert.equal(result.available, true);
    assert.equal(result.canSelfUpdate, false);
    assert.equal(result.selfApplicable, false);
    assert.equal(result.version, '2.1.0');
    assert.equal(result.checksumSha512, SAMPLE_DMG_SHA512_BASE64);
    assert.equal(result.downloadable, true);
    assert.equal(result.downloadReady, false);
    assert.equal(result.source, 'mac');
    assert.equal(result.artifactFileName, 'YumeShelf-2.1.0.dmg');
    assert.equal(result.artifactUrl, 'https://github.com/yumeshelf/YumeShelf/releases/latest/download/YumeShelf-2.1.0.dmg');
    assert.ok(logs.some((l) => l.includes('check completed')));
});

test('MacUpdaterStrategyAdapter: checkForUpdates returns available=false when manifest version is older or equal', async (t) => {
    const manifestUrl = 'https://github.com/yumeshelf/YumeShelf/releases/latest/download/latest-mac.yml';
    const manifestYaml = `
version: 2.0.5
path: YumeShelf-2.0.5.dmg
sha512: ${SAMPLE_DMG_SHA512_BASE64}
`;
    const mockFetch = async () => createMockFetchResponse(manifestUrl, manifestYaml);

    const adapter = new MacUpdaterStrategyAdapter({
        app: { getVersion: () => '2.0.5' },
        fetch: mockFetch,
        feedUrl: manifestUrl
    });
    t.afterEach(() => adapter.dispose());

    const result = await adapter.checkForUpdates();
    assert.equal(result.attempted, true);
    assert.equal(result.available, false);
    assert.equal(result.canSelfUpdate, false);
    assert.equal(result.selfApplicable, false);
    assert.equal(result.version, '2.0.5');
});

test('MacUpdaterStrategyAdapter: default (non-injected fetch) checkForUpdates routes through downloadBuffer with httpsClient and rejects redirect downgrades', async (t) => {
    const manifestUrl = 'https://github.com/yumeshelf/YumeShelf/releases/latest/download/latest-mac.yml';
    const manifestYaml = `
version: 2.1.0
path: YumeShelf-2.1.0.dmg
sha512: ${SAMPLE_DMG_SHA512_BASE64}
`;

    // Positive 200 OK path via httpsClient
    {
        const requestedUrls = [];
        const httpsClient = createMockHttpsClient((url, _opts, _req, cb) => {
            requestedUrls.push(String(url));
            cb(createMockIncomingResponse(200, { 'content-length': String(Buffer.byteLength(manifestYaml)) }, Buffer.from(manifestYaml, 'utf8')));
        });
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl: manifestUrl,
            httpsClient
        });
        t.after(() => adapter.dispose());

        const result = await adapter.checkForUpdates();
        assert.equal(result.available, true);
        assert.equal(result.version, '2.1.0');
        assert.deepEqual(requestedUrls, [manifestUrl]);
    }

    // Redirect downgrade to http:// and credentialed redirect Location:
    for (const badLocation of [
        'http://downgrade.example/latest-mac.yml?token=SECRET',
        'https://user:pass@github.com/org/repo/latest-mac.yml?token=SECRET'
    ]) {
        const logs = [];
        const httpsClient = createMockHttpsClient((_url, _opts, _req, cb) => {
            cb(createMockIncomingResponse(302, { location: badLocation }, Buffer.alloc(0)));
        });
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl: manifestUrl,
            httpsClient,
            appendUpdateLog: (msg) => logs.push(msg)
        });
        t.after(() => adapter.dispose());

        const result = await adapter.checkForUpdates();
        assert.equal(result.available, false);
        assert.equal(result.fallbackReason, 'insecure-transport');
        for (const line of logs) {
            assert.equal(line.includes('user:pass'), false);
            assert.equal(line.includes('SECRET'), false);
        }
    }

    // Exceeds 1 MiB ceiling via downloadBuffer
    {
        const httpsClient = createMockHttpsClient((_url, _opts, _req, cb) => {
            cb(createMockIncomingResponse(200, { 'content-length': String(1024 * 1024 + 10) }, Buffer.alloc(0)));
        });
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl: manifestUrl,
            httpsClient
        });
        t.after(() => adapter.dispose());

        const result = await adapter.checkForUpdates();
        assert.equal(result.available, false);
        assert.equal(result.fallbackReason, 'check-failed');
    }
});

test('MacUpdaterStrategyAdapter: enforces HTTPS and credential checks upfront and logs [invalid-url] without leaking secrets', async (t) => {
    // Plain http:// feed and artifact URLs (ahead of MISSING_CHECKSUM)
    {
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl: 'http://insecure-domain.com/latest-mac.yml'
        });
        t.after(() => adapter.dispose());

        const checkResult = await adapter.checkForUpdates();
        assert.equal(checkResult.available, false);
        assert.equal(checkResult.fallbackReason, 'insecure-transport');

        const downloadResult = await adapter.downloadUpdate({
            artifactUrl: 'http://insecure-domain.com/YumeShelf.dmg'
        });
        assert.equal(downloadResult.ok, false);
        assert.equal(downloadResult.reason, 'insecure-transport');
    }

    // Credentialed manifestUrl on injected-fetch path
    {
        let fetchCalls = 0;
        const logs = [];
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl: 'https://user:pass@github.com/org/repo/latest-mac.yml?token=SECRET',
            fetch: async () => { fetchCalls += 1; throw new Error('must not be called'); },
            appendUpdateLog: (msg) => logs.push(msg)
        });
        t.after(() => adapter.dispose());

        const result = await adapter.checkForUpdates();
        assert.equal(result.available, false);
        assert.equal(result.fallbackReason, 'insecure-transport');
        assert.equal(fetchCalls, 0);
        assert.ok(logs.some((l) => l.includes('https://github.com/org/repo/latest-mac.yml')));
        for (const l of logs) {
            assert.equal(l.includes('user:pass'), false);
            assert.equal(l.includes('SECRET'), false);
        }
    }

    // Credentialed artifactUrl without checksumSha512 rejects insecure-transport ahead of MISSING_CHECKSUM
    {
        let downloadFileCalls = 0;
        const logs = [];
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            updateCacheDir: os.tmpdir(),
            downloadFile: async () => { downloadFileCalls += 1; },
            appendUpdateLog: (msg) => logs.push(msg)
        });
        t.after(() => adapter.dispose());

        const res = await adapter.downloadUpdate({
            artifactUrl: 'https://user:pass@github.com/org/repo/YumeShelf-2.1.0.dmg?token=SECRET',
            artifactFileName: 'YumeShelf-2.1.0.dmg'
        });
        assert.equal(res.ok, false);
        assert.equal(res.reason, 'insecure-transport');
        assert.equal(downloadFileCalls, 0);
        assert.ok(logs.some((l) => l.includes('https://github.com/org/repo/YumeShelf-2.1.0.dmg')));
        for (const l of logs) {
            assert.equal(l.includes('user:pass'), false);
            assert.equal(l.includes('SECRET'), false);
        }
    }

    // Malformed manifestUrl and artifactUrl
    {
        let fetchCalls = 0;
        let downloadFileCalls = 0;
        const logs = [];
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl: 'not-a-valid-url?token=SECRET',
            fetch: async () => { fetchCalls += 1; throw new Error('must not be called'); },
            downloadFile: async () => { downloadFileCalls += 1; },
            appendUpdateLog: (msg) => logs.push(msg)
        });
        t.after(() => adapter.dispose());

        const checkRes = await adapter.checkForUpdates();
        assert.equal(checkRes.available, false);
        assert.equal(checkRes.fallbackReason, 'invalid-feed-url');
        assert.equal(fetchCalls, 0);

        const dlRes = await adapter.downloadUpdate({
            artifactUrl: 'not-a-valid-url?token=SECRET'
        });
        assert.equal(dlRes.ok, false);
        assert.equal(dlRes.reason, 'invalid-artifact-url');
        assert.equal(downloadFileCalls, 0);

        assert.ok(logs.some((l) => l.includes('[invalid-url]')));
        assert.equal(logs.some((l) => l.includes('SECRET')), false);
    }
});

test('MacUpdaterStrategyAdapter: injected-fetch handles non-OK, redirect, malformed res.url, 1 MiB cap, timeout, dispose, and split UTF-8', async (t) => {
    const manifestUrl = 'https://github.com/yumeshelf/YumeShelf/releases/latest/download/latest-mac.yml';

    // !res.ok cancels body
    {
        let cancelCalled = false;
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl: manifestUrl,
            fetch: async () => ({
                ok: false,
                status: 503,
                statusText: 'Service Unavailable',
                url: manifestUrl,
                headers: { get: () => null },
                body: { cancel: async () => { cancelCalled = true; } }
            })
        });
        t.after(() => adapter.dispose());

        const res = await adapter.checkForUpdates();
        assert.equal(res.available, false);
        assert.equal(res.fallbackReason, 'check-failed');
        assert.equal(cancelCalled, true);
    }

    // Redirected non-https / credentialed res.url cancels body and redacts log
    for (const badResUrl of [
        'http://evil.example/latest-mac.yml?token=SECRET',
        'https://user:pass@evil.example/latest-mac.yml?token=SECRET'
    ]) {
        let cancelCalled = false;
        const logs = [];
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl: manifestUrl,
            appendUpdateLog: (m) => logs.push(m),
            fetch: async () => ({
                ok: true,
                status: 200,
                statusText: 'OK',
                url: badResUrl,
                headers: { get: () => null },
                body: { cancel: async () => { cancelCalled = true; } }
            })
        });
        t.after(() => adapter.dispose());

        const res = await adapter.checkForUpdates();
        assert.equal(res.available, false);
        assert.equal(res.fallbackReason, 'insecure-transport');
        assert.equal(cancelCalled, true);
        assert.ok(logs.some((l) => l.includes('evil.example/latest-mac.yml')));
        for (const l of logs) {
            assert.equal(l.includes('user:pass'), false);
            assert.equal(l.includes('SECRET'), false);
        }
    }

    // Malformed res.url cancels body and returns check-failed
    {
        let cancelCalled = false;
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl: manifestUrl,
            fetch: async () => ({
                ok: true,
                status: 200,
                statusText: 'OK',
                url: '',
                headers: { get: () => null },
                body: { cancel: async () => { cancelCalled = true; } }
            })
        });
        t.after(() => adapter.dispose());

        const res = await adapter.checkForUpdates();
        assert.equal(res.available, false);
        assert.equal(res.fallbackReason, 'check-failed');
        assert.equal(cancelCalled, true);
    }

    // Streaming > 1 MiB overflow calls reader.cancel() AND reader.releaseLock()
    {
        let cancelCalls = 0;
        let releaseCalls = 0;
        let step = 0;
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl: manifestUrl,
            fetch: async () => ({
                ok: true,
                status: 200,
                statusText: 'OK',
                url: manifestUrl,
                headers: { get: () => null },
                body: {
                    getReader: () => ({
                        read: async () => {
                            step += 1;
                            if (step === 1) return { done: false, value: new Uint8Array(1024 * 1024) };
                            if (step === 2) return { done: false, value: new Uint8Array(1) };
                            return { done: true, value: undefined };
                        },
                        cancel: async () => { cancelCalls += 1; },
                        releaseLock: () => { releaseCalls += 1; }
                    })
                }
            })
        });
        t.after(() => adapter.dispose());

        const res = await adapter.checkForUpdates();
        assert.equal(res.available, false);
        assert.equal(res.fallbackReason, 'check-failed');
        assert.ok(cancelCalls >= 1);
        assert.equal(releaseCalls, 1);
    }

    // Hanging mid-stream timeout with short downloadTimeoutMs
    {
        let releaseCalls = 0;
        let cancelCalls = 0;
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl: manifestUrl,
            downloadTimeoutMs: 25,
            fetch: async (_url, init) => ({
                ok: true,
                status: 200,
                statusText: 'OK',
                url: manifestUrl,
                headers: { get: () => null },
                body: {
                    getReader: () => ({
                        read: () => new Promise((_resolve, reject) => {
                            init.signal.addEventListener('abort', () => {
                                reject(init.signal.reason || new Error('aborted'));
                            }, { once: true });
                        }),
                        cancel: async () => { cancelCalls += 1; },
                        releaseLock: () => { releaseCalls += 1; }
                    })
                }
            })
        });
        t.after(() => adapter.dispose());

        const res = await adapter.checkForUpdates();
        assert.equal(res.available, false);
        assert.equal(res.fallbackReason, 'check-failed');
        assert.equal(releaseCalls, 1);
        assert.ok(cancelCalls >= 1);
    }

    // Non-positive/non-finite downloadTimeoutMs (0, -1, NaN) does not clamp to 1ms
    for (const badTimeout of [0, -1, Number.NaN]) {
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl: manifestUrl,
            downloadTimeoutMs: badTimeout,
            fetch: async (_url, init) => {
                await new Promise((r) => setTimeout(r, 15));
                assert.equal(init.signal.aborted, false);
                return createMockFetchResponse(manifestUrl, `version: 2.1.0\npath: YumeShelf-2.1.0.dmg\nsha512: ${SAMPLE_DMG_SHA512_BASE64}\n`);
            }
        });
        t.after(() => adapter.dispose());

        const res = await adapter.checkForUpdates();
        assert.equal(res.available, true);
    }

    // Deterministic mid-stream dispose() abort
    {
        let readCount = 0;
        let cancelCalls = 0;
        let releaseCalls = 0;
        let capturedSignal = null;
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl: manifestUrl,
            fetch: async (_url, init) => {
                capturedSignal = init.signal;
                return {
                    ok: true,
                    status: 200,
                    statusText: 'OK',
                    url: manifestUrl,
                    headers: { get: () => null },
                    body: {
                        getReader: () => ({
                            read: async () => {
                                readCount += 1;
                                if (readCount === 1) {
                                    return { done: false, value: new TextEncoder().encode('version: 2.1.0\n') };
                                }
                                adapter.dispose();
                                return { done: false, value: new TextEncoder().encode('path: YumeShelf-2.1.0.dmg\n') };
                            },
                            cancel: async () => { cancelCalls += 1; },
                            releaseLock: () => { releaseCalls += 1; }
                        })
                    }
                };
            }
        });

        const res = await adapter.checkForUpdates();
        assert.equal(res.available, false);
        assert.equal(res.fallbackReason, 'check-failed');
        assert.equal(capturedSignal.aborted, true);
        assert.ok(cancelCalls >= 1);
        assert.equal(releaseCalls, 1);
    }

    // Positive multi-chunk UTF-8 decode splitting multi-byte character across chunks
    {
        const yaml = `version: 2.1.0\npath: YumeShelf-2.1.0.dmg\nsha512: ${SAMPLE_DMG_SHA512_BASE64}\nreleaseNotes: 'Café 日本語 update'\n`;
        const bytes = Buffer.from(yaml, 'utf8');
        const splitAt = bytes.indexOf(0xc3) + 1; // Split inside UTF-8 'é'
        const chunk1 = bytes.subarray(0, splitAt);
        const chunk2 = bytes.subarray(splitAt);
        let idx = 0;
        let releaseCalls = 0;
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl: manifestUrl,
            fetch: async () => ({
                ok: true,
                status: 200,
                statusText: 'OK',
                url: manifestUrl,
                headers: { get: () => null },
                body: {
                    getReader: () => ({
                        read: async () => {
                            idx += 1;
                            if (idx === 1) return { done: false, value: chunk1 };
                            if (idx === 2) return { done: false, value: chunk2 };
                            return { done: true, value: undefined };
                        },
                        cancel: async () => {},
                        releaseLock: () => { releaseCalls += 1; }
                    })
                }
            })
        });
        t.after(() => adapter.dispose());

        const res = await adapter.checkForUpdates();
        assert.equal(res.available, true);
        assert.equal(res.releaseNotes, 'Café 日本語 update');
        assert.equal(releaseCalls, 1);
    }

    // Pre-aborted dispose() before checkForUpdates()
    {
        let receivedAborted = null;
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl: manifestUrl,
            fetch: async (_url, init) => {
                receivedAborted = init.signal.aborted;
                throw new Error('aborted');
            }
        });
        adapter.dispose();

        const res = await adapter.checkForUpdates();
        assert.equal(receivedAborted, true);
        assert.equal(res.available, false);
        assert.equal(res.fallbackReason, 'check-failed');
    }
});

test('MacUpdaterStrategyAdapter: validates YAML types strictly and handles up-to-date empty-path manifests', async (t) => {
    const manifestUrl = 'https://github.com/yumeshelf/YumeShelf/releases/latest/download/latest-mac.yml';

    const invalidManifests = [
        `version: 2.1\npath: YumeShelf-2.1.0.dmg\nsha512: ${SAMPLE_DMG_SHA512_BASE64}\n`,
        `version: '   '\npath: YumeShelf-2.1.0.dmg\nsha512: ${SAMPLE_DMG_SHA512_BASE64}\n`,
        `version: '2.1.0'\npath: 123\nfiles:\n  - url: YumeShelf-2.1.0.dmg\n    sha512: ${SAMPLE_DMG_SHA512_BASE64}\n`,
        `version: '2.0.0'\npath: 123\nfiles:\n  - url: YumeShelf-2.0.0.dmg\n    sha512: ${SAMPLE_DMG_SHA512_BASE64}\n`,
        '[]',
        '"scalar"'
    ];

    for (const yaml of invalidManifests) {
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl: manifestUrl,
            fetch: async () => createMockFetchResponse(manifestUrl, yaml)
        });
        t.after(() => adapter.dispose());

        const res = await adapter.checkForUpdates();
        assert.equal(res.attempted, true);
        assert.equal(res.available, false);
        assert.equal(res.fallbackReason, 'check-failed');
    }

    // Valid up-to-date manifest omitting path and files[]
    {
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl: manifestUrl,
            fetch: async () => createMockFetchResponse(manifestUrl, "version: '2.0.5'\nfiles: []\n")
        });
        t.after(() => adapter.dispose());

        const res = await adapter.checkForUpdates();
        assert.equal(res.attempted, true);
        assert.equal(res.available, false);
        assert.equal(res.downloadable, false);
        assert.notEqual(res.fallbackReason, 'check-failed');
    }
});

test('MacUpdaterStrategyAdapter: derives baseDownloadUrl safely, encodes filenames, rejects traversal/absolute paths, and redacts artifactUrl logs', async (t) => {
    const cases = [
        {
            feedUrl: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/latest-mac.yml?foo=bar/baz',
            fileName: 'YumeShelf-2.1.0.dmg',
            expected: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf-2.1.0.dmg'
        },
        {
            feedUrl: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/latest-mac.yml#section/sub',
            fileName: 'YumeShelf-2.1.0.dmg',
            expected: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf-2.1.0.dmg'
        },
        {
            feedUrl: 'https://example.com/latest-mac.yml',
            fileName: 'YumeShelf-2.1.0.dmg',
            expected: 'https://example.com/YumeShelf-2.1.0.dmg'
        },
        {
            feedUrl: 'https://example.com//latest-mac.yml',
            fileName: 'YumeShelf-2.1.0.dmg',
            expected: 'https://example.com/YumeShelf-2.1.0.dmg'
        },
        {
            feedUrl: 'https://example.com/releases/latest-mac.yml?token=SECRET',
            fileName: 'YumeShelf 2.1.0.dmg',
            expected: 'https://example.com/releases/YumeShelf%202.1.0.dmg'
        }
    ];

    for (const c of cases) {
        const logs = [];
        const yaml = `version: '2.1.0'\npath: '${c.fileName}'\nsha512: '${SAMPLE_DMG_SHA512_BASE64}'\n`;
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl: c.feedUrl,
            appendUpdateLog: (m) => logs.push(m),
            fetch: async () => createMockFetchResponse(c.feedUrl, yaml)
        });
        t.after(() => adapter.dispose());

        const res = await adapter.checkForUpdates();
        assert.equal(res.available, true);
        assert.equal(res.artifactUrl, c.expected);
        assert.ok(logs.some((l) => l.includes(`artifactUrl=${c.expected}`)));
        assert.equal(logs.some((l) => l.includes('SECRET')), false);
    }

    // Traversal, absolute URL, and missing sha512 rejected
    for (const badPath of ['../../evil.dmg', 'https://evil.example/YumeShelf.dmg']) {
        const yaml = `version: '2.1.0'\npath: '${badPath}'\nsha512: '${SAMPLE_DMG_SHA512_BASE64}'\n`;
        const feedUrl = 'https://example.com/latest-mac.yml';
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl,
            fetch: async () => createMockFetchResponse(feedUrl, yaml)
        });
        t.after(() => adapter.dispose());

        const res = await adapter.checkForUpdates();
        assert.equal(res.available, false);
        assert.equal(res.fallbackReason, 'check-failed');
    }

    {
        const feedUrl = 'https://example.com/latest-mac.yml';
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl,
            fetch: async () => createMockFetchResponse(feedUrl, "version: '2.1.0'\npath: 'YumeShelf-2.1.0.dmg'\n")
        });
        t.after(() => adapter.dispose());

        const res = await adapter.checkForUpdates();
        assert.equal(res.available, false);
        assert.equal(res.fallbackReason, 'missing-checksum');
    }
});

test('MacUpdaterStrategyAdapter: sanitizes manifest.releaseUrl and openAppUpdateDownloadPage never opens unsafe URLs', async (t) => {
    const feedUrl = 'https://github.com/yumeshelf/YumeShelf/releases/latest/download/latest-mac.yml';
    for (const badUrl of ['file:///etc/passwd', 'http://evil.example/', 'https://user:pass@evil.example/']) {
        const yaml = `version: '2.1.0'\npath: 'YumeShelf-2.1.0.dmg'\nsha512: '${SAMPLE_DMG_SHA512_BASE64}'\nreleaseUrl: '${badUrl}'\n`;
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl,
            fetch: async () => createMockFetchResponse(feedUrl, yaml)
        });
        t.after(() => adapter.dispose());

        const res = await adapter.checkForUpdates();
        assert.equal(res.releaseUrl, APP_UPDATE_RELEASE_PAGE_URL);
    }

    {
        const yaml = `version: '2.1.0'\npath: 'YumeShelf-2.1.0.dmg'\nsha512: '${SAMPLE_DMG_SHA512_BASE64}'\nreleaseUrl: '  HTTPS://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0  '\n`;
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl,
            fetch: async () => createMockFetchResponse(feedUrl, yaml)
        });
        t.after(() => adapter.dispose());

        const res = await adapter.checkForUpdates();
        assert.equal(res.releaseUrl, 'HTTPS://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0');
    }

    // openAppUpdateDownloadPage spy
    {
        const opened = [];
        const services = createAppUpdateServices({
            app: { getVersion: () => '2.0.5', getPath: () => os.tmpdir(), isPackaged: true },
            broadcastStatus: () => {},
            compareVersions: compareAppReleaseVersions,
            openExternalUrl: (u) => opened.push(u),
            startupNetworkTimeoutMs: 1000,
            platform: 'darwin',
            updaterStrategy: {
                checkForUpdates: async () => ({
                    attempted: true,
                    available: true,
                    releaseUrl: 'https://user:pass@evil.example/download'
                }),
                downloadUpdate: async () => ({ ok: false }),
                installDownloadedUpdateNow: async () => ({ ok: false }),
                summarizeUpdateState: (u) => formatDefaultAppUpdateSummary(u)
            }
        });
        t.after(() => services.dispose());

        await services.checkForAppUpdate();
        const openRes = await services.openAppUpdateDownloadPage();
        assert.equal(openRes.releaseUrl, APP_UPDATE_RELEASE_PAGE_URL);
        assert.deepEqual(opened, [APP_UPDATE_RELEASE_PAGE_URL]);
    }
});

test('MacUpdaterStrategyAdapter: downloadUpdate verifies SHA-512 via httpsClient, forwards DI options, maps error codes, and handles dispose()', async (t) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-mac-dl-'));
    t.after(async () => {
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    const manifestUrl = 'https://github.com/yumeshelf/YumeShelf/releases/latest/download/latest-mac.yml';
    const manifestYaml = `version: 2.1.0\npath: YumeShelf-2.1.0.dmg\nsha512: ${SAMPLE_DMG_SHA512_BASE64}\n`;

    // 1. Happy path via real downloadFile + mock httpsClient
    {
        const broadcasts = [];
        const logs = [];
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            updateCacheDir: tempDir,
            fetch: async () => createMockFetchResponse(manifestUrl, manifestYaml),
            httpsClient: createMockHttpsClient((_url, _opts, _req, cb) => {
                cb(createMockIncomingResponse(200, { 'content-length': String(SAMPLE_DMG_BUFFER.length) }, SAMPLE_DMG_BUFFER));
            }),
            feedUrl: manifestUrl,
            broadcastStatus: (p) => broadcasts.push(p),
            appendUpdateLog: (m) => logs.push(m)
        });
        t.after(() => adapter.dispose());

        const check = await adapter.checkForUpdates();
        assert.equal(check.available, true);

        const downloadRes = await adapter.downloadUpdate(check);
        assert.equal(downloadRes.ok, true);
        assert.ok(downloadRes.artifactPath.endsWith('YumeShelf-2.1.0.dmg'));
        assert.equal((await fs.stat(downloadRes.artifactPath)).size, SAMPLE_DMG_BUFFER.length);
        assert.ok(broadcasts.some((b) => b.phase === 'download-started'));
        const readyEvent = broadcasts.find((b) => b.phase === 'download-ready');
        assert.ok(readyEvent);
        assert.equal(readyEvent.update.canSelfUpdate, false);
        assert.equal(readyEvent.update.selfApplicable, false);
        assert.equal(adapter.getDownloadedArtifactPath(), downloadRes.artifactPath);
    }

    // 2. Forwarded VerifiedArtifactDownloader options via downloadFile stub
    {
        let capturedOpts = null;
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            updateCacheDir: tempDir,
            downloadTimeoutMs: 4567,
            downloadFile: async (_url, _dest, opts) => {
                capturedOpts = opts;
            }
        });
        t.after(() => adapter.dispose());

        const res = await adapter.downloadUpdate({
            artifactUrl: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf-2.1.0.dmg',
            artifactFileName: 'YumeShelf-2.1.0.dmg',
            checksumSha512: SAMPLE_DMG_SHA512_BASE64
        });
        assert.equal(res.ok, true);
        assert.equal(capturedOpts.requireHttps, true);
        assert.equal(capturedOpts.emitUnknownTotalProgress, true);
        assert.deepEqual(capturedOpts.verifyDigest, { algorithm: 'sha512', expected: SAMPLE_DMG_SHA512_BASE64 });
        assert.equal(capturedOpts.timeoutMs, 4567);
        assert.ok(capturedOpts.signal);
    }

    // 3. Valid 64-byte Base64 digest byte mismatch + temp cleanup
    {
        const mismatchDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-mac-corrupt-'));
        t.after(async () => fs.rm(mismatchDir, { recursive: true, force: true }));
        const broadcasts = [];
        const logs = [];
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            updateCacheDir: mismatchDir,
            httpsClient: createMockHttpsClient((_url, _opts, _req, cb) => {
                cb(createMockIncomingResponse(200, { 'content-length': String(SAMPLE_DMG_BUFFER.length) }, SAMPLE_DMG_BUFFER));
            }),
            broadcastStatus: (p) => broadcasts.push(p),
            appendUpdateLog: (m) => logs.push(m)
        });
        t.after(() => adapter.dispose());

        const res = await adapter.downloadUpdate({
            artifactUrl: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf-2.1.0.dmg',
            artifactFileName: 'YumeShelf-2.1.0.dmg',
            checksumSha512: MISMATCH_SHA512_BASE64
        });
        assert.equal(res.ok, false);
        assert.equal(res.reason, 'checksum-mismatch');
        assert.equal((await fs.readdir(mismatchDir)).length, 0);
        assert.ok(broadcasts.some((b) => b.phase === 'download-failed' && b.reason === 'checksum-mismatch'));
        assert.ok(logs.some((l) => l.includes('checksum mismatch')));
    }

    // 4. Malformed sha512 format, MISSING_CHECKSUM, and redirect downgrade INSECURE_TRANSPORT
    {
        const errDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-mac-errs-'));
        t.after(async () => fs.rm(errDir, { recursive: true, force: true }));
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            updateCacheDir: errDir,
            httpsClient: createMockHttpsClient((_url, _opts, _req, cb) => {
                cb(createMockIncomingResponse(302, { location: 'http://downgrade.example/YumeShelf-2.1.0.dmg' }, Buffer.alloc(0)));
            })
        });
        t.after(() => adapter.dispose());

        const missing = await adapter.downloadUpdate({
            artifactUrl: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf-2.1.0.dmg',
            artifactFileName: 'YumeShelf-2.1.0.dmg'
        });
        assert.equal(missing.reason, 'missing-checksum');

        const malformed = await adapter.downloadUpdate({
            artifactUrl: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf-2.1.0.dmg',
            artifactFileName: 'YumeShelf-2.1.0.dmg',
            checksumSha512: 'WRONG_INVALID_HASH_BASE64_ABC123=='
        });
        assert.equal(malformed.reason, 'checksum-mismatch');

        const downgraded = await adapter.downloadUpdate({
            artifactUrl: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf-2.1.0.dmg',
            artifactFileName: 'YumeShelf-2.1.0.dmg',
            checksumSha512: SAMPLE_DMG_SHA512_BASE64
        });
        assert.equal(downgraded.reason, 'insecure-transport');
    }

    // 5. Missing cacheDir (omitted, whitespace-only, empty getPath)
    for (const opts of [
        {},
        { updateCacheDir: '   ' },
        { app: { getVersion: () => '2.0.5', getPath: () => '' } }
    ]) {
        let downloadFileCalls = 0;
        const adapter = new MacUpdaterStrategyAdapter({
            ...opts,
            downloadFile: async () => { downloadFileCalls += 1; }
        });
        t.after(() => adapter.dispose());

        const res = await adapter.downloadUpdate({
            artifactUrl: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf-2.1.0.dmg',
            artifactFileName: 'YumeShelf-2.1.0.dmg',
            checksumSha512: SAMPLE_DMG_SHA512_BASE64
        });
        assert.equal(res.ok, false);
        assert.equal(res.reason, 'missing-cache-dir');
        assert.equal(downloadFileCalls, 0);
    }

    // 6. Pre-aborted dispose() and mid-download dispose()
    {
        let receivedAborted = null;
        const broadcasts = [];
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            updateCacheDir: tempDir,
            broadcastStatus: (p) => broadcasts.push(p),
            downloadFile: async (_url, _dest, opts) => {
                receivedAborted = opts.signal.aborted;
                throw new Error('aborted');
            }
        });
        adapter.dispose();

        const res = await adapter.downloadUpdate({
            artifactUrl: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf-2.1.0.dmg',
            artifactFileName: 'YumeShelf-2.1.0.dmg',
            checksumSha512: SAMPLE_DMG_SHA512_BASE64
        });
        assert.equal(receivedAborted, true);
        assert.equal(res.ok, false);
        assert.equal(res.reason, 'download-error');
        assert.ok(broadcasts.some((b) => b.phase === 'download-failed'));
    }

    {
        const abortDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-mac-mid-abort-'));
        t.after(async () => fs.rm(abortDir, { recursive: true, force: true }));
        const broadcasts = [];
        const adapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            updateCacheDir: abortDir,
            broadcastStatus: (p) => broadcasts.push(p),
            httpsClient: createMockHttpsClient((_url, _opts, _req, cb) => {
                const res = new PassThrough();
                res.statusCode = 200;
                res.headers = { 'content-length': '1024' };
                res.complete = false;
                cb(res);
                res.write(Buffer.from('partial-chunk-bytes'));
                setTimeout(() => adapter.dispose(), 15);
            })
        });

        const res = await adapter.downloadUpdate({
            artifactUrl: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf-2.1.0.dmg',
            artifactFileName: 'YumeShelf-2.1.0.dmg',
            checksumSha512: SAMPLE_DMG_SHA512_BASE64
        });
        assert.equal(res.ok, false);
        assert.equal(res.reason, 'download-error');
        const dirEntries = await fs.readdir(abortDir);
        assert.equal(dirEntries.filter((f) => f.includes('.tmp.')).length, 0);
        assert.ok(broadcasts.some((b) => b.phase === 'download-failed'));
    }

    // 7. Returned .error redacts OS user paths
    {
        const adapterMac = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5' },
            feedUrl: manifestUrl,
            updateCacheDir: tempDir,
            fetch: async () => { throw new Error('boom /Users/alice/Library/Application Support/YumeShelf'); },
            downloadFile: async () => { throw new Error('boom /home/bob/.cache/yumeshelf'); }
        });
        t.after(() => adapterMac.dispose());

        const checkRes = await adapterMac.checkForUpdates();
        assert.ok(checkRes.error.includes('<USER_DIR>'));
        assert.equal(checkRes.error.includes('alice'), false);

        const dlRes = await adapterMac.downloadUpdate({
            artifactUrl: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf-2.1.0.dmg',
            artifactFileName: 'YumeShelf-2.1.0.dmg',
            checksumSha512: SAMPLE_DMG_SHA512_BASE64
        });
        assert.ok(dlRes.error.includes('<USER_DIR>'));
        assert.equal(dlRes.error.includes('bob'), false);
    }
});

test('MacUpdaterStrategyAdapter: installDownloadedUpdateNow returns manual-install-required and scheduleInstallOnNextLaunch isolates mac-staged-update.json', async (t) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-mac-staged-'));
    t.after(async () => {
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    const postUpdateMarkerFile = path.join(tempDir, 'post-update.json');
    const sentinelMarker = JSON.stringify({ sentinel: true });
    await fs.writeFile(postUpdateMarkerFile, sentinelMarker, 'utf8');

    const manifestUrl = 'https://github.com/yumeshelf/YumeShelf/releases/latest/download/latest-mac.yml';
    const broadcasts = [];
    const logs = [];
    const adapter = new MacUpdaterStrategyAdapter({
        app: { getVersion: () => '2.0.5' },
        updateCacheDir: tempDir,
        postUpdateMarkerFile,
        feedUrl: manifestUrl,
        fetch: async () => createMockFetchResponse(manifestUrl, `version: 2.1.0\npath: YumeShelf-2.1.0.dmg\nsha512: ${SAMPLE_DMG_SHA512_HEX}\n`),
        downloadFile: async (_url, targetPath) => {
            await fs.writeFile(targetPath, SAMPLE_DMG_BUFFER);
        },
        broadcastStatus: (p) => broadcasts.push(p),
        appendUpdateLog: (m) => logs.push(m)
    });
    t.after(() => adapter.dispose());

    const check = await adapter.checkForUpdates();
    const dl = await adapter.downloadUpdate(check);
    assert.equal(dl.ok, true);

    const installRes = await adapter.installDownloadedUpdateNow();
    assert.equal(installRes.ok, false);
    assert.equal(installRes.reason, 'manual-install-required');
    assert.equal(installRes.artifactPath, dl.artifactPath);

    const scheduleRes = await adapter.scheduleInstallOnNextLaunch({ version: '2.1.0' });
    assert.equal(scheduleRes.ok, true);

    // post-update.json preserved untouched
    assert.equal(await fs.readFile(postUpdateMarkerFile, 'utf8'), sentinelMarker);

    // mac-staged-update.json written atomically with schemaVersion 1 and Base64-canonicalized expectedSha512
    const staged = JSON.parse(await fs.readFile(path.join(tempDir, 'mac-staged-update.json'), 'utf8'));
    assert.equal(staged.schemaVersion, 1);
    assert.equal(staged.version, '2.1.0');
    assert.equal(staged.artifactPath, dl.artifactPath);
    assert.equal(staged.expectedSha512, SAMPLE_DMG_SHA512_BASE64);
    assert.ok(broadcasts.some((b) => b.phase === 'install-deferred' && b.update.deferredUntilNextLaunch === true));

    // missing-cache-dir on scheduleInstallOnNextLaunch
    {
        const noCacheLogs = [];
        const noCacheBroadcasts = [];
        let userDataVal = tempDir;
        const dynamicAdapter = new MacUpdaterStrategyAdapter({
            app: { getVersion: () => '2.0.5', getPath: () => userDataVal },
            postUpdateMarkerFile,
            feedUrl: manifestUrl,
            fetch: async () => createMockFetchResponse(manifestUrl, `version: 2.1.0\npath: YumeShelf-2.1.0.dmg\nsha512: ${SAMPLE_DMG_SHA512_BASE64}\n`),
            downloadFile: async (_url, targetPath) => {
                await fs.mkdir(path.dirname(targetPath), { recursive: true });
                await fs.writeFile(targetPath, SAMPLE_DMG_BUFFER);
            },
            broadcastStatus: (p) => noCacheBroadcasts.push(p),
            appendUpdateLog: (m) => noCacheLogs.push(m)
        });
        t.after(() => dynamicAdapter.dispose());

        const dynamicCheck = await dynamicAdapter.checkForUpdates();
        assert.equal((await dynamicAdapter.downloadUpdate(dynamicCheck)).ok, true);
        userDataVal = '';
        const missingScheduleRes = await dynamicAdapter.scheduleInstallOnNextLaunch({ version: '2.1.0' });
        assert.equal(missingScheduleRes.ok, false);
        assert.equal(missingScheduleRes.reason, 'missing-cache-dir');
        assert.equal(noCacheBroadcasts.some((b) => b.phase === 'install-deferred'), false);
        assert.ok(noCacheLogs.some((l) => l.includes('missing-cache-dir')));
        assert.equal(await fs.readFile(postUpdateMarkerFile, 'utf8'), sentinelMarker);
    }

    // write-failed when updateCacheDir points to an existing regular file
    {
        const blockerParent = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-mac-writefail-'));
        t.after(async () => fs.rm(blockerParent, { recursive: true, force: true }));
        const regularFileAsCacheDir = path.join(blockerParent, 'not-a-dir');
        await fs.writeFile(regularFileAsCacheDir, 'blocker', 'utf8');

        const failLogs = [];
        const failBroadcasts = [];
        let failMode = false;
        const fileCacheAdapter = new MacUpdaterStrategyAdapter({
            app: {
                getVersion: () => '2.0.5',
                getPath: () => (failMode ? regularFileAsCacheDir : tempDir)
            },
            downloadFile: async (_url, targetPath) => {
                await fs.mkdir(path.dirname(targetPath), { recursive: true });
                await fs.writeFile(targetPath, SAMPLE_DMG_BUFFER);
            },
            broadcastStatus: (p) => failBroadcasts.push(p),
            appendUpdateLog: (m) => failLogs.push(m)
        });
        t.after(() => fileCacheAdapter.dispose());

        const dlFileCache = await fileCacheAdapter.downloadUpdate({
            artifactUrl: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/YumeShelf-2.1.0.dmg',
            artifactFileName: 'YumeShelf-2.1.0.dmg',
            checksumSha512: SAMPLE_DMG_SHA512_BASE64
        });
        assert.equal(dlFileCache.ok, true);
        failMode = true;
        failBroadcasts.length = 0;

        const writeFailRes = await fileCacheAdapter.scheduleInstallOnNextLaunch({ version: '2.1.0' });
        assert.equal(writeFailRes.ok, false);
        assert.equal(writeFailRes.reason, 'write-failed');
        assert.equal(failBroadcasts.some((b) => b.phase === 'install-deferred'), false);
        assert.ok(failLogs.some((l) => l.includes('failed writing mac-staged-update.json')));
        if (/(?:[a-zA-Z]:\\Users\\|\/Users\/|\/home\/)/i.test(regularFileAsCacheDir)) {
            assert.ok(writeFailRes.error.includes('<USER_DIR>'));
        }
    }
});

test('appendUpdateLog redacts multiline Windows, macOS, and Linux error.stack user paths', async (t) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-log-redact-'));
    t.after(async () => fs.rm(tempDir, { recursive: true, force: true }));

    const updateLogFile = path.join(tempDir, 'portable-update.log');
    const multilineStack = [
        'Error: disk failure',
        '    at write (C:\\Users\\Alice\\AppData\\Roaming\\YumeShelf\\state.json:10:5)',
        '    at mac (/Users/alice/Library/Application Support/YumeShelf/cache:20:3)',
        '    at lin (/home/alice/.config/YumeShelf/state.json:30:1)'
    ].join('\n');

    await appendUpdateLog({ updateCacheDir: tempDir, updateLogFile }, multilineStack);
    const written = await fs.readFile(updateLogFile, 'utf8');
    assert.ok(written.includes('<USER_DIR>'));
    assert.equal(written.includes('Alice'), false);
    assert.equal(written.includes('alice'), false);
});

test('resolveRuntimeUpdateStrategy and checkForAppUpdate classify linux as manual-installer-required and darwin supportsInPlaceApply=false', async () => {
    const darwin = resolveRuntimeUpdateStrategy({ isPackaged: true }, () => false, 'darwin');
    assert.equal(darwin.channel, 'mac');
    assert.equal(darwin.supportsUpdater, true);
    assert.equal(darwin.supportsInPlaceApply, false);

    const linux = resolveRuntimeUpdateStrategy({ isPackaged: true }, () => false, 'linux');
    assert.deepEqual(linux, {
        artifactKind: 'linux-package',
        channel: 'manual',
        manualFallbackReason: 'manual-installer-required',
        supportsInPlaceApply: false,
        supportsUpdater: false
    });

    const res = await checkForAppUpdate({
        app: { isPackaged: true, getVersion: () => '2.0.5' },
        platform: 'linux',
        latestKnownUpdate: null,
        appendUpdateLog: async () => {},
        enrichUpdateInfo: async (u) => u,
        summarizeAppUpdate: (u) => formatDefaultAppUpdateSummary(u)
    });
    assert.equal(res.available, false);
    assert.equal(res.source, 'manual');
    assert.equal(res.fallbackReason, 'manual-installer-required');
});

test('FeedResolver & enrichUpdateInfo: resolvePackagedFeedOverride supports Darwin channel, forwards requireHttps, rejects adversarial tags, and logs non-verbose failures', async () => {
    {
        const logs = [];
        const capturedCalls = [];
        const resolver = setupFeedResolver({
            startupNetworkTimeoutMs: 2000,
            appendVerboseUpdateLog: async (m) => logs.push(m),
            downloadBufferImpl: async (url, opts) => {
                capturedCalls.push({ url, opts });
                return Buffer.from(JSON.stringify([
                    {
                        tag_name: 'v2.1.0',
                        name: 'YumeShelf 2.1.0',
                        body: 'Release notes',
                        prerelease: true,
                        draft: false,
                        html_url: 'https://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0',
                        published_at: '2026-09-02T12:00:00Z',
                        assets: [{ name: 'latest-mac.yml', browser_download_url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/latest-mac.yml' }]
                    }
                ]), 'utf8');
            }
        });

        const override = await resolver.resolvePackagedFeedOverride({
            currentVersion: '2.0.5-beta.1',
            runtime: { channel: 'mac' }
        });

        assert.equal(capturedCalls.length, 1);
        assert.equal(capturedCalls[0].opts.requireHttps, true);
        assert.ok(override);
        assert.equal(override.channel, 'prerelease-github-mac');
        assert.equal(override.provider, 'generic');
        assert.equal(override.url, 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0');
    }

    for (const badTag of ['v9.9.9/../../other-repo', 'v2.1.0?token=SECRET']) {
        const logs = [];
        const resolver = setupFeedResolver({
            startupNetworkTimeoutMs: 2000,
            appendVerboseUpdateLog: async (m) => logs.push(m),
            downloadBufferImpl: async () => Buffer.from(JSON.stringify([
                {
                    tag_name: badTag,
                    name: 'Adversarial',
                    prerelease: true,
                    draft: false,
                    published_at: '2026-09-02T12:00:00Z',
                    assets: [{ name: 'latest-mac.yml', browser_download_url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.1.0/latest-mac.yml' }]
                }
            ]), 'utf8')
        });

        const override = await resolver.resolvePackagedFeedOverride({
            currentVersion: '2.0.5-beta.1',
            runtime: { channel: 'mac' }
        });

        assert.equal(override, null, `expected null for adversarial tag ${badTag}`);
        assert.ok(logs.some((line) => line.includes('resolvePackagedFeedOverride skip-invalid-tag')));
        for (const line of logs) {
            assert.equal(line.includes('SECRET'), false);
        }
    }

    {
        const prevDebug = process.env.YUMESHELF_UPDATE_DEBUG;
        delete process.env.YUMESHELF_UPDATE_DEBUG;
        try {
            for (const mode of ['reject', 'malformed-json']) {
                const updateLogs = [];
                const verboseLogs = [];
                const resolver = setupFeedResolver({
                    startupNetworkTimeoutMs: 2000,
                    appendUpdateLog: async (m) => updateLogs.push(m),
                    appendVerboseUpdateLog: async (m) => verboseLogs.push(m),
                    downloadBufferImpl: async () => {
                        if (mode === 'reject') {
                            const err = new Error('network failed at C:\\Users\\Alice\\cache');
                            err.code = 'ECONNRESET';
                            throw err;
                        }
                        return Buffer.from('{not-json', 'utf8');
                    }
                });

                const releases = await resolver.resolveReleaseFeed({ includePrerelease: true });
                assert.deepEqual(releases, []);
                assert.equal(verboseLogs.length, 0);
                assert.equal(updateLogs.length, 1);
                assert.ok(updateLogs[0].includes('resolveReleaseFeed failed'));
                if (mode === 'reject') {
                    assert.ok(updateLogs[0].includes('code=ECONNRESET'));
                    assert.ok(updateLogs[0].includes('<USER_DIR>'));
                    assert.equal(updateLogs[0].includes('Alice'), false);
                }
            }
        } finally {
            if (prevDebug !== undefined) {
                process.env.YUMESHELF_UPDATE_DEBUG = prevDebug;
            }
        }
    }
});

test('enrichUpdateInfo: populates release notes and names for runtimeStrategy channel mac', async () => {
    const mockContext = {
        app: { getVersion: () => '2.0.5' },
        resolver: {
            resolveNewerReleases: async () => [
                {
                    tagName: 'v2.1.0',
                    name: 'YumeShelf 2.1.0 - MultiOS Support',
                    body: 'Added macOS strategy and libproc process supervision.',
                    htmlUrl: 'https://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0',
                    publishedAt: '2026-09-02T12:00:00Z',
                    version: '2.1.0'
                }
            ]
        },
        appendUpdateLog: async () => {}
    };

    const enriched = await enrichUpdateInfo(mockContext, {
        available: true,
        version: '2.1.0',
        releaseName: '',
        releaseNotes: ''
    }, { channel: 'mac' });
    assert.equal(enriched.available, true);
    assert.equal(enriched.releaseName, 'YumeShelf 2.1.0 - MultiOS Support');
    assert.ok(enriched.releaseNotes.includes('Added macOS strategy'));
    assert.equal(enriched.releaseUrl, 'https://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0');
});

test('compareAppReleaseVersions orders prerelease chain accurately', () => {
    const ordered = ['2.9.0', '3.0.0-beta.1', '3.0.0-beta.2', '3.0.0'];
    for (let i = 0; i < ordered.length; i += 1) {
        assert.equal(compareAppReleaseVersions(ordered[i], ordered[i]), 0);
        for (let j = i + 1; j < ordered.length; j += 1) {
            assert.ok(compareAppReleaseVersions(ordered[i], ordered[j]) < 0);
            assert.ok(compareAppReleaseVersions(ordered[j], ordered[i]) > 0);
        }
    }
    assert.ok(compareAppReleaseVersions('3.0.0-beta.1', '3.0.0.1') !== 0);
});

test('setupPostUpdateMarker consumes matching prerelease marker, handles legacy/future schemas, quarantines corrupt JSON, sanitizes URLs, and logs nested causes', async (t) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-post-update-'));
    t.after(async () => {
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    const markerFile = path.join(tempDir, 'post-update.json');
    const stubResolver = {
        resolveNewerReleases: async () => [],
        resolveLatestRelease: async () => null
    };

    // 1. Prerelease matching / mismatching
    const runCase = async (currentVersion, markerToVersion) => {
        const logs = [];
        await fs.writeFile(
            markerFile,
            JSON.stringify({
                fromVersion: '2.9.0',
                toVersion: markerToVersion,
                releaseName: `YumeShelf v${markerToVersion}`,
                releaseNotes: 'Prerelease notes'
            }),
            'utf8'
        );
        const service = setupPostUpdateMarker({
            app: { getVersion: () => currentVersion },
            postUpdateMarkerFile: markerFile,
            compareVersions: compareAppReleaseVersions,
            resolver: stubResolver,
            appendUpdateLog: async (msg) => logs.push(msg),
            appendVerboseUpdateLog: async () => {}
        });
        return { notice: await service.consumePostUpdateMarker(), logs };
    };

    const matching = await runCase('3.0.0-beta.1', '3.0.0-beta.1');
    assert.ok(matching.notice);
    assert.equal(matching.notice.version, '3.0.0-beta.1');
    assert.equal(matching.notice.installed, true);

    const stableMismatch = await runCase('3.0.0', '3.0.0-beta.1');
    assert.equal(stableMismatch.notice, null);
    assert.ok(stableMismatch.logs.some((line) => line.includes('version-mismatch')));

    const numericCollisionMismatch = await runCase('3.0.0.1', '3.0.0-beta.1');
    assert.equal(numericCollisionMismatch.notice, null);
    assert.ok(numericCollisionMismatch.logs.some((line) => line.includes('version-mismatch')));

    // 2. Legacy deferred marker discarded and unlinked
    {
        const logs = [];
        await fs.writeFile(markerFile, JSON.stringify({ deferredAt: '2026-12-23T00:00:00Z', version: '2.0.5', artifactPath: '/tmp/app.dmg' }), 'utf8');
        const service = setupPostUpdateMarker({
            app: { getVersion: () => '2.0.5' },
            postUpdateMarkerFile: markerFile,
            compareVersions: compareAppReleaseVersions,
            resolver: stubResolver,
            appendUpdateLog: async (m) => logs.push(m),
            appendVerboseUpdateLog: async () => {}
        });
        assert.equal(await service.consumePostUpdateMarker(), null);
        assert.ok(logs.some((l) => l.includes('consumePostUpdateMarker legacy-deferred-marker')));
        await assert.rejects(() => fs.access(markerFile), { code: 'ENOENT' });
    }

    // 3. Unsupported schemaVersion values (incl. future schema with deferredAt) preserve marker intact
    for (const badSchema of [2, 0, '1', null]) {
        const logs = [];
        const payload = badSchema === 2
            ? { schemaVersion: 2, deferredAt: '2026-12-23T00:00:00Z', targetVersion: '3.0.0' }
            : { schemaVersion: badSchema, fromVersion: '2.0.0', toVersion: '2.1.0' };
        await fs.writeFile(markerFile, JSON.stringify(payload), 'utf8');
        const service = setupPostUpdateMarker({
            app: { getVersion: () => '2.1.0' },
            postUpdateMarkerFile: markerFile,
            compareVersions: compareAppReleaseVersions,
            resolver: stubResolver,
            appendUpdateLog: async (m) => logs.push(m),
            appendVerboseUpdateLog: async () => {}
        });
        assert.equal(await service.consumePostUpdateMarker(), null);
        assert.ok(logs.some((l) => l.includes('consumePostUpdateMarker unsupported-schema-version')));
        assert.ok((await fs.stat(markerFile)).isFile());
    }

    // 4. Malformed JSON quarantined to .corrupt.* (both real fs and injected quarantineFile)
    {
        const qDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-post-update-corrupt-'));
        t.after(async () => fs.rm(qDir, { recursive: true, force: true }));
        const corruptFile = path.join(qDir, 'post-update.json');
        await fs.writeFile(corruptFile, '{not-json', 'utf8');

        const service = setupPostUpdateMarker({
            app: { getVersion: () => '2.1.0' },
            postUpdateMarkerFile: corruptFile,
            compareVersions: compareAppReleaseVersions,
            resolver: stubResolver,
            appendUpdateLog: async () => {},
            appendVerboseUpdateLog: async () => {}
        });
        assert.equal(await service.consumePostUpdateMarker(), null);
        const entries = await fs.readdir(qDir);
        assert.equal(entries.includes('post-update.json'), false);
        assert.ok(entries.some((e) => e.startsWith('post-update.json.corrupt.')));
    }

    {
        let quarantined = null;
        const service = setupPostUpdateMarker({
            app: { getVersion: () => '2.1.0' },
            postUpdateMarkerFile: '/virtual/post-update.json',
            compareVersions: compareAppReleaseVersions,
            resolver: stubResolver,
            appendUpdateLog: async () => {},
            appendVerboseUpdateLog: async () => {},
            fs: { readFile: async () => '{bad' },
            quarantineFile: async (p) => { quarantined = p; return `${p}.corrupt.1`; }
        });
        assert.equal(await service.consumePostUpdateMarker(), null);
        assert.equal(quarantined, '/virtual/post-update.json');
    }

    // 5. All three releaseUrl sanitization branches + positive normalization control
    for (const badUrl of ['file:///etc/passwd', 'https://user:pass@evil.example/']) {
        // Branch 1: marker.releaseUrl
        {
            const service = setupPostUpdateMarker({
                app: { getVersion: () => '2.1.0' },
                postUpdateMarkerFile: '/virtual/m.json',
                compareVersions: compareAppReleaseVersions,
                resolver: stubResolver,
                appendUpdateLog: async () => {},
                appendVerboseUpdateLog: async () => {},
                fs: {
                    readFile: async () => JSON.stringify({ fromVersion: '2.0.0', toVersion: '2.1.0', releaseUrl: badUrl }),
                    unlink: async () => {}
                }
            });
            const notice = await service.consumePostUpdateMarker();
            assert.equal(notice.releaseUrl, APP_UPDATE_RELEASE_PAGE_URL);
        }

        // Branch 2: newReleases[0].htmlUrl
        {
            const service = setupPostUpdateMarker({
                app: { getVersion: () => '2.1.0' },
                postUpdateMarkerFile: '/virtual/m.json',
                compareVersions: compareAppReleaseVersions,
                resolver: {
                    resolveNewerReleases: async () => [{ version: '2.1.0', name: 'v2.1.0', body: 'ok', htmlUrl: badUrl }],
                    resolveLatestRelease: async () => null
                },
                appendUpdateLog: async () => {},
                appendVerboseUpdateLog: async () => {},
                fs: {
                    readFile: async () => JSON.stringify({ fromVersion: '2.0.0', toVersion: '2.1.0' }),
                    unlink: async () => {}
                }
            });
            const notice = await service.consumePostUpdateMarker();
            assert.equal(notice.releaseUrl, APP_UPDATE_RELEASE_PAGE_URL);
        }

        // Branch 3: latestRelease.htmlUrl
        {
            const service = setupPostUpdateMarker({
                app: { getVersion: () => '2.1.0' },
                postUpdateMarkerFile: '/virtual/m.json',
                compareVersions: compareAppReleaseVersions,
                resolver: {
                    resolveNewerReleases: async () => [],
                    resolveLatestRelease: async () => ({ version: '2.1.0', name: 'v2.1.0', body: 'ok', htmlUrl: badUrl })
                },
                appendUpdateLog: async () => {},
                appendVerboseUpdateLog: async () => {},
                fs: {
                    readFile: async () => JSON.stringify({ fromVersion: '2.0.0', toVersion: '2.1.0' }),
                    unlink: async () => {}
                }
            });
            const notice = await service.consumePostUpdateMarker();
            assert.equal(notice.releaseUrl, APP_UPDATE_RELEASE_PAGE_URL);
        }
    }

    // Positive normalization controls across post-update, formatDefaultAppUpdateSummary, NsisUpdaterStrategyAdapter fallback, and nsis-updater
    {
        const paddedHttps = '  HTTPS://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0  ';
        const trimmedHttps = 'HTTPS://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0';

        const service = setupPostUpdateMarker({
            app: { getVersion: () => '2.1.0' },
            postUpdateMarkerFile: '/virtual/m.json',
            compareVersions: compareAppReleaseVersions,
            resolver: stubResolver,
            appendUpdateLog: async () => {},
            appendVerboseUpdateLog: async () => {},
            fs: {
                readFile: async () => JSON.stringify({ fromVersion: '2.0.0', toVersion: '2.1.0', releaseUrl: paddedHttps }),
                unlink: async () => {}
            }
        });
        assert.equal((await service.consumePostUpdateMarker()).releaseUrl, trimmedHttps);

        assert.equal(formatDefaultAppUpdateSummary({ releaseUrl: paddedHttps }).releaseUrl, trimmedHttps);
        assert.equal(formatDefaultAppUpdateSummary({ releaseUrl: 'https://user:pass@evil.example/' }, 'http://bad/').releaseUrl, APP_UPDATE_RELEASE_PAGE_URL);

        const nsisAdapterFallback = new NsisUpdaterStrategyAdapter();
        assert.equal(nsisAdapterFallback.summarizeUpdateState({ releaseUrl: 'file:///etc/passwd' }).releaseUrl, APP_UPDATE_RELEASE_PAGE_URL);

        const nsisService = createNsisUpdaterService({
            app: { getVersion: () => '2.0.5', getPath: () => tempDir, isPackaged: true },
            appendUpdateLog: () => {},
            broadcastStatus: () => {},
            compareVersions: compareAppReleaseVersions,
            ensureDir: async () => {},
            releasePageUrl: APP_UPDATE_RELEASE_PAGE_URL,
            updateCacheDir: tempDir,
            postUpdateMarkerFile: markerFile
        });
        assert.equal(nsisService.summarizeUpdateState({ releaseUrl: paddedHttps }).releaseUrl, trimmedHttps);
        assert.equal(nsisService.summarizeUpdateState({ releaseUrl: 'https://user:pass@evil.example/' }).releaseUrl, APP_UPDATE_RELEASE_PAGE_URL);
    }

    // 6. Transient read-error, failing unlink with nested cause, and resolver refresh-failed nested cause
    {
        const logs = [];
        const service = setupPostUpdateMarker({
            app: { getVersion: () => '2.1.0' },
            postUpdateMarkerFile: '/virtual/m.json',
            compareVersions: compareAppReleaseVersions,
            resolver: stubResolver,
            appendUpdateLog: async (m) => logs.push(m),
            appendVerboseUpdateLog: async () => {},
            fs: {
                readFile: async () => { throw Object.assign(new Error('permission denied /Users/alice/m.json'), { code: 'EACCES' }); },
                unlink: async () => { throw new Error('must not unlink on transient read error'); }
            }
        });
        assert.equal(await service.consumePostUpdateMarker(), null);
        assert.ok(logs.some((l) => l.includes('read-failed') && l.includes('code=EACCES') && l.includes('<USER_DIR>')));
        assert.equal(logs.some((l) => l.includes('alice')), false);
    }

    {
        const logs = [];
        const service = setupPostUpdateMarker({
            app: { getVersion: () => '2.1.0' },
            postUpdateMarkerFile: '/virtual/m.json',
            compareVersions: compareAppReleaseVersions,
            resolver: {
                resolveNewerReleases: async () => {
                    throw new Error('refresh outer', { cause: new Error('inner ECONNRESET /Users/alice/cache') });
                },
                resolveLatestRelease: async () => null
            },
            appendUpdateLog: async (m) => logs.push(m),
            appendVerboseUpdateLog: async () => {},
            fs: {
                readFile: async () => JSON.stringify({ fromVersion: '2.0.0', toVersion: '2.1.0' }),
                unlink: async () => {
                    throw Object.assign(
                        new Error('unlink outer /Users/alice/m.json', { cause: new Error('inner lock /Users/alice/lock') }),
                        { code: 'EACCES' }
                    );
                }
            }
        });
        await service.consumePostUpdateMarker();
        const delLog = logs.find((l) => l.includes('delete-failed'));
        assert.ok(delLog);
        assert.ok(delLog.includes('code=EACCES'));
        assert.ok(delLog.includes('causedBy[1]='));
        assert.ok(delLog.includes('<USER_DIR>'));
        assert.equal(delLog.includes('alice'), false);

        const refreshLog = logs.find((l) => l.includes('refresh-failed'));
        assert.ok(refreshLog);
        assert.ok(refreshLog.includes('causedBy[1]='));
        assert.ok(refreshLog.includes('<USER_DIR>'));
        assert.equal(refreshLog.includes('alice'), false);
    }
});
