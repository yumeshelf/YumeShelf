export interface PortableEnvironment {
    detected: boolean;
    explicitPortableExe: string;
    portableAppFilename: string;
    portableDir: string;
}

export type UpdateChannel = 'nsis' | 'mac' | 'manual' | 'development' | 'portable-legacy';
export type UpdateArtifactKind = 'nsis-installer' | 'mac-dmg' | 'mac-zip' | 'linux-package' | 'portable-exe';

export interface RuntimeUpdateStrategy {
    artifactKind: UpdateArtifactKind;
    channel: UpdateChannel;
    manualFallbackReason: 'manual-installer-required' | 'not-packaged' | null;
    supportsInPlaceApply: boolean;
    supportsUpdater: boolean;
}

export function readPortableEnvironment(): PortableEnvironment {
    const explicitPortableExe = String(process.env.PORTABLE_EXECUTABLE_FILE || '').trim();
    const portableDir = String(process.env.PORTABLE_EXECUTABLE_DIR || '').trim();
    const portableAppFilename = String(process.env.PORTABLE_EXECUTABLE_APP_FILENAME || '').trim();
    return {
        detected: !!explicitPortableExe || !!(portableDir && portableAppFilename),
        explicitPortableExe,
        portableAppFilename,
        portableDir
    };
}

export function resolveRuntimeUpdateStrategy(
    app: { isPackaged: boolean },
    isFakeVersionRun: () => boolean,
    targetPlatform: NodeJS.Platform = process.platform
): RuntimeUpdateStrategy {
    if (app.isPackaged) {
        if (targetPlatform === 'darwin') {
            return {
                artifactKind: 'mac-dmg',
                channel: 'mac',
                manualFallbackReason: null,
                supportsInPlaceApply: false,
                supportsUpdater: true
            };
        }
        if (targetPlatform === 'linux') {
            return {
                artifactKind: 'linux-package',
                channel: 'manual',
                manualFallbackReason: 'manual-installer-required',
                supportsInPlaceApply: false,
                supportsUpdater: false
            };
        }
        return {
            artifactKind: 'nsis-installer',
            channel: 'nsis',
            manualFallbackReason: null,
            supportsInPlaceApply: true,
            supportsUpdater: true
        };
    }

    if (isFakeVersionRun()) {
        return {
            artifactKind: 'nsis-installer',
            channel: 'development',
            manualFallbackReason: null,
            supportsInPlaceApply: true,
            supportsUpdater: true
        };
    }

    const portableEnvironment = readPortableEnvironment();
    if (portableEnvironment.detected) {
        return {
            artifactKind: 'portable-exe',
            channel: 'portable-legacy',
            manualFallbackReason: 'manual-installer-required',
            supportsInPlaceApply: false,
            supportsUpdater: false
        };
    }

    return {
        artifactKind: 'nsis-installer',
        channel: 'development',
        manualFallbackReason: 'not-packaged',
        supportsInPlaceApply: false,
        supportsUpdater: false
    };
}
