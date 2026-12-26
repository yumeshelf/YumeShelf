const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

const DEFAULT_FAKE_VERSION = '3.6.3';
const DEFAULT_VITE_PORT = Number(process.env.YUMESHELF_DEV_VITE_PORT || 5173);
const VITE_READY_TIMEOUT_MS = 20000;
const VITE_POLL_INTERVAL_MS = 250;
const SEMVER_WITH_PRERELEASE_REGEX = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function parseFakeVersion(argv) {
    const raw = String(argv[0] || DEFAULT_FAKE_VERSION).trim().replace(/^-+/, '');
    if (!SEMVER_WITH_PRERELEASE_REGEX.test(raw)) {
        throw new Error(`Invalid fake version "${argv[0]}". Usage: npm run dev:updater-test -- [x.y.z]`);
    }
    return raw;
}

function isServerReady(url) {
    return new Promise((resolve) => {
        const req = http.get(url, (res) => {
            res.resume();
            resolve(res.statusCode !== undefined && res.statusCode >= 200 && res.statusCode < 500);
        });
        req.on('error', () => resolve(false));
        req.setTimeout(1000, () => {
            req.destroy();
            resolve(false);
        });
    });
}

function isAnyServerReady(urls) {
    return Promise.all(urls.map(isServerReady)).then((results) => results.some(Boolean));
}

async function waitForVite(urls, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (await isAnyServerReady(urls)) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, VITE_POLL_INTERVAL_MS));
    }
    throw new Error(`Timed out waiting for Vite dev server at ${urls.join(', ')}`);
}

function stopChild(child) {
    if (!child || child.killed || child.exitCode !== null) return;
    try {
        child.kill('SIGTERM');
    } catch {
        // Best-effort cleanup
    }
}

async function main() {
    const fakeVersion = parseFakeVersion(process.argv.slice(2));
    const repoRoot = path.resolve(__dirname, '..');
    const viteEntry = path.join(repoRoot, 'node_modules', 'vite', 'bin', 'vite.js');
    if (!require('node:fs').existsSync(viteEntry)) {
        throw new Error(`Vite CLI entry not found at ${viteEntry}`);
    }
    const electronBinary = require('electron');
    const viteUrl = `http://localhost:${DEFAULT_VITE_PORT}`;
    const viteProbeUrls = [
        viteUrl,
        `http://127.0.0.1:${DEFAULT_VITE_PORT}`,
        `http://[::1]:${DEFAULT_VITE_PORT}`
    ];

    const alreadyRunning = await isAnyServerReady(viteProbeUrls);
    let viteChild = null;
    if (alreadyRunning) {
        console.log(`[dev:updater-test] reusing running Vite server at ${viteUrl}`);
    } else {
        console.log(`[dev:updater-test] starting Vite server at ${viteUrl}`);
        viteChild = spawn(process.execPath, [viteEntry, '--port', String(DEFAULT_VITE_PORT), '--strictPort'], {
            cwd: repoRoot,
            stdio: 'inherit'
        });
        viteChild.on('exit', (code) => {
            if (code !== null && code !== 0) {
                console.error(`[dev:updater-test] Vite exited with code ${code}`);
            }
        });
        await waitForVite(viteProbeUrls, VITE_READY_TIMEOUT_MS);
    }

    console.log(`[dev:updater-test] launching Electron (fake version arg: -${fakeVersion})`);
    const electronChild = spawn(
        electronBinary,
        [path.join(repoRoot, 'dist', 'main.js'), `-${fakeVersion}`],
        {
            cwd: repoRoot,
            stdio: 'inherit',
            env: {
                ...process.env,
                VITE_DEV_SERVER_URL: viteUrl
            }
        }
    );

    const cleanup = () => {
        stopChild(electronChild);
        stopChild(viteChild);
    };
    process.on('SIGINT', cleanup);
    process.on('SIGTERM', cleanup);

    electronChild.on('exit', (code) => {
        stopChild(viteChild);
        process.exit(code ?? 0);
    });
    electronChild.on('error', (error) => {
        console.error('[dev:updater-test] failed to launch Electron:', error);
        stopChild(viteChild);
        process.exit(1);
    });
}

main().catch((error) => {
    console.error(`[dev:updater-test] ${error.message}`);
    process.exit(1);
});
