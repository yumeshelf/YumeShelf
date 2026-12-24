const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const {
    resolveGameSaveFolder,
    StandardEnvironmentPaths,
    NodeFileSystemProvider,
} = require('@yumeshelf/engine');

class InMemoryFileSystemProvider {
    constructor(initialEnv = {}, platform = 'linux') {
        this.files = new Map();
        this.directories = new Set();
        this.env = { ...initialEnv };
        this.platform = platform;
        this.envPaths = new StandardEnvironmentPaths({
            platform,
            env: this.env,
            homeDir: this.env.HOME,
            fileSystem: this,
        });
    }

    normalize(p) {
        let norm = String(p).replace(/\\/g, '/').replace(/\/+/g, '/');
        while (norm.length > 1 && norm.endsWith('/')) {
            norm = norm.slice(0, -1);
        }
        return norm;
    }

    ensureParentDirs(filePath) {
        let current = path.posix.dirname(filePath);
        while (current && current !== '.' && current !== '/') {
            this.directories.add(current);
            const next = path.posix.dirname(current);
            if (next === current) break;
            current = next;
        }
        if (filePath.startsWith('/')) {
            this.directories.add('/');
        }
    }

    addFile(filePath, content = '') {
        const normalized = this.normalize(filePath);
        const buf = Buffer.isBuffer(content) ? Buffer.from(content) : Buffer.from(String(content), 'utf8');
        this.files.set(normalized, buf);
        this.ensureParentDirs(normalized);
    }

    addDirectory(dirPath) {
        const normalized = this.normalize(dirPath);
        this.directories.add(normalized);
        this.ensureParentDirs(normalized);
    }

    async exists(target) {
        const norm = this.normalize(target);
        return this.files.has(norm) || this.directories.has(norm);
    }

    async stat(target) {
        const norm = this.normalize(target);
        if (this.files.has(norm)) {
            const buf = this.files.get(norm);
            return {
                size: buf.length,
                isDirectory: () => false,
                isFile: () => true,
                mtimeMs: 1700000000000,
            };
        }
        if (this.directories.has(norm)) {
            return {
                size: 0,
                isDirectory: () => true,
                isFile: () => false,
                mtimeMs: 1700000000000,
            };
        }
        throw new Error(`ENOENT: no such file or directory, stat '${target}'`);
    }

    async readdir(dir) {
        const norm = this.normalize(dir);
        if (!this.directories.has(norm)) return [];
        const prefix = norm === '/' ? '/' : `${norm}/`;
        const results = new Set();

        for (const f of this.files.keys()) {
            if (f.startsWith(prefix)) {
                const rest = f.slice(prefix.length);
                const firstPart = rest.split('/')[0];
                if (firstPart) results.add(firstPart);
            }
        }

        for (const d of this.directories) {
            if (d.startsWith(prefix) && d !== norm) {
                const rest = d.slice(prefix.length);
                const firstPart = rest.split('/')[0];
                if (firstPart) results.add(firstPart);
            }
        }

        return Array.from(results);
    }

    async readFile(target, encoding) {
        const norm = this.normalize(target);
        const buf = this.files.get(norm);
        if (!buf) throw new Error(`ENOENT: no such file or directory, open '${target}'`);
        return encoding ? buf.toString(encoding) : Buffer.from(buf);
    }

    async open(target) {
        const norm = this.normalize(target);
        const buf = this.files.get(norm);
        if (!buf) throw new Error(`ENOENT: no such file or directory, open '${target}'`);
        return {
            read: async (offset, length) => {
                if (offset < 0 || offset >= buf.length) return Buffer.alloc(0);
                return Buffer.from(buf.subarray(offset, Math.min(offset + length, buf.length)));
            },
            close: async () => {},
        };
    }

    getHomeDir() { return this.envPaths.getHomeDir(); }
    getAppData() { return this.envPaths.getAppData(); }
    getLocalAppData() { return this.envPaths.getLocalAppData(); }
    getDocuments() { return this.envPaths.getDocuments(); }
    getSavedGames() { return this.envPaths.getSavedGames(); }
    getAppSupportDir() {
        return this.env.MAC_APP_SUPPORT_HOME || this.envPaths.getAppSupportDir();
    }
    getCachesDir() { return this.envPaths.getCachesDir(); }
    getPreferencesDir() { return this.envPaths.getPreferencesDir(); }
    getAppDataPath() { return this.envPaths.getAppDataPath(); }
    getLocalAppDataPath() { return this.envPaths.getLocalAppDataPath(); }
    getUserProfilePath() { return this.envPaths.getUserProfilePath(); }
    getDocumentsPath() { return this.envPaths.getDocumentsPath(); }
    getSavedGamesPath() { return this.envPaths.getSavedGamesPath(); }
    getXdgDataHome() { return this.envPaths.getXdgDataHome(); }
    getXdgConfigHome() { return this.envPaths.getXdgConfigHome(); }
    getMacApplicationSupportHome() {
        return this.env.MAC_APP_SUPPORT_HOME || this.envPaths.getMacApplicationSupportHome();
    }
    getMacPreferencesHome() { return this.envPaths.getMacPreferencesHome(); }
    getWinePrefixes(exeDir) { return this.envPaths.getWinePrefixes(exeDir); }
    getWinePrefixRoots(exeDir) { return this.envPaths.getWinePrefixRoots(exeDir); }
    getWineAppDataPaths(prefix, type) { return this.envPaths.getWineAppDataPaths(prefix, type); }
}

test('Cross-Platform Save Resolver: RenPy discovers Linux ~/.renpy and Wine/Proton prefix saves', async (t) => {
    await t.test('resolves native Linux ~/.renpy save folder', async () => {
        const fs = new InMemoryFileSystemProvider({
            HOME: '/home/gamer',
            XDG_DATA_HOME: '/home/gamer/.local/share'
        }, 'linux');
        fs.addFile('/games/RenPyGame/RenPyGame.sh');
        fs.addFile('/games/RenPyGame/game/script.rpy');
        fs.addDirectory('/home/gamer/.renpy/RenPyGame-12345678');

        const result = await resolveGameSaveFolder('/games/RenPyGame/RenPyGame.sh', { fileSystem: fs });

        assert.equal(result.engine, 'renpy');
        assert.equal(result.confidence, 'high');
        assert.equal(result.path, '/home/gamer/.renpy/RenPyGame-12345678');
    });

    await t.test('resolves RenPy save folder inside Wine/Proton prefix with dynamic username', async () => {
        const fs = new InMemoryFileSystemProvider({
            HOME: '/home/gamer',
            WINEPREFIX: '/home/gamer/.wine'
        }, 'linux');
        fs.addFile('/games/WineRenPy/WineRenPy.exe');
        fs.addFile('/games/WineRenPy/game/script.rpy');
        fs.addDirectory('/home/gamer/.wine/drive_c/users/steamuser/AppData/Roaming/RenPy/WineRenPy-9999');

        const result = await resolveGameSaveFolder('/games/WineRenPy/WineRenPy.exe', { fileSystem: fs });

        assert.equal(result.engine, 'renpy');
        assert.equal(result.confidence, 'high');
        assert.equal(result.path, '/home/gamer/.wine/drive_c/users/steamuser/AppData/Roaming/RenPy/WineRenPy-9999');
    });
});

test('Cross-Platform Save Resolver: Unity discovers Linux XDG ~/.config/unity3d and Wine LocalLow saves', async (t) => {
    await t.test('resolves native Linux ~/.config/unity3d save folder via app.info', async () => {
        const fs = new InMemoryFileSystemProvider({
            HOME: '/home/gamer',
            XDG_CONFIG_HOME: '/home/gamer/.config'
        }, 'linux');
        fs.addFile('/games/UnityNative/UnityNative.x86_64');
        fs.addFile('/games/UnityNative/UnityPlayer.so');
        fs.addFile('/games/UnityNative/UnityNative_Data/app.info', 'MyStudio\nMyNativeGame');
        fs.addDirectory('/home/gamer/.config/unity3d/MyStudio/MyNativeGame');

        const result = await resolveGameSaveFolder('/games/UnityNative/UnityNative.x86_64', { fileSystem: fs });

        assert.equal(result.engine, 'unity');
        assert.equal(result.confidence, 'high');
        assert.equal(result.path, '/home/gamer/.config/unity3d/MyStudio/MyNativeGame');
    });

    await t.test('resolves Unity save folder inside Proton compatdata prefix', async () => {
        const fs = new InMemoryFileSystemProvider({
            HOME: '/home/gamer'
        }, 'linux');
        fs.addFile('/games/SteamUnity/SteamUnity.exe');
        fs.addFile('/games/SteamUnity/UnityPlayer.dll');
        fs.addFile('/games/SteamUnity/SteamUnity_Data/app.info', 'IndieDev\nEpicQuest');
        fs.addDirectory('/home/gamer/.steam/steam/steamapps/compatdata/12345/pfx/drive_c/users/steamuser/AppData/LocalLow/IndieDev/EpicQuest');

        const result = await resolveGameSaveFolder('/games/SteamUnity/SteamUnity.exe', { fileSystem: fs });

        assert.equal(result.engine, 'unity');
        assert.equal(result.confidence, 'high');
        assert.equal(result.path, '/home/gamer/.steam/steam/steamapps/compatdata/12345/pfx/drive_c/users/steamuser/AppData/LocalLow/IndieDev/EpicQuest');
    });
});

test('Cross-Platform Save Resolver: Godot discovers Linux ~/.local/share/godot and Wine Roaming saves', async (t) => {
    await t.test('resolves native Linux Godot save folder under XDG_DATA_HOME', async () => {
        const fs = new InMemoryFileSystemProvider({
            HOME: '/home/gamer',
            XDG_DATA_HOME: '/home/gamer/.local/share'
        }, 'linux');
        fs.addFile('/games/GodotGame/GodotGame.x86_64');
        fs.addFile('/games/GodotGame/game.pck');
        fs.addDirectory('/home/gamer/.local/share/godot/app_userdata/GodotGame');

        const result = await resolveGameSaveFolder('/games/GodotGame/GodotGame.x86_64', { fileSystem: fs });

        assert.equal(result.engine, 'godot');
        assert.equal(result.confidence, 'high');
        assert.equal(result.path, '/home/gamer/.local/share/godot/app_userdata/GodotGame');
    });

    await t.test('resolves Godot save folder inside Wine prefix', async () => {
        const fs = new InMemoryFileSystemProvider({
            HOME: '/home/gamer',
            WINEPREFIX: '/home/gamer/.wine'
        }, 'linux');
        fs.addFile('/games/GodotWine/GodotWine.exe');
        fs.addFile('/games/GodotWine/game.pck');
        fs.addDirectory('/home/gamer/.wine/drive_c/users/wineuser/AppData/Roaming/Godot/app_userdata/GodotWine');

        const result = await resolveGameSaveFolder('/games/GodotWine/GodotWine.exe', { fileSystem: fs });

        assert.equal(result.engine, 'godot');
        assert.equal(result.confidence, 'high');
        assert.equal(result.path, '/home/gamer/.wine/drive_c/users/wineuser/AppData/Roaming/Godot/app_userdata/GodotWine');
    });
});

test('Cross-Platform Save Resolver: Unreal discovers Linux Epic XDG paths and Wine Local saves', async (t) => {
    await t.test('resolves native Linux Unreal save folder under XDG_CONFIG_HOME/Epic', async () => {
        const fs = new InMemoryFileSystemProvider({
            HOME: '/home/gamer',
            XDG_CONFIG_HOME: '/home/gamer/.config'
        }, 'linux');
        fs.addFile('/games/UnrealNative/Binaries/Linux/UnrealNative-Linux-Shipping');
        fs.addDirectory('/home/gamer/.config/Epic/UnrealNative/Saved/SaveGames');

        const result = await resolveGameSaveFolder('/games/UnrealNative/Binaries/Linux/UnrealNative-Linux-Shipping', { fileSystem: fs });

        assert.equal(result.engine, 'unreal');
        assert.equal(result.confidence, 'high');
        assert.equal(result.path, '/home/gamer/.config/Epic/UnrealNative/Saved/SaveGames');
    });

    await t.test('resolves Unreal save folder inside Wine prefix', async () => {
        const fs = new InMemoryFileSystemProvider({
            HOME: '/home/gamer',
            WINEPREFIX: '/home/gamer/.wine'
        }, 'linux');
        fs.addFile('/games/UnrealWine/Binaries/Win64/UnrealWine-Win64-Shipping.exe');
        fs.addDirectory('/home/gamer/.wine/drive_c/users/steamuser/AppData/Local/UnrealWine/Saved/SaveGames');

        const result = await resolveGameSaveFolder('/games/UnrealWine/Binaries/Win64/UnrealWine-Win64-Shipping.exe', { fileSystem: fs });

        assert.equal(result.engine, 'unreal');
        assert.equal(result.confidence, 'high');
        assert.equal(result.path, '/home/gamer/.wine/drive_c/users/steamuser/AppData/Local/UnrealWine/Saved/SaveGames');
    });
});

test('Cross-Platform Save Resolver: AppData fuzzy matching finds Linux XDG Unity and Unreal saves', async () => {
    const fs = new InMemoryFileSystemProvider({
        HOME: '/home/gamer',
        XDG_CONFIG_HOME: '/home/gamer/.config'
    }, 'linux');
    fs.addDirectory('/home/gamer/.config/unity3d/ObscureStudio/SpecialMysteryGame');

    const result = await resolveGameSaveFolder('/games/RandomFolder/SpecialMysteryGame.x86_64', { fileSystem: fs });

    assert.equal(result.engine, 'unity');
    assert.equal(result.source, 'appdata');
    assert.equal(result.path, '/home/gamer/.config/unity3d/ObscureStudio/SpecialMysteryGame');
});

test('Cross-Platform Save Resolver (macOS): Unity resolves Application Support saves', async (t) => {
    await t.test('resolves macOS Unity save folder via app.info under Application Support', async () => {
        const fs = new InMemoryFileSystemProvider({
            HOME: '/Users/macgamer',
            MAC_APP_SUPPORT_HOME: '/Users/macgamer/Library/Application Support'
        }, 'darwin');
        fs.addFile('/Applications/UnityGame.app/Contents/MacOS/UnityGame');
        fs.addFile('/Applications/UnityGame.app/Contents/Resources/Data/app.info', 'IndieDev\nSpaceOdyssey\n');
        fs.addDirectory('/Users/macgamer/Library/Application Support/IndieDev/SpaceOdyssey');
        fs.addFile('/Users/macgamer/Library/Application Support/IndieDev/SpaceOdyssey/save.dat', 'data');

        const result = await resolveGameSaveFolder('/Applications/UnityGame.app/Contents/MacOS/UnityGame', { fileSystem: fs });

        assert.equal(result.engine, 'unity');
        assert.equal(result.confidence, 'high');
        assert.equal(result.path, '/Users/macgamer/Library/Application Support/IndieDev/SpaceOdyssey');
    });

    await t.test('resolves macOS Unity save folder via unity.company.product directory pattern', async () => {
        const fs = new InMemoryFileSystemProvider({
            HOME: '/Users/macgamer',
            MAC_APP_SUPPORT_HOME: '/Users/macgamer/Library/Application Support'
        }, 'darwin');
        fs.addFile('/Applications/SpaceFlight.app/Contents/MacOS/SpaceFlight');
        fs.addFile('/Applications/SpaceFlight.app/Contents/Resources/Data/app.info', 'AeroCorp\nSpaceFlight\n');
        fs.addDirectory('/Users/macgamer/Library/Application Support/unity.AeroCorp.SpaceFlight');
        fs.addFile('/Users/macgamer/Library/Application Support/unity.AeroCorp.SpaceFlight/save.dat', 'data');

        const result = await resolveGameSaveFolder('/Applications/SpaceFlight.app/Contents/MacOS/SpaceFlight', { fileSystem: fs });

        assert.equal(result.engine, 'unity');
        assert.equal(result.confidence, 'high');
        assert.equal(result.path, '/Users/macgamer/Library/Application Support/unity.AeroCorp.SpaceFlight');
    });
});

test('Cross-Platform Save Resolver (macOS): RPG Maker resolves In-Bundle and WebStorage saves', async (t) => {
    await t.test('resolves macOS RPG Maker in-bundle save directory', async () => {
        const fs = new InMemoryFileSystemProvider({
            HOME: '/Users/macgamer'
        }, 'darwin');
        fs.addFile('/Applications/RPGMGame.app/Contents/MacOS/Game');
        fs.addFile('/Applications/RPGMGame.app/Contents/Resources/app.nw/js/rmmz_core.js');
        fs.addDirectory('/Applications/RPGMGame.app/Contents/Resources/app.nw/save');
        fs.addFile('/Applications/RPGMGame.app/Contents/Resources/app.nw/save/file1.rmmzsave', 'save');

        const result = await resolveGameSaveFolder('/Applications/RPGMGame.app/Contents/MacOS/Game', { fileSystem: fs });

        assert.equal(result.engine, 'rpg-mv-mz');
        assert.equal(result.confidence, 'high');
        assert.equal(result.source, 'deterministic');
        assert.equal(result.path, '/Applications/RPGMGame.app/Contents/Resources/app.nw/save');
    });

    await t.test('resolves macOS RPG Maker WebStorage leveldb saves via package.json name', async () => {
        const fs = new InMemoryFileSystemProvider({
            HOME: '/Users/macgamer',
            MAC_APP_SUPPORT_HOME: '/Users/macgamer/Library/Application Support'
        }, 'darwin');
        fs.addFile('/Applications/WebRPG.app/Contents/MacOS/Game');
        fs.addFile('/Applications/WebRPG.app/Contents/Resources/app.nw/package.json', JSON.stringify({ name: 'EpicQuestWeb' }));
        fs.addDirectory('/Users/macgamer/Library/Application Support/EpicQuestWeb/Default/Local Storage/leveldb');
        fs.addFile('/Users/macgamer/Library/Application Support/EpicQuestWeb/Default/Local Storage/leveldb/000003.log', 'log');

        const result = await resolveGameSaveFolder('/Applications/WebRPG.app/Contents/MacOS/Game', { fileSystem: fs });

        assert.equal(result.engine, 'rpg-mv-mz');
        assert.equal(result.confidence, 'high');
        assert.equal(result.source, 'appdata');
        assert.equal(result.path, '/Users/macgamer/Library/Application Support/EpicQuestWeb/Default/Local Storage/leveldb');
    });
});

test('Cross-Platform Save Resolver (macOS): RenPy resolves Application Support saves', async (t) => {
    await t.test('resolves native macOS RenPy Application Support saves', async () => {
        const fs = new InMemoryFileSystemProvider({
            HOME: '/Users/macgamer',
            MAC_APP_SUPPORT_HOME: '/Users/macgamer/Library/Application Support'
        }, 'darwin');
        fs.addFile('/Applications/Tsukihime.app/Contents/MacOS/Tsukihime');
        fs.addFile('/Applications/Tsukihime.app/Contents/Resources/autorun.py');
        fs.addDirectory('/Users/macgamer/Library/Application Support/RenPy/Tsukihime-100200');
        fs.addFile('/Users/macgamer/Library/Application Support/RenPy/Tsukihime-100200/auto-1.save', 'save');

        const result = await resolveGameSaveFolder('/Applications/Tsukihime.app/Contents/MacOS/Tsukihime', { fileSystem: fs });

        assert.equal(result.engine, 'renpy');
        assert.equal(result.confidence, 'high');
        assert.equal(result.source, 'appdata');
        assert.equal(result.path, '/Users/macgamer/Library/Application Support/RenPy/Tsukihime-100200');
    });
});

test('Cross-Platform Save Resolver (macOS): Godot resolves Application Support app_userdata saves', async (t) => {
    await t.test('resolves native macOS Godot app_userdata saves', async () => {
        const fs = new InMemoryFileSystemProvider({
            HOME: '/Users/macgamer',
            MAC_APP_SUPPORT_HOME: '/Users/macgamer/Library/Application Support'
        }, 'darwin');
        fs.addFile('/Applications/GodotMacGame.app/Contents/MacOS/GodotMacGame');
        fs.addFile('/Applications/GodotMacGame.app/Contents/Resources/game.pck');
        fs.addDirectory('/Users/macgamer/Library/Application Support/Godot/app_userdata/GodotMacGame');
        fs.addFile('/Users/macgamer/Library/Application Support/Godot/app_userdata/GodotMacGame/save.dat', 'data');

        const result = await resolveGameSaveFolder('/Applications/GodotMacGame.app/Contents/MacOS/GodotMacGame', { fileSystem: fs });

        assert.equal(result.engine, 'godot');
        assert.equal(result.confidence, 'high');
        assert.equal(result.source, 'appdata');
        assert.equal(result.path, '/Users/macgamer/Library/Application Support/Godot/app_userdata/GodotMacGame');
    });
});

test('Cross-Platform Save Resolver (macOS): Unreal resolves Epic Application Support saves', async (t) => {
    await t.test('resolves native macOS Unreal Engine saves under Application Support/Epic', async () => {
        const fs = new InMemoryFileSystemProvider({
            HOME: '/Users/macgamer',
            MAC_APP_SUPPORT_HOME: '/Users/macgamer/Library/Application Support'
        }, 'darwin');
        fs.addFile('/Applications/UnrealGame.app/Contents/MacOS/UnrealGame-Mac-Shipping');
        fs.addFile('/Applications/UnrealGame.app/Contents/UE5');
        fs.addDirectory('/Users/macgamer/Library/Application Support/Epic/UnrealGame/Saved/SaveGames');
        fs.addFile('/Users/macgamer/Library/Application Support/Epic/UnrealGame/Saved/SaveGames/Save01.sav', 'data');

        const result = await resolveGameSaveFolder('/Applications/UnrealGame.app/Contents/MacOS/UnrealGame-Mac-Shipping', { fileSystem: fs });

        assert.equal(result.engine, 'unreal');
        assert.equal(result.confidence, 'high');
        assert.equal(result.source, 'appdata');
        assert.equal(result.path, '/Users/macgamer/Library/Application Support/Epic/UnrealGame/Saved/SaveGames');
    });
});

test('Save Editor Drivers: unityMonoBin and renpy format contracts', async () => {
    const unityMonoBin = require('../dist/main/save-editor/formats/unity-mono-bin').default;
    const { YumeEngine } = require('@yumeshelf/engine');

    assert.equal(unityMonoBin.match('save.bin'), true);
    assert.equal(unityMonoBin.match('save.rpgsave'), false);
    assert.equal(YumeEngine.detectSaveStrategy('1-LT1.save'), 'renpy-pickle');
    assert.notEqual(YumeEngine.detectSaveStrategy('save.json'), 'renpy-pickle');
});

test('NodeFileSystemProvider: path helper methods return strings', async () => {
    const provider = new NodeFileSystemProvider();

    assert.equal(typeof provider.getHomeDir(), 'string');
    assert.equal(typeof provider.getXdgConfigHome(), 'string');
    assert.equal(typeof provider.getXdgDataHome(), 'string');

    const prefixRoots = await provider.getWinePrefixRoots();
    assert.ok(Array.isArray(prefixRoots));

    const appDataPaths = await provider.getWineAppDataPaths('/non-existent-prefix', 'Roaming');
    assert.deepEqual(appDataPaths, []);
});
