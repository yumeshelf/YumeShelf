const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('node:url');

const { readInitialStartupConfig } = require('../dist/main/core/startup-config');
const { registerMainIpc } = require('../dist/main/ipc/register');

async function makeTempDir(t) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yumeshelf-settings-test-'));
    t.after(async () => {
        await fs.rm(dir, { recursive: true, force: true });
    });
    return dir;
}

test('registerMainIpc syncs autoLaunch from readInitialStartupConfig on startup (dev mode) without mutating disk or skipping --welcome', async (t) => {
    const tempDir = await makeTempDir(t);
    const dbFile = path.join(tempDir, 'library_db.json');

    const dbContent = JSON.stringify({
        config: {
            autoLaunch: 'minimized',
            minimizeToTray: true
        }
    }, null, 2);
    await fs.writeFile(dbFile, dbContent);
    const beforeStat = await fs.stat(dbFile);

    const prevArgv = process.argv;
    let initialStartupConfig;
    try {
        process.argv = [...prevArgv, '--welcome'];
        initialStartupConfig = await readInitialStartupConfig(dbFile);
    } finally {
        process.argv = prevArgv;
    }

    assert.deepEqual(initialStartupConfig, { minimizeToTray: true, autoLaunch: 'minimized' });
    const afterContent = await fs.readFile(dbFile, 'utf8');
    const afterStat = await fs.stat(dbFile);
    assert.equal(afterContent, dbContent, 'readInitialStartupConfig must not mutate DB content');
    assert.equal(afterStat.mtimeMs, beforeStat.mtimeMs, 'readInitialStartupConfig must not touch DB mtime');

    let loginSettingsApplied = null;
    const appMock = {
        isPackaged: false,
        getPath(name) {
            return path.join(tempDir, name);
        },
        setLoginItemSettings(settings) {
            loginSettingsApplied = settings;
        }
    };

    const ipcHandlers = {};
    const ipcListeners = {};
    const ipcMainMock = {
        handle(channel, handler) {
            ipcHandlers[channel] = handler;
        },
        on(channel, listener) {
            ipcListeners[channel] = listener;
        }
    };

    const indexHtmlPath = path.join(tempDir, 'index.html');
    const saveEditorHtmlPath = path.join(tempDir, 'save-editor.html');

    registerMainIpc({
        app: appMock,
        ipcMain: ipcMainMock,
        paths: { dbFile, indexHtmlPath, saveEditorHtmlPath },
        initialAutoLaunch: initialStartupConfig.autoLaunch
    });

    assert.equal(loginSettingsApplied, null, 'setLoginItemSettings should not be called in dev mode');

    assert.ok(ipcHandlers['get-auto-launch']);
    const autoLaunchValue = await ipcHandlers['get-auto-launch']({
        senderFrame: { url: pathToFileURL(indexHtmlPath).href }
    });
    assert.deepEqual(autoLaunchValue, { __yumeshelfIpc: 'ok', data: 'minimized' }, 'devAutoLaunchState should have been initialized to minimized from initialAutoLaunch');
});

test('registerMainIpc syncs autoLaunch from readInitialStartupConfig on startup (packaged mode)', async (t) => {
    const tempDir = await makeTempDir(t);
    const dbFile = path.join(tempDir, 'library_db.json');

    const dbContent = {
        config: {
            autoLaunch: true,
            minimizeToTray: true
        }
    };
    await fs.writeFile(dbFile, JSON.stringify(dbContent, null, 2));

    const initialStartupConfig = await readInitialStartupConfig(dbFile);
    assert.deepEqual(initialStartupConfig, { minimizeToTray: true, autoLaunch: 'on' });

    let loginSettingsApplied = null;
    const appMock = {
        isPackaged: true,
        getPath(name) {
            return path.join(tempDir, name);
        },
        setLoginItemSettings(settings) {
            loginSettingsApplied = settings;
        },
        getLoginItemSettings() {
            return {
                openAtLogin: loginSettingsApplied ? loginSettingsApplied.openAtLogin : false,
                args: loginSettingsApplied ? loginSettingsApplied.args : []
            };
        }
    };

    const ipcHandlers = {};
    const ipcMainMock = {
        handle(channel, handler) {
            ipcHandlers[channel] = handler;
        },
        on() {}
    };

    const indexHtmlPath = path.join(tempDir, 'index.html');
    const saveEditorHtmlPath = path.join(tempDir, 'save-editor.html');

    registerMainIpc({
        app: appMock,
        ipcMain: ipcMainMock,
        paths: { dbFile, indexHtmlPath, saveEditorHtmlPath },
        initialAutoLaunch: initialStartupConfig.autoLaunch
    });

    assert.ok(loginSettingsApplied, 'setLoginItemSettings should be called in packaged mode');
    assert.equal(loginSettingsApplied.openAtLogin, true);
    assert.deepEqual(loginSettingsApplied.args, []);

    assert.ok(ipcHandlers['get-auto-launch']);
    const autoLaunchValue = await ipcHandlers['get-auto-launch']({
        senderFrame: { url: pathToFileURL(indexHtmlPath).href }
    });
    assert.deepEqual(autoLaunchValue, { __yumeshelfIpc: 'ok', data: 'on' }, 'get-auto-launch should return correct value from OS settings');
});
