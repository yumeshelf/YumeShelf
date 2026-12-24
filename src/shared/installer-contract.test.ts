import { describe, expect, it } from 'vitest';
import {
    escapeIniValue,
    parseInstallerContract,
    serializeInstallerContract
} from './installer-contract';

describe('installer-contract pure INI helpers', () => {
    it('round-trips sections, keys, and values cleanly', () => {
        const payload = {
            input: {
                defaultInstallDir: 'C:\\Games\\YumeShelf',
                locale: 'ja'
            },
            install: {
                source: 'C:\\Temp\\YumeShelf-Setup.exe',
                deleteSetupFile: 'true'
            }
        };

        const serialized = serializeInstallerContract(payload);
        const reparsed = parseInstallerContract(serialized);

        expect(Object.keys(reparsed)).toEqual(['input', 'install']);
        expect({ ...reparsed.input }).toEqual(payload.input);
        expect({ ...reparsed.install }).toEqual(payload.install);
    });

    it('normalizes CRLF, LF, and bare CR line endings on parse and serializes with LF', () => {
        const raw = [
            '; leading comment',
            '[input]',
            'mode=manual',
            'locale=en',
            '# second comment',
            '[install]',
            'source=C:\\Downloads\\Setup.exe',
            'deleteSetupFile=false'
        ].join('\r\n') + '\r[extra]\rflag=1\n';

        const parsed = parseInstallerContract(raw);
        expect({ ...parsed.input }).toEqual({ mode: 'manual', locale: 'en' });
        expect({ ...parsed.install }).toEqual({
            source: 'C:\\Downloads\\Setup.exe',
            deleteSetupFile: 'false'
        });
        expect({ ...parsed.extra }).toEqual({ flag: '1' });

        const serialized = serializeInstallerContract(parsed);
        expect(serialized).not.toContain('\r');
        expect(serialized.endsWith('\n')).toBe(true);
        expect(parseInstallerContract(serialized)).toEqual(parsed);
    });

    it('preserves untouched keys and sections across a parse -> mutate -> serialize -> re-parse round-trip', () => {
        const initial = '[input]\ndefaultInstallDir=C:\\Games\\Initial\nlocale=en\n\n[result]\naction=pending\ndeleteSetupFile=true\n';
        const parsed = parseInstallerContract(initial);

        parsed.result.action = 'continue';
        parsed.input.locale = escapeIniValue('ja\r\n');

        const serialized = serializeInstallerContract(parsed);
        const reparsed = parseInstallerContract(serialized);

        expect(Object.keys(reparsed)).toEqual(['input', 'result']);
        expect({ ...reparsed.input }).toEqual({
            defaultInstallDir: 'C:\\Games\\Initial',
            locale: 'ja'
        });
        expect({ ...reparsed.result }).toEqual({
            action: 'continue',
            deleteSetupFile: 'true'
        });
    });
});
