const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const { downloadUpdate } = require('../dist/main/nsis-updater/download');
const { createStateFiles } = require('../dist/main/nsis-updater/state-files');
const { buildDownloadedState, normalizeDownloadedState, sha512FileBase64 } = require('../dist/main/nsis-updater/update-info');
const { createInstallerHandoff } = require('../dist/main/nsis-updater/installer-handoff');
const {
    createUpdaterLogger,
    formatFeedConfigLog,
    formatInstallerLaunchLog
} = require('../dist/main/nsis-updater/runtime');
const { checkForUpdates } = require('../dist/main/nsis-updater/check');
const {
    installDownloadedUpdateNow,
    scheduleInstallOnNextLaunch,
    beginDeferredInstallOnLaunch
} = require('../dist/main/nsis-updater/install');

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

test('nsis-updater state-files: schemaVersion 1 persisted and normalizeDownloadedState handles legacy and invalid versions', async (t) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-state-schema-'));
    t.after(async () => {
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    const installerPath = path.join(tempDir, 'YumeShelf-Setup-2.4.0.exe');
    const sampleExe = createSampleInstallerBuffer();
    const expectedSha512 = computeSha512Base64(sampleExe);

    const built = buildDownloadedState(
        {
            version: '2.4.0',
            releaseName: 'v2.4.0',
            releaseNotes: 'notes',
            files: [{ url: 'https://example.com/YumeShelf-Setup-2.4.0.exe', sha512: expectedSha512 }]
        },
        installerPath,
        'https://github.com/yumeshelf/YumeShelf/releases/tag/v2.4.0'
    );
    assert.equal(built.schemaVersion, 1);

    // Legacy undefined coerces to 1 and keeps missing expectedSha512 as null
    const legacy = normalizeDownloadedState({
        version: '2.4.0',
        installerPath
    });
    assert.ok(legacy);
    assert.equal(legacy.schemaVersion, 1);
    assert.equal(legacy.expectedSha512, null);

    // Unsupported schemaVersion values rejected
    for (const badVersion of [2, 0, '1', null]) {
        assert.equal(
            normalizeDownloadedState({
                schemaVersion: badVersion,
                version: '2.4.0',
                installerPath
            }),
            null
        );
    }

    const stateFiles = createStateFiles({
        appendUpdateLog: async () => {},
        normalizeDownloadedState,
        updateCacheDir: tempDir,
        verifyInstallerHash: sha512FileBase64
    });

    await stateFiles.writeDownloadedState(built);
    await stateFiles.writeDeferredInstallState(built);

    const rawDownloaded = JSON.parse(await fs.readFile(path.join(tempDir, 'nsis-downloaded-state.json'), 'utf8'));
    const rawDeferred = JSON.parse(await fs.readFile(path.join(tempDir, 'nsis-deferred-install.json'), 'utf8'));
    assert.equal(rawDownloaded.schemaVersion, 1);
    assert.equal(rawDeferred.schemaVersion, 1);
});

test('nsis-updater state-files: readStateJson handles ENOENT, SyntaxError quarantine, IO error non-quarantine, invalid-root, BOM, and future schemaVersion 2', async (t) => {
    const fileCases = [
        { fileName: 'nsis-downloaded-state.json', readKey: 'readDownloadedState' },
        { fileName: 'nsis-deferred-install.json', readKey: 'readDeferredInstallState' }
    ];

    for (const { fileName, readKey } of fileCases) {
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-state-read-'));
        t.after(async () => {
            await fs.rm(tempDir, { recursive: true, force: true });
        });
        const targetFile = path.join(tempDir, fileName);
        const installerPath = path.join(tempDir, 'YumeShelf-Setup-2.4.0.exe');

        // (1) ENOENT returns null silently with no logs and no .corrupt.* files
        {
            const logs = [];
            const stateFiles = createStateFiles({
                appendUpdateLog: async (msg) => { logs.push(msg); },
                normalizeDownloadedState,
                updateCacheDir: tempDir,
                verifyInstallerHash: sha512FileBase64
            });
            assert.equal(await stateFiles[readKey](), null);
            assert.equal(logs.length, 0);
            assert.equal((await fs.readdir(tempDir)).filter(f => f.includes('.corrupt.')).length, 0);
        }

        // (2) SyntaxError quarantines corrupt file and logs sanitized warning
        {
            await fs.writeFile(targetFile, '{ bad json', 'utf8');
            const logs = [];
            const stateFiles = createStateFiles({
                appendUpdateLog: async (msg) => { logs.push(msg); },
                normalizeDownloadedState,
                updateCacheDir: tempDir,
                verifyInstallerHash: sha512FileBase64
            });
            assert.equal(await stateFiles[readKey](), null);
            const entries = await fs.readdir(tempDir);
            const corruptEntries = entries.filter(f => f.includes('.corrupt.'));
            assert.equal(corruptEntries.length, 1);
            assert.ok(logs.length >= 1);
            assert.ok(logs.some(line => line.includes('corrupt-json')));
            await fs.rm(path.join(tempDir, corruptEntries[0]), { force: true });
        }

        // (3) Non-ENOENT / non-SyntaxError IO error (EACCES and EBUSY) does NOT quarantine and logs sanitized warning
        for (const errCode of ['EACCES', 'EBUSY']) {
            await fs.writeFile(targetFile, JSON.stringify({ schemaVersion: 1, version: '2.4.0', installerPath }), 'utf8');
            const logs = [];
            const stateFiles = createStateFiles({
                appendUpdateLog: async (msg) => { logs.push(msg); },
                normalizeDownloadedState,
                readFile: async () => {
                    throw Object.assign(new Error(`${errCode}: permission denied`), { code: errCode });
                },
                updateCacheDir: tempDir,
                verifyInstallerHash: sha512FileBase64
            });
            assert.equal(await stateFiles[readKey](), null);
            const entries = await fs.readdir(tempDir);
            assert.equal(entries.filter(f => f.includes('.corrupt.')).length, 0);
            assert.ok(entries.includes(fileName));
            assert.ok(logs.some(line => line.includes(`code=${errCode}`)));
        }

        // (4) Valid non-object JSON roots ('[]' and '"corrupt"') quarantine and log state-file invalid-root
        for (const invalidPayload of ['[]', '"corrupt"', '123', 'null']) {
            await fs.writeFile(targetFile, invalidPayload, 'utf8');
            const logs = [];
            const stateFiles = createStateFiles({
                appendUpdateLog: async (msg) => { logs.push(msg); },
                normalizeDownloadedState,
                updateCacheDir: tempDir,
                verifyInstallerHash: sha512FileBase64
            });
            assert.equal(await stateFiles[readKey](), null);
            const entries = await fs.readdir(tempDir);
            const corruptEntries = entries.filter(f => f.includes('.corrupt.'));
            assert.equal(corruptEntries.length, 1);
            assert.ok(logs.some(line => line.includes('state-file invalid-root')));
            await fs.rm(path.join(tempDir, corruptEntries[0]), { force: true });
        }

        // (5) Unsupported future { schemaVersion: 2, ... } preserves file intact without quarantine
        {
            const futurePayload = JSON.stringify({ schemaVersion: 2, version: '9.9.9', installerPath });
            await fs.writeFile(targetFile, futurePayload, 'utf8');
            const logs = [];
            const stateFiles = createStateFiles({
                appendUpdateLog: async (msg) => { logs.push(msg); },
                normalizeDownloadedState,
                updateCacheDir: tempDir,
                verifyInstallerHash: sha512FileBase64
            });
            assert.equal(await stateFiles[readKey](), null);
            const entries = await fs.readdir(tempDir);
            assert.equal(entries.filter(f => f.includes('.corrupt.')).length, 0);
            assert.equal(await fs.readFile(targetFile, 'utf8'), futurePayload);
            assert.ok(logs.some(line => line.includes('unsupported-schema-version') && line.includes('version=2')));
        }

        // Leading UTF-8 BOM stripped cleanly on valid state JSON
        {
            const validPayload = JSON.stringify({
                schemaVersion: 1,
                version: '2.4.0',
                installerPath,
                expectedSha512: computeSha512Base64(createSampleInstallerBuffer())
            });
            await fs.writeFile(targetFile, `\uFEFF${validPayload}`, 'utf8');
            const stateFiles = createStateFiles({
                appendUpdateLog: async () => {},
                normalizeDownloadedState,
                updateCacheDir: tempDir,
                verifyInstallerHash: sha512FileBase64
            });
            const parsed = await stateFiles[readKey]();
            assert.ok(parsed);
            assert.equal(parsed.schemaVersion, 1);
            assert.equal(parsed.version, '2.4.0');
        }
    }
});

test('nsis-updater state-files: cross-platform <USER_DIR> redaction for invalid-root and unsupported-schema-version', async (t) => {
    const syntheticCacheDir = 'C:\\Users\\Alice\\AppData\\Local\\Temp\\yumeshelf-cache';

    for (const readKey of ['readDownloadedState', 'readDeferredInstallState']) {
        // Case (4) invalid-root redaction
        {
            const renameMock = t.mock.method(fs, 'rename', async () => {});
            const logs = [];
            const stateFiles = createStateFiles({
                appendUpdateLog: async (msg) => { logs.push(msg); },
                normalizeDownloadedState,
                readFile: async () => '[]',
                updateCacheDir: syntheticCacheDir,
                verifyInstallerHash: sha512FileBase64
            });
            assert.equal(await stateFiles[readKey](), null);
            const logText = logs.join('\n');
            assert.ok(logText.includes('state-file invalid-root'));
            assert.ok(logText.includes('<USER_DIR>'));
            assert.ok(!logText.includes('Alice'));
            assert.equal(renameMock.mock.callCount(), 1);
            renameMock.mock.restore();
        }

        // Case (5) unsupported-schema-version redaction with zero fs.rename calls
        {
            const renameMock = t.mock.method(fs, 'rename', async () => {});
            const logs = [];
            const stateFiles = createStateFiles({
                appendUpdateLog: async (msg) => { logs.push(msg); },
                normalizeDownloadedState,
                readFile: async () => JSON.stringify({
                    schemaVersion: 2,
                    version: '9.9.9',
                    installerPath: `${syntheticCacheDir}\\setup.exe`
                }),
                updateCacheDir: syntheticCacheDir,
                verifyInstallerHash: sha512FileBase64
            });
            assert.equal(await stateFiles[readKey](), null);
            const logText = logs.join('\n');
            assert.ok(logText.includes('unsupported-schema-version'));
            assert.ok(logText.includes('version=2'));
            assert.ok(logText.includes('<USER_DIR>'));
            assert.ok(!logText.includes('Alice'));
            assert.equal(renameMock.mock.callCount(), 0);
            renameMock.mock.restore();
        }
    }
});

test('nsis-updater installer-handoff: writePostUpdateMarker writes schemaVersion 1 atomically and rolls back temp file on rename failure', async (t) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-marker-'));
    t.after(async () => {
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    const markerFile = path.join(tempDir, 'post-update.json');
    const priorContent = JSON.stringify({ schemaVersion: 1, fromVersion: '1.0.0', toVersion: '1.1.0' }, null, 2);
    await fs.writeFile(markerFile, priorContent, 'utf8');

    const ops = [];
    const openedTmpPaths = [];
    let shouldFailRename = false;

    const fakeFs = {
        mkdir: async (dirPath, opts) => {
            await fs.mkdir(dirPath, opts);
        },
        open: async (filePath, flags) => {
            ops.push({ op: 'open', filePath });
            openedTmpPaths.push(filePath);
            const handle = await fs.open(filePath, flags);
            return {
                writeFile: async (data, enc) => {
                    ops.push({ op: 'writeFile', filePath });
                    await handle.writeFile(data, enc);
                },
                sync: async () => {
                    ops.push({ op: 'sync', filePath });
                    await handle.sync();
                },
                close: async () => {
                    ops.push({ op: 'close', filePath });
                    await handle.close();
                }
            };
        },
        rename: async (oldPath, newPath) => {
            ops.push({ op: 'rename', oldPath, newPath });
            if (shouldFailRename) {
                throw Object.assign(new Error('rename failed'), { code: 'EIO' });
            }
            await fs.rename(oldPath, newPath);
        },
        unlink: async (filePath) => {
            ops.push({ op: 'unlink', filePath });
            await fs.unlink(filePath);
        },
        writeFile: async () => {
            throw new Error('non-atomic writeFile should not be called');
        }
    };

    const handoff = createInstallerHandoff({
        app: { getVersion: () => '2.0.0', quit: () => {} },
        appendUpdateLog: async () => {},
        atomicWriteOptions: { fs: fakeFs, retryCount: 0, retryDelayMs: 0 },
        delay: async () => {},
        emitStatus: () => {},
        getAllWindows: () => [],
        postUpdateMarkerFile: markerFile,
        releasePageUrl: 'https://github.com/yumeshelf/YumeShelf/releases'
    });

    const metadata = handoff.buildReleaseMetadata({
        version: '2.4.0',
        releaseName: 'v2.4.0',
        releaseNotes: 'notes'
    });
    assert.equal(metadata.schemaVersion, 1);

    // Atomic success writes .tmp sibling before renaming
    await handoff.writePostUpdateMarker(metadata);
    assert.ok(openedTmpPaths[0].includes('.tmp.'));
    assert.equal(ops.findIndex(o => o.op === 'rename') > ops.findIndex(o => o.op === 'open'), true);
    const saved = JSON.parse(await fs.readFile(markerFile, 'utf8'));
    assert.equal(saved.schemaVersion, 1);
    assert.equal(saved.toVersion, '2.4.0');
    assert.equal(saved.fromVersion, '2.0.0');

    // Rename failure unlinks .tmp sibling and leaves prior post-update.json intact
    const snapshot = await fs.readFile(markerFile, 'utf8');
    ops.length = 0;
    shouldFailRename = true;
    await assert.rejects(
        handoff.writePostUpdateMarker({
            ...metadata,
            toVersion: '2.5.0'
        }),
        /rename failed/
    );
    const failedTmpPath = ops.find(o => o.op === 'open')?.filePath;
    assert.ok(failedTmpPath && failedTmpPath.includes('.tmp.'));
    assert.ok(ops.some(o => o.op === 'unlink' && o.filePath === failedTmpPath));
    assert.equal(await fs.readFile(markerFile, 'utf8'), snapshot);
    assert.equal((await fs.readdir(tempDir)).filter(f => f.includes('.tmp.')).length, 0);
});

test('nsis-updater state-files: adversarial and positive validation for downloaded and deferred state', async (t) => {
    const validators = [
        {
            name: 'downloaded-state',
            stateFileName: 'nsis-downloaded-state.json',
            writeKey: 'writeDownloadedState',
            validate: (sf) => sf.getValidatedDownloadedStateForVersion('2.4.0')
        },
        {
            name: 'deferred-install',
            stateFileName: 'nsis-deferred-install.json',
            writeKey: 'writeDeferredInstallState',
            validate: (sf) => sf.getValidatedDeferredInstallState()
        }
    ];

    const sampleExe = createSampleInstallerBuffer();
    const validSha = computeSha512Base64(sampleExe);
    const mismatchSha = computeSha512Base64(MISMATCH_PAYLOAD);

    for (const v of validators) {
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), `yumeshelf-val-${v.name}-`));
        t.after(async () => {
            await fs.rm(tempDir, { recursive: true, force: true });
        });
        const stateFilePath = path.join(tempDir, v.stateFileName);
        const insideInstaller = path.join(tempDir, 'YumeShelf-Setup-2.4.0.exe');
        await fs.writeFile(insideInstaller, sampleExe);

        const baseState = {
            schemaVersion: 1,
            downloadedAt: '2026-12-24T00:00:00.000Z',
            expectedSha512: validSha,
            installerPath: insideInstaller,
            releaseName: 'v2.4.0',
            releaseNotes: '',
            releaseUrl: 'https://github.com/yumeshelf/YumeShelf/releases/tag/v2.4.0',
            version: '2.4.0'
        };

        const assertStateDeleted = async () => {
            await assert.rejects(fs.access(stateFilePath), { code: 'ENOENT' });
        };

        // expectedSha512: null -> stale-missing-checksum, deleted, 0 hash calls
        {
            const logs = [];
            let hashCalls = 0;
            const sf = createStateFiles({
                appendUpdateLog: async (msg) => { logs.push(msg); },
                normalizeDownloadedState,
                updateCacheDir: tempDir,
                verifyInstallerHash: async () => { hashCalls += 1; return validSha; }
            });
            await sf[v.writeKey]({ ...baseState, expectedSha512: null });
            assert.equal(await v.validate(sf), null);
            assert.equal(hashCalls, 0);
            await assertStateDeleted();
            assert.ok(logs.some(line => line.includes(`${v.name} stale-missing-checksum`)));
        }

        // installerPath outside updateCacheDir variants -> stale-path-outside-cache, deleted, 0 hash calls
        const outsidePaths = [
            { label: 'parent-traversal', installerPath: path.join(tempDir, '..', 'evil.exe') },
            { label: 'win32-other-dir', installerPath: 'C:\\Temp\\evil.exe', targetPlatform: 'win32' },
            { label: 'equal-to-cache-dir', installerPath: tempDir },
            { label: 'sibling-prefix', installerPath: `${tempDir}-evil/setup.exe` }
        ];
        for (const outside of outsidePaths) {
            const logs = [];
            let hashCalls = 0;
            const sf = createStateFiles({
                appendUpdateLog: async (msg) => { logs.push(msg); },
                normalizeDownloadedState,
                targetPlatform: outside.targetPlatform,
                updateCacheDir: tempDir,
                verifyInstallerHash: async () => { hashCalls += 1; return validSha; }
            });
            await sf[v.writeKey]({ ...baseState, installerPath: outside.installerPath });
            assert.equal(await v.validate(sf), null, `${v.name} ${outside.label}`);
            assert.equal(hashCalls, 0, `${v.name} ${outside.label}`);
            await assertStateDeleted();
            assert.ok(logs.some(line => line.includes(`${v.name} stale-path-outside-cache`)), `${v.name} ${outside.label}`);
        }

        // Missing installer file (ENOENT on fs.access) -> stale-missing-installer
        {
            const logs = [];
            let hashCalls = 0;
            const sf = createStateFiles({
                appendUpdateLog: async (msg) => { logs.push(msg); },
                normalizeDownloadedState,
                updateCacheDir: tempDir,
                verifyInstallerHash: async () => { hashCalls += 1; return validSha; }
            });
            await sf[v.writeKey]({ ...baseState, installerPath: path.join(tempDir, 'missing.exe') });
            assert.equal(await v.validate(sf), null);
            assert.equal(hashCalls, 0);
            await assertStateDeleted();
            assert.ok(logs.some(line => line.includes(`${v.name} stale-missing-installer`)));
        }

        // Non-ENOENT fs.access error (EACCES) -> stale-access-error with code=EACCES and <USER_DIR>
        {
            const logs = [];
            let hashCalls = 0;
            const sf = createStateFiles({
                appendUpdateLog: async (msg) => { logs.push(msg); },
                normalizeDownloadedState,
                updateCacheDir: tempDir,
                verifyInstallerHash: async () => { hashCalls += 1; return validSha; }
            });
            await sf[v.writeKey](baseState);
            const accessMock = t.mock.method(fs, 'access', async (targetPath) => {
                if (targetPath === insideInstaller) {
                    throw Object.assign(new Error('EACCES: C:\\Users\\Alice\\AppData\\Local\\Temp\\setup.exe'), { code: 'EACCES' });
                }
                throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
            });
            try {
                assert.equal(await v.validate(sf), null);
            } finally {
                accessMock.mock.restore();
            }
            assert.equal(hashCalls, 0);
            await assertStateDeleted();
            const logText = logs.join('\n');
            assert.ok(logText.includes(`${v.name} stale-access-error`));
            assert.ok(logText.includes('code=EACCES'));
            assert.ok(logText.includes('<USER_DIR>'));
            assert.ok(!logText.includes('Alice'));
            assert.ok(!logText.includes('stale-missing-installer'));
        }

        // stale-signature-mismatch
        {
            const logs = [];
            const sf = createStateFiles({
                appendUpdateLog: async (msg) => { logs.push(msg); },
                normalizeDownloadedState,
                updateCacheDir: tempDir,
                verifyInstallerHash: sha512FileBase64
            });
            await sf[v.writeKey]({ ...baseState, expectedSha512: mismatchSha });
            assert.equal(await v.validate(sf), null);
            await assertStateDeleted();
            assert.ok(logs.some(line => line.includes(`${v.name} stale-signature-mismatch`)));
        }

        // Non-ENOENT verifyInstallerHash throw -> stale-hash-error with code=EACCES and <USER_DIR>
        {
            const logs = [];
            const sf = createStateFiles({
                appendUpdateLog: async (msg) => { logs.push(msg); },
                normalizeDownloadedState,
                updateCacheDir: tempDir,
                verifyInstallerHash: async () => {
                    throw Object.assign(new Error('EACCES: C:\\Users\\Alice\\AppData\\Local\\Temp\\setup.exe'), { code: 'EACCES' });
                }
            });
            await sf[v.writeKey](baseState);
            assert.equal(await v.validate(sf), null);
            await assertStateDeleted();
            const logText = logs.join('\n');
            assert.ok(logText.includes(`${v.name} stale-hash-error`));
            assert.ok(logText.includes('code=EACCES'));
            assert.ok(logText.includes('<USER_DIR>'));
            assert.ok(!logText.includes('Alice'));
        }

        // TOCTOU ENOENT verifyInstallerHash throw -> stale-missing-installer
        {
            const logs = [];
            const sf = createStateFiles({
                appendUpdateLog: async (msg) => { logs.push(msg); },
                normalizeDownloadedState,
                updateCacheDir: tempDir,
                verifyInstallerHash: async () => {
                    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
                }
            });
            await sf[v.writeKey](baseState);
            assert.equal(await v.validate(sf), null);
            await assertStateDeleted();
            assert.ok(logs.some(line => line.includes(`${v.name} stale-missing-installer`)));
        }

        // Valid-hash positive control
        {
            const logs = [];
            let hashCalls = 0;
            const sf = createStateFiles({
                appendUpdateLog: async (msg) => { logs.push(msg); },
                normalizeDownloadedState,
                updateCacheDir: tempDir,
                verifyInstallerHash: async (p) => {
                    hashCalls += 1;
                    return sha512FileBase64(p);
                }
            });
            await sf[v.writeKey](baseState);
            const validated = await v.validate(sf);
            assert.ok(validated);
            assert.equal(validated.schemaVersion, 1);
            assert.equal(validated.version, '2.4.0');
            assert.equal(hashCalls, 1);
            assert.equal(logs.length, 0);
        }
    }
});

test('nsis-updater state-files: clearDownloadedState and clearDeferredInstallState handle ENOENT, EACCES, and code-less errors', async (t) => {
    const cacheDir = 'C:\\Users\\Alice\\AppData\\Local\\Temp\\yumeshelf-cache';
    const clearCases = [
        { clearKey: 'clearDownloadedState', prefix: 'downloaded-state', fileName: 'nsis-downloaded-state.json' },
        { clearKey: 'clearDeferredInstallState', prefix: 'deferred-install', fileName: 'nsis-deferred-install.json' }
    ];

    for (const c of clearCases) {
        // (a) ENOENT silent
        {
            const logs = [];
            const unlinkMock = t.mock.method(fs, 'unlink', async () => {
                throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
            });
            const sf = createStateFiles({
                appendUpdateLog: async (msg) => { logs.push(msg); },
                normalizeDownloadedState,
                updateCacheDir: cacheDir,
                verifyInstallerHash: sha512FileBase64
            });
            await sf[c.clearKey]();
            unlinkMock.mock.restore();
            assert.equal(logs.length, 0);
        }

        // (b) EACCES logged with code=EACCES and <USER_DIR>
        {
            const logs = [];
            const unlinkMock = t.mock.method(fs, 'unlink', async () => {
                throw Object.assign(new Error(`EACCES: ${cacheDir}\\${c.fileName}`), { code: 'EACCES' });
            });
            const sf = createStateFiles({
                appendUpdateLog: async (msg) => { logs.push(msg); },
                normalizeDownloadedState,
                updateCacheDir: cacheDir,
                verifyInstallerHash: sha512FileBase64
            });
            await sf[c.clearKey]();
            unlinkMock.mock.restore();
            const logText = logs.join('\n');
            assert.ok(logText.includes(`${c.prefix} clear-failed`));
            assert.ok(logText.includes('code=EACCES'));
            assert.ok(logText.includes('<USER_DIR>'));
            assert.ok(!logText.includes('Alice'));
        }

        // (c) code-less error logged with code=unknown and <USER_DIR>
        {
            const logs = [];
            const unlinkMock = t.mock.method(fs, 'unlink', async () => {
                throw new Error(`disk failure at ${cacheDir}\\${c.fileName}`);
            });
            const sf = createStateFiles({
                appendUpdateLog: async (msg) => { logs.push(msg); },
                normalizeDownloadedState,
                updateCacheDir: cacheDir,
                verifyInstallerHash: sha512FileBase64
            });
            await sf[c.clearKey]();
            unlinkMock.mock.restore();
            const logText = logs.join('\n');
            assert.ok(logText.includes(`${c.prefix} clear-failed`));
            assert.ok(logText.includes('code=unknown'));
            assert.ok(logText.includes('<USER_DIR>'));
            assert.ok(!logText.includes('Alice'));
        }
    }
});

test('nsis-updater install: single-hash verification across installDownloadedUpdateNow, scheduleInstallOnNextLaunch, and beginDeferredInstallOnLaunch', async (t) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-single-hash-'));
    t.after(async () => {
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    const sampleExe = createSampleInstallerBuffer();
    const validSha = computeSha512Base64(sampleExe);
    const installerPath = path.join(tempDir, 'YumeShelf-Setup-2.4.0.exe');
    const markerFile = path.join(tempDir, 'post-update.json');
    await fs.writeFile(installerPath, sampleExe);

    const updateInfo = {
        version: '2.4.0',
        releaseName: 'v2.4.0',
        releaseNotes: 'notes',
        files: [{ url: 'https://example.com/YumeShelf-Setup-2.4.0.exe', sha512: validSha }]
    };

    const persistedState = buildDownloadedState(
        updateInfo,
        installerPath,
        'https://github.com/yumeshelf/YumeShelf/releases/tag/v2.4.0'
    );

    const compareVersions = (a, b) => a.localeCompare(b, undefined, { numeric: true });
    const app = { getVersion: () => '2.3.0', quit: () => {} };
    const releasePageUrl = 'https://github.com/yumeshelf/YumeShelf/releases';
    const summarizeUpdateState = (p) => ({ ...p });
    const summarizeReadyUpdateFromState = (s, patch = {}) => ({ ...s, ...patch, downloadReady: true });

    const makeHarness = (verifySpy) => {
        const stateFiles = createStateFiles({
            appendUpdateLog: async () => {},
            normalizeDownloadedState,
            updateCacheDir: tempDir,
            verifyInstallerHash: verifySpy
        });
        const launchedPaths = [];
        const installerHandoff = {
            ...createInstallerHandoff({
                app,
                appendUpdateLog: async () => {},
                delay: async () => {},
                emitStatus: () => {},
                getAllWindows: () => [],
                postUpdateMarkerFile: markerFile,
                releasePageUrl
            }),
            launchInstallerAndQuit: async (opts) => {
                launchedPaths.push(opts.installerPath);
                if (typeof opts.onAfterLaunch === 'function') {
                    await opts.onAfterLaunch();
                }
                return { launched: true, pid: 4242 };
            }
        };
        const state = {
            updater: null,
            latestUpdateInfo: null,
            latestDownloadedEvent: null,
            activeDownloadPromise: null,
            updaterFeedKey: null
        };
        const realCheck = () => checkForUpdates({
            app,
            compareVersions,
            releasePageUrl,
            state,
            stateFiles,
            resolveRuntime: () => ({ supported: true, channel: 'nsis', provider: 'github' }),
            configureUpdaterFeed: async () => ({
                feedOverride: null,
                updater: {
                    checkForUpdates: async () => ({ updateInfo })
                }
            }),
            appendUpdateLog: async () => {}
        });
        const context = {
            postUpdateMarkerFile: markerFile,
            releasePageUrl,
            stateFiles,
            installerHandoff,
            summarizeReadyUpdateFromState,
            checkForUpdates: realCheck,
            emitStatus: () => {},
            summarizeUpdateState,
            appendUpdateLog: async () => {},
            app,
            compareVersions,
            resolveRuntime: () => ({ supported: true, channel: 'nsis', provider: 'github' }),
            prepareDeferredInstallOnLaunch: async () => ({ pending: false })
        };
        return { stateFiles, launchedPaths, context };
    };

    // (1) installDownloadedUpdateNow hashes exactly once
    {
        let verifyHashCalls = 0;
        const { stateFiles, launchedPaths, context } = makeHarness(async (p) => {
            verifyHashCalls += 1;
            return sha512FileBase64(p);
        });
        await stateFiles.writeDownloadedState(persistedState);
        const res = await installDownloadedUpdateNow(context);
        assert.equal(res.ok, true);
        assert.equal(verifyHashCalls, 1);
        assert.deepEqual(launchedPaths, [installerPath]);
        const marker = JSON.parse(await fs.readFile(markerFile, 'utf8'));
        assert.equal(marker.schemaVersion, 1);
    }

    // (2) scheduleInstallOnNextLaunch hashes exactly once
    {
        let verifyHashCalls = 0;
        const { stateFiles, context } = makeHarness(async (p) => {
            verifyHashCalls += 1;
            return sha512FileBase64(p);
        });
        await stateFiles.writeDownloadedState(persistedState);
        const res = await scheduleInstallOnNextLaunch(context);
        assert.equal(res.ok, true);
        assert.equal(verifyHashCalls, 1);
        const deferredRaw = JSON.parse(await fs.readFile(path.join(tempDir, 'nsis-deferred-install.json'), 'utf8'));
        assert.equal(deferredRaw.schemaVersion, 1);
    }

    // (3) beginDeferredInstallOnLaunch hashes exactly once and writes post-update.json schemaVersion: 1
    {
        let verifyHashCalls = 0;
        const { stateFiles, launchedPaths, context } = makeHarness(async (p) => {
            verifyHashCalls += 1;
            return sha512FileBase64(p);
        });
        await stateFiles.writeDeferredInstallState(persistedState);
        const res = await beginDeferredInstallOnLaunch(context);
        assert.equal(res.launched, true);
        assert.equal(res.pending, false);
        assert.equal(verifyHashCalls, 1);
        assert.deepEqual(launchedPaths, [installerPath]);
        const marker = JSON.parse(await fs.readFile(markerFile, 'utf8'));
        assert.equal(marker.schemaVersion, 1);
    }

    // (4) Negative guard: updateState.downloadedState === null skips second read/hash
    {
        let verifyHashCalls = 0;
        const { context } = makeHarness(async (p) => {
            verifyHashCalls += 1;
            return sha512FileBase64(p);
        });
        context.checkForUpdates = async () => ({
            available: true,
            updateInfo,
            downloadedState: null
        });
        const resNow = await installDownloadedUpdateNow(context);
        const resSched = await scheduleInstallOnNextLaunch(context);
        assert.deepEqual(resNow, { ok: false, reason: 'no-downloaded-update' });
        assert.deepEqual(resSched, { ok: false, reason: 'no-downloaded-update' });
        assert.equal(verifyHashCalls, 0);
    }
});

test('nsis-updater runtime: formatFeedConfigLog and checkForUpdates redact URL credentials and queries', async () => {
    const rawUrl = 'https://user:pass@host/releases?token=SECRET';

    const feedLine = formatFeedConfigLog('2.0.5', 'nsis', rawUrl, '2.1.0', 'v2.1.0');
    assert.ok(feedLine.includes('url=https://host/releases'));
    assert.equal(feedLine.includes('user:pass@'), false);
    assert.equal(feedLine.includes('?token=SECRET'), false);

    const logs = [];
    await checkForUpdates({
        app: { isPackaged: true, getVersion: () => '2.0.5' },
        compareVersions: () => -1,
        releasePageUrl: 'https://github.com/yumeshelf/YumeShelf/releases/latest',
        state: {
            updater: null,
            latestUpdateInfo: null,
            latestDownloadedEvent: null,
            activeDownloadPromise: null,
            updaterFeedKey: null
        },
        stateFiles: {
            clearDeferredInstallState: async () => {},
            clearDownloadedState: async () => {},
            getValidatedDeferredInstallState: async () => null,
            getValidatedDownloadedStateForVersion: async () => null,
            readDeferredInstallState: async () => null,
            readDownloadedState: async () => null,
            writeDeferredInstallState: async () => {},
            writeDownloadedState: async () => {}
        },
        resolveRuntime: () => ({ channel: 'nsis', provider: 'github', supported: true, usesDevConfig: false }),
        configureUpdaterFeed: async () => ({
            feedOverride: { channel: 'prerelease-github-generic', provider: 'generic', url: rawUrl },
            updater: {
                checkForUpdates: async () => ({
                    updateInfo: { version: '2.0.4', releaseName: 'v2.0.4' }
                })
            }
        }),
        appendUpdateLog: async (msg) => logs.push(msg),
        VERBOSE_UPDATE_LOG: true
    });

    const checkLine = logs.find((line) => line.includes('nsis-updater check-result'));
    assert.ok(checkLine);
    assert.ok(checkLine.includes('feed=https://host/releases'));
    assert.equal(checkLine.includes('user:pass@'), false);
    assert.equal(checkLine.includes('?token=SECRET'), false);
});

test('nsis-updater runtime: createUpdaterLogger gates debug on verboseUpdateLog and keeps info enabled', () => {
    const prevDebug = process.env.YUMESHELF_UPDATE_DEBUG;
    delete process.env.YUMESHELF_UPDATE_DEBUG;
    try {
        const verboseLogs = [];
        createUpdaterLogger((msg) => verboseLogs.push(msg), true).debug('hello');
        assert.deepEqual(verboseLogs, ['nsis-updater:debug hello']);

        const quietLogs = [];
        const quietLogger = createUpdaterLogger((msg) => quietLogs.push(msg), false);
        quietLogger.debug('hello');
        assert.equal(quietLogs.length, 0);
        quietLogger.info('hello');
        assert.deepEqual(quietLogs, ['nsis-updater:info hello']);
    } finally {
        if (prevDebug !== undefined) {
            process.env.YUMESHELF_UPDATE_DEBUG = prevDebug;
        }
    }
});

test('nsis-updater runtime: formatInstallerLaunchLog redacts user paths and handles missing pid', () => {
    const winLine = formatInstallerLaunchLog('handoff', 4242, 'C:\\Users\\Alice\\AppData\\Local\\Temp\\setup.exe');
    assert.ok(winLine.includes('pid=4242'));
    assert.ok(winLine.includes('<USER_DIR>'));
    assert.equal(winLine.includes('Alice'), false);

    const linuxLine = formatInstallerLaunchLog('handoff', 100, '/home/alice/.cache/setup.exe');
    assert.ok(linuxLine.includes('<USER_DIR>'));
    assert.equal(linuxLine.includes('alice'), false);

    const macLine = formatInstallerLaunchLog('handoff', undefined, '/Users/alice/Library/Caches/setup.exe');
    assert.ok(macLine.includes('pid=unknown'));
    assert.ok(macLine.includes('<USER_DIR>'));
    assert.equal(macLine.includes('alice'), false);
});

test('nsis-updater installer-handoff: registers error listener before unref and sanitizes spawn-error without crashing', async () => {
    const events = [];
    const logs = [];
    let spawnedChild = null;

    const handoff = createInstallerHandoff({
        app: { getVersion: () => '2.0.5', quit: () => {} },
        appendUpdateLog: async (msg) => logs.push(msg),
        delay: async () => {},
        emitStatus: () => {},
        getAllWindows: () => [],
        postUpdateMarkerFile: path.join(os.tmpdir(), 'unused-marker.json'),
        releasePageUrl: 'https://github.com/yumeshelf/YumeShelf/releases/latest',
        quitDelayMs: 0,
        spawnFn: () => {
            const child = new EventEmitter();
            child.pid = 777;
            const origOn = child.on.bind(child);
            child.on = (eventName, listener) => {
                events.push(`on:${eventName}`);
                return origOn(eventName, listener);
            };
            child.unref = () => {
                events.push('unref');
            };
            spawnedChild = child;
            return child;
        }
    });

    const result = await handoff.launchInstallerAndQuit({
        installerPath: 'C:\\Users\\Alice\\AppData\\Local\\Temp\\setup.exe',
        logPrefix: 'nsis-updater immediate-install',
        readyUpdate: { version: '2.1.0' }
    });

    assert.deepEqual(result, { launched: true, pid: 777 });
    assert.deepEqual(events, ['on:error', 'unref']);

    spawnedChild.emit('error', new Error('EACCES: C:\\Users\\Alice\\AppData\\Local\\Temp\\setup.exe'));
    const spawnErrLog = logs.find((line) => line.includes('spawn-error'));
    assert.ok(spawnErrLog);
    assert.ok(spawnErrLog.includes('<USER_DIR>'));
    assert.equal(spawnErrLog.includes('Alice'), false);
});

test('nsis-updater install: redacts raw user paths in returned .error on launch-failed', async (t) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-install-redact-'));
    t.after(async () => {
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    const markerFile = path.join(tempDir, 'post-update.json');
    const rawPath = 'C:\\Users\\Alice\\AppData\\Local\\Temp\\YumeShelf-Setup-2.1.0.exe';
    const downloadedState = {
        schemaVersion: 1,
        version: '2.1.0',
        installerPath: rawPath,
        releaseName: 'v2.1.0',
        releaseNotes: 'notes',
        releaseUrl: 'https://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0',
        expectedSha512: 'hash',
        downloadedAt: new Date().toISOString()
    };

    const baseContext = {
        app: { getVersion: () => '2.0.5' },
        compareVersions: () => -1,
        resolveRuntime: () => ({ supported: true, channel: 'nsis', provider: 'github', usesDevConfig: false }),
        postUpdateMarkerFile: markerFile,
        releasePageUrl: 'https://github.com/yumeshelf/YumeShelf/releases/latest',
        appendUpdateLog: async () => {},
        emitStatus: () => {},
        summarizeUpdateState: (u) => u,
        summarizeReadyUpdateFromState: (s) => ({ version: s.version }),
        checkForUpdates: async () => ({
            available: true,
            updateInfo: { version: '2.1.0' },
            downloadedState
        }),
        stateFiles: {
            getValidatedDownloadedStateForVersion: async () => downloadedState,
            clearDeferredInstallState: async () => {},
            clearDownloadedState: async () => {},
            getValidatedDeferredInstallState: async () => downloadedState,
            writeDeferredInstallState: async () => {}
        },
        installerHandoff: {
            buildReleaseMetadata: () => ({
                schemaVersion: 1,
                fromVersion: '2.0.5',
                toVersion: '2.1.0',
                installedAt: new Date().toISOString(),
                releaseName: 'v2.1.0',
                releaseNotes: 'notes',
                releaseUrl: 'https://github.com/yumeshelf/YumeShelf/releases/tag/v2.1.0'
            }),
            writePostUpdateMarker: async () => {},
            prepareInstallPhase: async () => {},
            launchInstallerAndQuit: async () => {
                throw new Error(`spawn EACCES ${rawPath}`);
            }
        }
    };

    const immediate = await installDownloadedUpdateNow(baseContext);
    assert.equal(immediate.ok, false);
    assert.equal(immediate.reason, 'launch-failed');
    assert.ok(immediate.error.includes('<USER_DIR>'));
    assert.equal(immediate.error.includes('Alice'), false);

    const deferred = await beginDeferredInstallOnLaunch(baseContext);
    assert.equal(deferred.launched, false);
    assert.equal(deferred.reason, 'launch-failed');
    assert.ok(deferred.error.includes('<USER_DIR>'));
    assert.equal(deferred.error.includes('Alice'), false);
});

test('nsis-updater installer-handoff: writes install-handoff.ini with deleteSetupFile=true before spawn and does not block launch on failure', async (t) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-handoff-ini-'));
    t.after(async () => {
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    const events = [];
    const logs = [];
    const installerPath = path.join(tempDir, 'YumeShelf-Setup-3.5.2.exe');
    const handoffMarkerFile = path.join(tempDir, 'install-handoff.ini');

    const handoff = createInstallerHandoff({
        app: { getVersion: () => '3.5.1', quit: () => {} },
        appendUpdateLog: async (msg) => { logs.push(msg); },
        delay: async () => {},
        emitStatus: () => {},
        getAllWindows: () => [],
        postUpdateMarkerFile: path.join(tempDir, 'post-update.json'),
        installHandoffMarkerFile: handoffMarkerFile,
        writeInstallerContractFn: async (target, payload) => {
            events.push({ step: 'write-marker', target, payload });
        },
        releasePageUrl: 'https://github.com/yumeshelf/YumeShelf/releases/latest',
        quitDelayMs: 10,
        spawnFn: () => {
            events.push({ step: 'spawn' });
            return { pid: 1234, on: () => {}, unref: () => {} };
        }
    });

    const res = await handoff.launchInstallerAndQuit({
        installerPath,
        logPrefix: 'test-handoff',
        readyUpdate: { version: '3.5.2' }
    });
    assert.equal(res.launched, true);
    assert.equal(events[0].step, 'write-marker');
    assert.equal(events[0].target, handoffMarkerFile);
    assert.deepEqual(events[0].payload, {
        install: { source: installerPath, deleteSetupFile: true }
    });
    assert.equal(events[1].step, 'spawn');

    const failingHandoff = createInstallerHandoff({
        app: { getVersion: () => '3.5.1', quit: () => {} },
        appendUpdateLog: async (msg) => { logs.push(msg); },
        delay: async () => {},
        emitStatus: () => {},
        getAllWindows: () => [],
        postUpdateMarkerFile: path.join(tempDir, 'post-update.json'),
        installHandoffMarkerFile: handoffMarkerFile,
        writeInstallerContractFn: async () => {
            throw new Error('disk full');
        },
        releasePageUrl: 'https://github.com/yumeshelf/YumeShelf/releases/latest',
        quitDelayMs: 10,
        spawnFn: () => ({ pid: 5678, on: () => {}, unref: () => {} })
    });

    const res2 = await failingHandoff.launchInstallerAndQuit({
        installerPath,
        logPrefix: 'test-handoff-fail',
        readyUpdate: { version: '3.5.2' }
    });
    assert.equal(res2.launched, true);
    assert.ok(logs.some((m) => m.includes('handoff-marker-write-failed')));
});
