const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const {
    detectInstalledRunners,
    resolveGameLaunch,
    determineRunnerMode,
    GameRunnerService,
    ensurePosixExecutablePermissions
} = require('@yumeshelf/library');

const {
    normalizeSessionJournal
} = require('@yumeshelf/playtime');

function createEnvPaths(homeDir, overrides = {}) {
    return {
        getHomeDir: () => homeDir,
        getAppSupportDir: () => overrides.appSupportDir ?? path.posix.join(homeDir, 'Library', 'Application Support'),
        getXdgDataHome: () => overrides.xdgDataHome,
        getXdgConfigHome: () => overrides.xdgConfigHome,
        getMacApplicationSupportHome: () => overrides.macAppSupportHome,
    };
}

test('Game Runner Detection: Discovers system runners and compatibility tools', async (t) => {
    await t.test('detects native execution on Windows, Linux, and macOS', async () => {
        const emptyFs = {
            exists: async () => false,
            readdir: async () => [],
        };

        const winRunners = await detectInstalledRunners({
            targetPlatform: 'win32',
            env: {},
            fs: emptyFs,
            envPaths: createEnvPaths(''),
        });
        assert.equal(winRunners.length, 1);
        assert.equal(winRunners[0].mode, 'native');
        assert.equal(winRunners[0].id, 'native-windows');

        const linuxRunners = await detectInstalledRunners({
            targetPlatform: 'linux',
            env: { HOME: '/home/gamer', PATH: '/usr/bin' },
            fs: emptyFs,
            envPaths: createEnvPaths('/home/gamer'),
        });
        assert.ok(linuxRunners.some((r) => r.mode === 'native' && r.id === 'native-linux'));

        const macRunners = await detectInstalledRunners({
            targetPlatform: 'darwin',
            env: { HOME: '/Users/gamer', PATH: '/usr/bin' },
            fs: emptyFs,
            envPaths: createEnvPaths('/Users/gamer'),
        });
        assert.ok(macRunners.some((r) => r.mode === 'native' && r.id === 'native-macos'));
        assert.ok(!macRunners.some((r) => r.path === '/usr/bin/wine'));
    });

    await t.test('detects System Wine, Steam Proton, and UMU Launcher on Linux', async () => {
        const mockPaths = new Set([
            '/usr/bin/wine',
            '/home/gamer/.local/bin/umu-run',
            '/home/gamer/.steam/root/compatibilitytools.d/GE-Proton8-25/proton',
            '/home/gamer/.local/share/Steam/steamapps/common/Proton 8.0/proton',
            '/home/gamer/.local/share/bottles/runners/soda-7.0-9/bin/wine',
        ]);

        const mockFs = {
            exists: async (p) =>
                mockPaths.has(p) ||
                p === '/home/gamer/.steam/root/compatibilitytools.d' ||
                p === '/home/gamer/.local/share/Steam/steamapps/common' ||
                p === '/home/gamer/.local/share/bottles/runners',
            readdir: async (p) => {
                if (p === '/home/gamer/.steam/root/compatibilitytools.d') return ['GE-Proton8-25'];
                if (p === '/home/gamer/.local/share/Steam/steamapps/common') return ['Proton 8.0'];
                if (p === '/home/gamer/.local/share/bottles/runners') return ['soda-7.0-9'];
                return [];
            },
        };

        const runners = await detectInstalledRunners({
            targetPlatform: 'linux',
            env: {
                HOME: '/home/gamer',
                PATH: '/usr/bin:/home/gamer/.local/bin',
            },
            fs: mockFs,
            envPaths: createEnvPaths('/home/gamer'),
        });
        assert.ok(runners.some((r) => r.mode === 'wine' && r.path === '/usr/bin/wine'));
        assert.ok(runners.some((r) => r.mode === 'umu' && r.path === '/home/gamer/.local/bin/umu-run'));
        assert.ok(runners.some((r) => r.mode === 'proton' && r.path === '/home/gamer/.steam/root/compatibilitytools.d/GE-Proton8-25/proton'));
        assert.ok(runners.some((r) => r.mode === 'proton' && r.path === '/home/gamer/.local/share/Steam/steamapps/common/Proton 8.0/proton'));
        assert.ok(runners.some((r) => r.mode === 'wine' && r.path === '/home/gamer/.local/share/bottles/runners/soda-7.0-9/bin/wine'));
    });
});

test('Game Runner Launch Resolver: Resolves parameter matrix across platforms and modes', async (t) => {
    const chmodCalls = [];
    const accessCalls = [];

    const mockFs = {
        chmod: async (p, mode) => {
            chmodCalls.push({ path: p, mode });
        },
        access: async (p, mode) => {
            accessCalls.push({ path: p, mode });
            if (p.includes('unexecutable')) {
                throw new Error('Permission denied');
            }
        },
        exists: async () => true,
    };

    const mockOptions = {
        targetPlatform: 'linux',
        env: { HOME: '/home/gamer' },
        fs: mockFs,
        envPaths: createEnvPaths('/home/gamer'),
    };

    await t.test('resolves Native Linux launch and applies chmod +x if missing', async () => {
        const game = {
            platform: 'linux',
            exePath: '/games/SuperGame/unexecutable_game.x86_64',
            gameKey: 'super-game',
        };

        const launch = await resolveGameLaunch(game, {}, undefined, [], mockOptions);
        assert.equal(launch.runnerMode, 'native');
        assert.equal(launch.targetPlatform, 'linux');
        assert.equal(launch.command, '/games/SuperGame/unexecutable_game.x86_64');
        assert.deepEqual(launch.args, []);

        // Verify chmod 0o755 fallback when stat is omitted
        assert.ok(chmodCalls.some((c) => c.path === '/games/SuperGame/unexecutable_game.x86_64' && c.mode === 0o755));
        assert.equal(typeof ensurePosixExecutablePermissions, 'function');
    });

    await t.test('resolves Windows .exe launch on Linux with Wine and custom WINEPREFIX', async () => {
        const game = {
            platform: 'windows',
            exePath: '/games/VisualNovel/game.exe',
            gameKey: 'vn-game',
        };

        const runnerConfig = {
            mode: 'wine',
            winePrefixPath: '/home/gamer/.custom-wine-prefix',
            customArgs: ['--debug'],
            customEnv: { DXVK_HUD: '1' },
        };

        const launch = await resolveGameLaunch(
            game,
            runnerConfig,
            undefined,
            [{ id: 'wine-usr', name: 'Wine', mode: 'wine', path: '/usr/bin/wine' }],
            mockOptions
        );

        assert.equal(launch.runnerMode, 'wine');
        assert.equal(launch.targetPlatform, 'windows');
        assert.equal(launch.command, '/usr/bin/wine');
        assert.deepEqual(launch.args, ['/games/VisualNovel/game.exe', '--debug']);
        assert.equal(launch.env.WINEPREFIX, '/home/gamer/.custom-wine-prefix');
        assert.equal(launch.env.DXVK_HUD, '1');
    });

    await t.test('resolves Windows .exe launch on Linux with Steam Proton', async () => {
        const game = {
            platform: 'windows',
            exePath: '/games/RPG/rpg.exe',
            gameKey: 'rpg-game',
        };

        const runnerConfig = {
            mode: 'proton',
            protonPath: '/home/gamer/.steam/root/compatibilitytools.d/GE-Proton/proton',
        };

        const launch = await resolveGameLaunch(game, runnerConfig, undefined, [], mockOptions);
        assert.equal(launch.runnerMode, 'proton');
        assert.equal(launch.targetPlatform, 'windows');
        assert.equal(launch.command, '/home/gamer/.steam/root/compatibilitytools.d/GE-Proton/proton');
        assert.deepEqual(launch.args, ['run', '/games/RPG/rpg.exe']);
        assert.equal(launch.env.STEAM_COMPAT_DATA_PATH, '/home/gamer/.local/share/YumeShelf/proton-prefix');
        assert.equal(launch.env.STEAM_COMPAT_CLIENT_INSTALL_PATH, '/home/gamer/.steam/root');
    });

    await t.test('resolves UMU Launcher mode', async () => {
        const game = {
            platform: 'windows',
            exePath: '/games/Indie/indie.exe',
            gameKey: 'indie-game',
        };

        const runnerConfig = {
            mode: 'umu',
            customArgs: ['-w'],
        };

        const launch = await resolveGameLaunch(
            game,
            runnerConfig,
            undefined,
            [{ id: 'umu', name: 'UMU', mode: 'umu', path: '/usr/bin/umu-run' }],
            mockOptions
        );

        assert.equal(launch.runnerMode, 'umu');
        assert.equal(launch.command, '/usr/bin/umu-run');
        assert.deepEqual(launch.args, ['/games/Indie/indie.exe', '-w']);
    });

    await t.test('resolves Custom Runner mode with argument positioning', async () => {
        const game = {
            platform: 'windows',
            exePath: '/games/Custom/game.exe',
            gameKey: 'custom-game',
        };

        const runnerConfig = {
            mode: 'custom',
            customRunnerPath: '/opt/special-launcher/run',
            customArgs: ['--profile', 'fast'],
        };

        const launch = await resolveGameLaunch(game, runnerConfig, undefined, [], mockOptions);
        assert.equal(launch.runnerMode, 'custom');
        assert.equal(launch.command, '/opt/special-launcher/run');
        assert.deepEqual(launch.args, ['--profile', 'fast', '/games/Custom/game.exe']);
    });

    await t.test('resolves macOS .app bundle and standalone Mach-O binary natively', async () => {
        const appBundleRoot = '/Applications/MyGame.app';
        const appInnerExe = '/Applications/MyGame.app/Contents/MacOS/MyGame';
        const appPlist = '/Applications/MyGame.app/Contents/Info.plist';
        const machoBin = '/games/MacStandalone/my_macho';
        const machoHeader = Buffer.alloc(32);
        machoHeader.writeUInt32BE(0xcffaedfe, 0);
        machoHeader.writeInt32LE(0x0100000c, 4);

        const macFs = {
            exists: async (p) =>
                p === appBundleRoot ||
                p === appInnerExe ||
                p === appPlist ||
                p === machoBin,
            stat: async (p) => ({
                size: p === machoBin ? machoHeader.length : 1024,
                isDirectory: () => p === appBundleRoot,
                isFile: () => p === appInnerExe || p === appPlist || p === machoBin,
                mode: 0o755,
            }),
            readdir: async (p) => {
                if (p === '/Applications/MyGame.app/Contents/MacOS') return ['MyGame'];
                return [];
            },
            readFile: async (p) => {
                if (p === appPlist) {
                    return '<?xml version="1.0" encoding="UTF-8"?><plist><dict><key>CFBundleExecutable</key><string>MyGame</string></dict></plist>';
                }
                return Buffer.alloc(0);
            },
            access: async () => {},
            open: async (p) => {
                assert.equal(p, machoBin);
                return {
                    read: async (target, offset, length, position) => {
                        const start = Number.isFinite(position) ? Math.max(0, position) : 0;
                        const slice = machoHeader.subarray(start, start + length);
                        slice.copy(target, offset);
                        return { bytesRead: slice.length, buffer: target };
                    },
                    close: async () => {},
                };
            },
        };

        const macOptions = {
            targetPlatform: 'darwin',
            env: { HOME: '/Users/gamer' },
            fs: macFs,
            envPaths: createEnvPaths('/Users/gamer'),
        };

        assert.equal(
            determineRunnerMode({ exePath: appBundleRoot }, undefined, undefined, [], { targetPlatform: 'darwin' }),
            'native'
        );

        const appLaunch = await resolveGameLaunch(
            { exePath: appBundleRoot, gameKey: 'mac-app' },
            {},
            undefined,
            [],
            macOptions
        );
        assert.equal(appLaunch.runnerMode, 'native');
        assert.equal(appLaunch.targetPlatform, 'macos');
        assert.equal(appLaunch.command, appInnerExe);

        const machoLaunch = await resolveGameLaunch(
            { exePath: machoBin, gameKey: 'mac-macho' },
            {},
            undefined,
            [],
            macOptions
        );
        assert.equal(machoLaunch.runnerMode, 'native');
        assert.equal(machoLaunch.targetPlatform, 'macos');
        assert.equal(machoLaunch.command, machoBin);
    });

    await t.test('throws descriptive errors on missing configurations', async () => {
        const game = {
            platform: 'windows',
            exePath: '/games/RPG/rpg.exe',
            gameKey: 'rpg-game',
        };

        // Missing proton binary
        await assert.rejects(
            async () => resolveGameLaunch(game, { mode: 'proton' }, undefined, [], mockOptions),
            /Steam Proton was not found/
        );

        // Missing custom runner path
        await assert.rejects(
            async () => resolveGameLaunch(game, { mode: 'custom' }, undefined, [], mockOptions),
            /Custom runner path is required/
        );
    });

    await t.test('native Windows environment defaults to direct execution', async () => {
        const winOptions = {
            targetPlatform: 'win32',
            env: {},
            fs: {
                chmod: async () => {},
                access: async () => {},
                exists: async () => true,
            },
            envPaths: createEnvPaths(''),
        };

        const game = {
            platform: 'windows',
            exePath: 'C:\\Games\\Action\\game.exe',
            gameKey: 'action-game',
        };

        const launch = await resolveGameLaunch(game, {}, undefined, [], winOptions);
        assert.equal(launch.runnerMode, 'native');
        assert.equal(launch.targetPlatform, 'windows');
        assert.equal(launch.command, path.win32.resolve('C:\\Games\\Action\\game.exe'));
    });
});

test('GameRunnerService & SessionJournal Integration', async (t) => {
    await t.test('GameRunnerService stores and updates global runner settings', async () => {
        const service = new GameRunnerService({
            initialSettings: { defaultWindowsExeMode: 'wine', defaultWinePrefix: '/wine/pfx' },
        });

        assert.equal(service.getSettings().defaultWindowsExeMode, 'wine');
        assert.equal(service.getSettings().defaultWinePrefix, '/wine/pfx');

        await service.updateSettings({ defaultWindowsExeMode: 'proton' });
        assert.equal(service.getSettings().defaultWindowsExeMode, 'proton');
    });

    await t.test('normalizeSessionJournal preserves runner metadata, macos targetPlatform, and backward compatibility', () => {
        const legacyRaw = {
            sessionId: 'sess-123',
            gameKey: 'game-1',
            exePath: '/games/game.exe',
        };
        const legacyJournal = normalizeSessionJournal(legacyRaw, '/path/to/sess-123.json');
        assert.equal(legacyJournal.runner, undefined);
        assert.equal(legacyJournal.runnerArgs, undefined);
        assert.equal(legacyJournal.env, undefined);

        const runnerRaw = {
            sessionId: 'sess-456',
            gameKey: 'game-2',
            exePath: '/games/game.exe',
            runner: '/usr/bin/wine',
            runnerArgs: ['/games/game.exe', '--opt'],
            env: { WINEPREFIX: '/home/gamer/.wine' },
            targetPlatform: 'windows',
        };
        const runnerJournal = normalizeSessionJournal(runnerRaw, '/path/to/sess-456.json');
        assert.equal(runnerJournal.runner, '/usr/bin/wine');
        assert.deepEqual(runnerJournal.runnerArgs, ['/games/game.exe', '--opt']);
        assert.equal(runnerJournal.env.WINEPREFIX, '/home/gamer/.wine');
        assert.equal(runnerJournal.targetPlatform, 'windows');

        const macRaw = {
            sessionId: 'sess-789',
            gameKey: 'mac-app',
            exePath: '/Applications/MyGame.app',
            runner: '/Applications/MyGame.app/Contents/MacOS/MyGame',
            runnerArgs: ['--windowed'],
            targetPlatform: 'macos',
        };
        const macJournal = normalizeSessionJournal(macRaw, '/path/to/sess-789.json');
        assert.equal(macJournal.runner, '/Applications/MyGame.app/Contents/MacOS/MyGame');
        assert.deepEqual(macJournal.runnerArgs, ['--windowed']);
        assert.equal(macJournal.targetPlatform, 'macos');
    });
});
