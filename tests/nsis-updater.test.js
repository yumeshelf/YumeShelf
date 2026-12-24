const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const { downloadUpdate } = require('../dist/main/nsis-updater/download');

const FIXED_SAMPLE_INSTALLER = Buffer.from('MOCK_EXE_INSTALLER_CONTENT_FIXED_CI_FIXTURE_V230');
const MISMATCH_PAYLOAD = Buffer.from('DIFFERENT_PAYLOAD_FOR_VALID_FORMAT_SHA512_MISMATCH');

function createSampleInstallerBuffer() {
    return FIXED_SAMPLE_INSTALLER;
}

function computeSha512Base64(buffer) {
    return crypto.createHash('sha512').update(buffer).digest('base64');
}

function computeSha512Hex(buffer) {
    return crypto.createHash('sha512').update(buffer).digest('hex');
}

function createDeferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function createMockHttpsClient(handler) {
    return {
        get: (url, opts, cb) => {
            const req = new EventEmitter();
            req.destroyed = false;
            req.timeoutCallback = null;
            req.setTimeout = (ms, timeoutCb) => {
                if (ms > 0 && typeof timeoutCb === 'function') {
                    req.timeoutCallback = timeoutCb;
                } else if (ms === 0) {
                    req.timeoutCallback = null;
                }
                return req;
            };
            req.destroy = () => {
                req.destroyed = true;
                return req;
            };
            queueMicrotask(() => handler(url, opts, cb, req));
            return req;
        }
    };
}

function createMockResponse(statusCode, headers = {}) {
    const res = new PassThrough();
    res.statusCode = statusCode;
    res.headers = headers;
    res.complete = false;
    return res;
}

test('nsis-updater download: single stream download succeeds, verifies SHA-512, renames atomically, and writes state', async (t) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-nsis-test-'));
    t.after(async () => {
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    const sampleExe = createSampleInstallerBuffer();
    const sha512Base64 = computeSha512Base64(sampleExe);

    const emitted = [];
    let savedState = null;
    let capturedOpts = null;
    let downloadFileCalls = 0;

    const mockContext = {
        releasePageUrl: 'https://github.com/yumeshelf/YumeShelf/releases',
        updateCacheDir: tempDir,
        state: { activeDownloadPromise: null },
        stateFiles: {
            getValidatedDownloadedStateForVersion: async () => null,
            writeDownloadedState: async (state) => {
                savedState = state;
            }
        },
        emitStatus: (payload) => emitted.push(payload),
        summarizeUpdateState: (payload) => ({ ...payload, summarized: true }),
        ensureDir: async (dir) => {
            await fs.mkdir(dir, { recursive: true });
        },
        configureUpdaterFeed: async () => ({ updater: null, feedOverride: null }),
        resolveRuntime: () => ({ channel: 'nsis' }),
        appendUpdateLog: async () => {},
        downloadTimeoutMs: 12345,
        checkForUpdates: async () => ({
            available: true,
            updateInfo: {
                version: '2.3.0',
                files: [
                    {
                        url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.3.0/YumeShelf-Setup-2.3.0.exe',
                        sha512: sha512Base64
                    }
                ]
            }
        }),
        downloadFileImpl: async (_url, destPath, opts) => {
            downloadFileCalls += 1;
            capturedOpts = opts;
            await fs.mkdir(path.dirname(destPath), { recursive: true });
            await fs.writeFile(destPath, sampleExe);
        }
    };

    const res = await downloadUpdate(mockContext);
    assert.equal(res.ok, true);
    assert.equal(downloadFileCalls, 1);
    assert.equal(capturedOpts.requireHttps, true);
    assert.equal(capturedOpts.emitUnknownTotalProgress, true);
    assert.deepEqual(capturedOpts.verifyDigest, { algorithm: 'sha512', expected: sha512Base64 });
    assert.equal(capturedOpts.timeoutMs, 12345);
    assert.ok(capturedOpts.signal instanceof AbortSignal);
    assert.ok(res.installerPath.endsWith('YumeShelf-Setup-2.3.0.exe'));

    // Check file on disk
    const diskStat = await fs.stat(res.installerPath);
    assert.equal(diskStat.size, sampleExe.length);

    // Verify temp files are cleaned up and directory contains only target installer
    const dirEntries = await fs.readdir(tempDir);
    const tempDownloads = dirEntries.filter(f => f.includes('.tmp.') || f.includes('.download.'));
    assert.equal(tempDownloads.length, 0);
    assert.deepEqual(dirEntries, ['YumeShelf-Setup-2.3.0.exe']);

    // Verify state was saved
    assert.ok(savedState);
    assert.equal(savedState.version, '2.3.0');
    assert.equal(savedState.expectedSha512, sha512Base64);
    assert.equal(savedState.installerPath, res.installerPath);

    // Verify emitted progress events
    assert.ok(emitted.some(e => e.phase === 'download-started'));
    assert.ok(emitted.some(e => e.phase === 'download-ready'));
});

test('nsis-updater download: hex format SHA-512 is canonically normalized to Base64 in state for deferred install compatibility', async (t) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-nsis-hex-'));
    t.after(async () => {
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    const sampleExe = createSampleInstallerBuffer();
    const sha512Hex = computeSha512Hex(sampleExe);
    const sha512Base64 = computeSha512Base64(sampleExe);

    let savedState = null;

    const mockContext = {
        releasePageUrl: 'https://github.com/yumeshelf/YumeShelf/releases',
        updateCacheDir: tempDir,
        state: { activeDownloadPromise: null },
        stateFiles: {
            getValidatedDownloadedStateForVersion: async () => null,
            writeDownloadedState: async (state) => {
                savedState = state;
            }
        },
        emitStatus: () => {},
        summarizeUpdateState: (payload) => payload,
        ensureDir: async (dir) => {
            await fs.mkdir(dir, { recursive: true });
        },
        configureUpdaterFeed: async () => ({ updater: null, feedOverride: null }),
        resolveRuntime: () => ({ channel: 'nsis' }),
        appendUpdateLog: async () => {},
        checkForUpdates: async () => ({
            available: true,
            updateInfo: {
                version: '2.3.0',
                files: [
                    {
                        url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.3.0/YumeShelf-Setup-2.3.0.exe',
                        sha512: sha512Hex
                    }
                ]
            }
        }),
        httpsClient: createMockHttpsClient((_url, _opts, cb) => {
            const res = createMockResponse(200, { 'content-length': String(sampleExe.length) });
            cb(res);
            res.complete = true;
            res.end(sampleExe);
        })
    };

    const res = await downloadUpdate(mockContext);
    assert.equal(res.ok, true);
    assert.ok(savedState);
    assert.equal(savedState.expectedSha512, sha512Base64);
});

test('nsis-updater download: stall detection timeout aborts cleanly via real downloadFile and removes temp file', async (t) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-nsis-stall-'));
    t.after(async () => {
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    const sampleExe = createSampleInstallerBuffer();
    const sha512Base64 = computeSha512Base64(sampleExe);

    const emitted = [];
    const mockContext = {
        releasePageUrl: 'https://github.com/yumeshelf/YumeShelf/releases',
        updateCacheDir: tempDir,
        state: { activeDownloadPromise: null },
        stateFiles: {
            getValidatedDownloadedStateForVersion: async () => null,
            writeDownloadedState: async () => {}
        },
        emitStatus: (p) => emitted.push(p),
        summarizeUpdateState: (p) => p,
        ensureDir: async (dir) => { await fs.mkdir(dir, { recursive: true }); },
        configureUpdaterFeed: async () => ({ updater: null, feedOverride: null }),
        resolveRuntime: () => ({ channel: 'nsis' }),
        appendUpdateLog: async () => {},
        downloadTimeoutMs: 40,
        checkForUpdates: async () => ({
            available: true,
            updateInfo: {
                version: '2.3.0',
                files: [{ url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.3.0/YumeShelf-Setup-2.3.0.exe', sha512: sha512Base64 }]
            }
        }),
        httpsClient: createMockHttpsClient((_url, _opts, cb, req) => {
            const res = createMockResponse(200, { 'content-length': '1000' });
            cb(res);
            res.write(Buffer.from('chunk1'));
            queueMicrotask(() => req.timeoutCallback && req.timeoutCallback());
        })
    };

    const res = await downloadUpdate(mockContext);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'timeout');
    const failedEvent = emitted.find(e => e.phase === 'download-failed');
    assert.ok(failedEvent);
    assert.equal(failedEvent.reason, 'timeout');

    // Temp file should be destroyed
    const dirEntries = await fs.readdir(tempDir);
    const tempDownloads = dirEntries.filter(f => f.includes('.tmp.') || f.includes('.download.'));
    assert.equal(tempDownloads.length, 0);
    assert.deepEqual(dirEntries, []);
});

test('nsis-updater download: SEC-08 rejects byte mismatch, malformed hash, and missing hash via real downloadFile', async (t) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-nsis-sec-'));
    t.after(async () => {
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    const sampleExe = createSampleInstallerBuffer();
    const validFormatMismatchSha = computeSha512Base64(MISMATCH_PAYLOAD);

    let stateWritten = false;
    const emitted = [];
    const mockContext = {
        releasePageUrl: 'https://github.com/yumeshelf/YumeShelf/releases',
        updateCacheDir: tempDir,
        state: { activeDownloadPromise: null },
        stateFiles: {
            getValidatedDownloadedStateForVersion: async () => null,
            writeDownloadedState: async () => { stateWritten = true; }
        },
        emitStatus: (p) => emitted.push(p),
        summarizeUpdateState: (p) => p,
        ensureDir: async (dir) => { await fs.mkdir(dir, { recursive: true }); },
        configureUpdaterFeed: async () => ({ updater: null, feedOverride: null }),
        resolveRuntime: () => ({ channel: 'nsis' }),
        appendUpdateLog: async () => {},
        checkForUpdates: async () => ({
            available: true,
            updateInfo: {
                version: '2.3.0',
                files: [{ url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.3.0/YumeShelf-Setup-2.3.0.exe', sha512: validFormatMismatchSha }]
            }
        }),
        httpsClient: createMockHttpsClient((_url, _opts, cb) => {
            const res = createMockResponse(200, { 'content-length': String(sampleExe.length) });
            cb(res);
            res.complete = true;
            res.end(sampleExe);
        })
    };

    // 1. Valid-format SHA-512 byte mismatch
    const res = await downloadUpdate(mockContext);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'checksum');
    assert.equal(stateWritten, false);
    assert.equal(emitted.at(-1).phase, 'download-failed');
    assert.equal(emitted.at(-1).reason, 'checksum');
    assert.deepEqual(await fs.readdir(tempDir), []);

    // 2. Malformed SHA-512 format rejected pre-network
    let networkCalled = false;
    const malformedContext = {
        ...mockContext,
        checkForUpdates: async () => ({
            available: true,
            updateInfo: {
                version: '2.3.0',
                files: [{ url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.3.0/YumeShelf-Setup-2.3.0.exe', sha512: 'CORRUPT_SHA512_BASE64_HASH_VAL==' }]
            }
        }),
        downloadFileImpl: async () => { networkCalled = true; }
    };
    const resMalformed = await downloadUpdate(malformedContext);
    assert.equal(resMalformed.ok, false);
    assert.equal(resMalformed.reason, 'checksum');
    assert.equal(emitted.at(-1).reason, 'checksum');
    assert.equal(networkCalled, false);

    // 3. Missing SHA-512 metadata rejected pre-network
    const missingHashContext = {
        ...mockContext,
        checkForUpdates: async () => ({
            available: true,
            updateInfo: {
                version: '2.3.0',
                files: [{ url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.3.0/YumeShelf-Setup-2.3.0.exe' }]
            }
        }),
        downloadFileImpl: async () => { networkCalled = true; }
    };
    const resMissing = await downloadUpdate(missingHashContext);
    assert.equal(resMissing.ok, false);
    assert.equal(resMissing.reason, 'checksum');
    assert.equal(emitted.at(-1).reason, 'checksum');
    assert.equal(networkCalled, false);
});

test('nsis-updater download: rejects non-HTTPS URLs and redirect downgrades with insecure-transport and redacts logs', async (t) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-nsis-insecure-'));
    t.after(async () => {
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    const validSha = computeSha512Base64(createSampleInstallerBuffer());
    const logs = [];
    const emitted = [];
    let downloadCalled = false;

    const mockContext = {
        releasePageUrl: 'https://github.com/yumeshelf/YumeShelf/releases',
        updateCacheDir: tempDir,
        state: { activeDownloadPromise: null },
        stateFiles: {
            getValidatedDownloadedStateForVersion: async () => null,
            writeDownloadedState: async () => {}
        },
        emitStatus: (p) => emitted.push(p),
        summarizeUpdateState: (p) => p,
        ensureDir: async (dir) => { await fs.mkdir(dir, { recursive: true }); },
        configureUpdaterFeed: async () => ({ updater: null, feedOverride: null }),
        resolveRuntime: () => ({ channel: 'nsis' }),
        appendUpdateLog: async (msg) => { logs.push(msg); },
        VERBOSE_UPDATE_LOG: true,
        checkForUpdates: async () => ({
            available: true,
            updateInfo: {
                version: '2.3.0',
                files: [{ url: 'http://user:pass@insecure.example.com/YumeShelf-Setup-2.3.0.exe?token=SECRET', sha512: validSha }]
            }
        }),
        downloadFileImpl: async () => { downloadCalled = true; }
    };

    const res = await downloadUpdate(mockContext);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'insecure-transport');
    assert.equal(emitted.at(-1).reason, 'insecure-transport');
    assert.equal(downloadCalled, false);

    // Assert non-https log line redacts credentials and query tokens
    const nonHttpsLog = logs.find(line => line.includes('rejected non-https url='));
    assert.ok(nonHttpsLog);
    assert.ok(nonHttpsLog.includes('url=http://insecure.example.com/YumeShelf-Setup-2.3.0.exe'));
    assert.ok(!nonHttpsLog.includes('user:pass@'));
    assert.ok(!nonHttpsLog.includes('?token=SECRET'));

    // Test embedded credentials redaction in verbose started log and rejection via real downloadFile
    const credLogs = [];
    const credEmitted = [];
    let credHttpsCalls = 0;
    const credContext = {
        ...mockContext,
        appendUpdateLog: async (msg) => { credLogs.push(msg); },
        emitStatus: (p) => credEmitted.push(p),
        downloadFileImpl: undefined,
        checkForUpdates: async () => ({
            available: true,
            updateInfo: {
                version: '2.3.0',
                files: [{ url: 'https://user:pass@host/releases?token=SECRET', sha512: validSha }]
            }
        }),
        httpsClient: createMockHttpsClient((_url, _opts, cb) => {
            credHttpsCalls += 1;
            cb(createMockResponse(200));
        })
    };

    const resCred = await downloadUpdate(credContext);
    assert.equal(resCred.ok, false);
    assert.equal(resCred.reason, 'insecure-transport');
    assert.equal(credEmitted.at(-1).reason, 'insecure-transport');
    assert.equal(credHttpsCalls, 0);

    const startedLog = credLogs.find(line => line.includes('single-stream started url='));
    assert.ok(startedLog);
    assert.ok(startedLog.includes('url=https://host/releases'));
    assert.ok(!startedLog.includes('user:pass@'));
    assert.ok(!startedLog.includes('?token=SECRET'));

    // Test real 302 https:// -> http:// redirect downgrade via real downloadFile + httpsClient
    const redirectEmitted = [];
    let redirectHttpsCalls = 0;
    const redirectContext = {
        ...mockContext,
        appendUpdateLog: async () => {},
        emitStatus: (p) => redirectEmitted.push(p),
        downloadFileImpl: undefined,
        checkForUpdates: async () => ({
            available: true,
            updateInfo: {
                version: '2.3.0',
                files: [{ url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.3.0/YumeShelf-Setup-2.3.0.exe', sha512: validSha }]
            }
        }),
        httpsClient: createMockHttpsClient((_url, _opts, cb) => {
            redirectHttpsCalls += 1;
            const res302 = createMockResponse(302, { location: 'http://cdn.example.com/YumeShelf-Setup-2.3.0.exe?token=SECRET' });
            cb(res302);
        })
    };

    const resRedirect = await downloadUpdate(redirectContext);
    assert.equal(resRedirect.ok, false);
    assert.equal(resRedirect.reason, 'insecure-transport');
    assert.equal(redirectEmitted.at(-1).reason, 'insecure-transport');
    assert.equal(redirectHttpsCalls, 1);
});

test('nsis-updater download: deduplicates concurrent calls during pending checkForUpdates and post-completion interleaving', async (t) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-nsis-conc-'));
    t.after(async () => {
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    const sampleExe = createSampleInstallerBuffer();
    const sha512Base64 = computeSha512Base64(sampleExe);

    // (a) Both callers invoked while checkForUpdates() is pending
    {
        const checkGate = createDeferred();
        let downloadFileCalls = 0;
        const state = { activeDownloadPromise: null };
        const updatePayload = {
            available: true,
            updateInfo: {
                version: '2.3.0',
                files: [{
                    url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.3.0/YumeShelf-Setup-2.3.0.exe',
                    sha512: sha512Base64
                }]
            }
        };

        const ctx = {
            releasePageUrl: 'https://github.com/yumeshelf/YumeShelf/releases',
            updateCacheDir: tempDir,
            state,
            stateFiles: {
                getValidatedDownloadedStateForVersion: async () => null,
                writeDownloadedState: async () => {}
            },
            emitStatus: () => {},
            summarizeUpdateState: (p) => p,
            ensureDir: async (dir) => { await fs.mkdir(dir, { recursive: true }); },
            configureUpdaterFeed: async () => ({ updater: null, feedOverride: null }),
            resolveRuntime: () => ({ channel: 'nsis' }),
            appendUpdateLog: async () => {},
            checkForUpdates: async () => checkGate.promise,
            downloadFileImpl: async (_url, destPath) => {
                downloadFileCalls += 1;
                await fs.writeFile(destPath, sampleExe);
            }
        };

        const p1 = downloadUpdate(ctx);
        const p2 = downloadUpdate(ctx);
        checkGate.resolve(updatePayload);

        const [r1, r2] = await Promise.all([p1, p2]);
        assert.equal(downloadFileCalls, 1);
        assert.equal(r1.ok, true);
        assert.equal(r2.ok, true);
        assert.equal(r1.installerPath, r2.installerPath);
    }

    // (b) Deterministic post-completion interleaving: Call A finishes and clears activeDownloadPromise
    // before Call B's checkForUpdates() resolves with stale downloadReady: false.
    {
        const checkGateA = createDeferred();
        const checkGateB = createDeferred();
        let checkCount = 0;
        let downloadFileCalls = 0;
        let persistedState = null;
        const emitted = [];
        const state = { activeDownloadPromise: null };
        const staleUpdatePayload = {
            available: true,
            downloadReady: false,
            updateInfo: {
                version: '2.3.0',
                files: [{
                    url: 'https://github.com/yumeshelf/YumeShelf/releases/download/v2.3.0/YumeShelf-Setup-2.3.0.exe',
                    sha512: sha512Base64
                }]
            }
        };

        const ctx = {
            releasePageUrl: 'https://github.com/yumeshelf/YumeShelf/releases',
            updateCacheDir: tempDir,
            state,
            stateFiles: {
                getValidatedDownloadedStateForVersion: async (version) => (
                    persistedState && persistedState.version === version ? persistedState : null
                ),
                writeDownloadedState: async (saved) => {
                    persistedState = saved;
                }
            },
            emitStatus: (p) => emitted.push(p),
            summarizeUpdateState: (p) => p,
            ensureDir: async (dir) => { await fs.mkdir(dir, { recursive: true }); },
            configureUpdaterFeed: async () => ({ updater: null, feedOverride: null }),
            resolveRuntime: () => ({ channel: 'nsis' }),
            appendUpdateLog: async () => {},
            checkForUpdates: async () => {
                checkCount += 1;
                return checkCount === 1 ? checkGateA.promise : checkGateB.promise;
            },
            downloadFileImpl: async (_url, destPath) => {
                downloadFileCalls += 1;
                await fs.writeFile(destPath, sampleExe);
            }
        };

        const callA = downloadUpdate(ctx);
        const callB = downloadUpdate(ctx);

        checkGateA.resolve(staleUpdatePayload);
        const resA = await callA;
        assert.equal(resA.ok, true);
        assert.equal(state.activeDownloadPromise, null);
        assert.ok(persistedState);

        checkGateB.resolve(staleUpdatePayload);
        const resB = await callB;
        assert.equal(downloadFileCalls, 1);
        assert.equal(resB.ok, true);
        assert.equal(resB.alreadyReady, true);
        assert.equal(resB.installerPath, persistedState.installerPath);
        assert.equal(emitted.filter(e => e.phase === 'download-started').length, 1);
        assert.ok(emitted.some(e => e.phase === 'download-ready'));
    }
});
