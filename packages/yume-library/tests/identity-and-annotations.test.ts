import { describe, expect, it } from 'vitest';
import {
  DANGEROUS_RECORD_KEYS,
  DLSITE_PRODUCT_CODE_GLOBAL_RE,
  DLSITE_PRODUCT_CODE_RE,
  LOCATION_DISPLAY_MODES,
  annotateGamesForDisplay,
  buildContinuitySignature,
  buildDuplicateSignature,
  buildGameKey,
  getExecutableStem,
  getFolderBaseName,
  isPlainObject,
  isSafeRecordKey,
  isSubsumedBy,
  normalizeComparableText,
  parseGameKey,
  parseInstanceId,
  parseLogicalGameId,
  type AnnotatableGameRecord,
} from '@yumeshelf/library/identity';

describe('@yumeshelf/library/identity path and object-guard parity', () => {
  it('computes buildGameKey and getFolderBaseName matching pure-string signature', () => {
    expect(typeof buildGameKey).toBe('function');
    expect(typeof getFolderBaseName).toBe('function');
    expect(buildGameKey('D:/Games', 'D:/Games/Sub/Game1', 'win32')).toBe('Sub/Game1');
    expect(getFolderBaseName('D:/Games/Sub')).toBe('Sub');
    expect(getFolderBaseName('D:/Games/Sub/')).toBe('Sub');
  });

  it('exposes DANGEROUS_RECORD_KEYS containing prototype-pollution keys', () => {
    expect(DANGEROUS_RECORD_KEYS.has('__proto__')).toBe(true);
    expect(DANGEROUS_RECORD_KEYS.has('constructor')).toBe(true);
    expect(DANGEROUS_RECORD_KEYS.has('prototype')).toBe(true);
    expect(DANGEROUS_RECORD_KEYS.size).toBe(3);
  });

  it('validates keys with isSafeRecordKey', () => {
    expect(isSafeRecordKey('')).toBe(false);
    expect(isSafeRecordKey(null)).toBe(false);
    expect(isSafeRecordKey(undefined)).toBe(false);
    expect(isSafeRecordKey(123)).toBe(false);
    expect(isSafeRecordKey('__proto__')).toBe(false);
    expect(isSafeRecordKey('constructor')).toBe(false);
    expect(isSafeRecordKey('prototype')).toBe(false);
    expect(isSafeRecordKey('game-1')).toBe(true);
    expect(isSafeRecordKey('safe_key')).toBe(true);
  });

  it('distinguishes plain objects from arrays, null, and primitives with isPlainObject', () => {
    expect(isPlainObject(null)).toBe(false);
    expect(isPlainObject(undefined)).toBe(false);
    expect(isPlainObject([])).toBe(false);
    expect(isPlainObject('str')).toBe(false);
    expect(isPlainObject(42)).toBe(false);
    expect(isPlainObject(true)).toBe(false);
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject({ a: 1 })).toBe(true);
    expect(isPlainObject(Object.create(null))).toBe(true);
  });

  it('parses branded IDs and rejects dangerous or non-string values', () => {
    expect(parseGameKey('Sub/Game')).toBe('Sub/Game');
    expect(parseGameKey('__proto__')).toBeNull();
    expect(parseGameKey('   ')).toBeNull();
    expect(parseLogicalGameId('game:id:RJ123456')).toBe('game:id:RJ123456');
    expect(parseLogicalGameId('constructor')).toBeNull();
    expect(parseInstanceId('inst:Sub/Game')).toBe('inst:Sub/Game');
    expect(parseInstanceId('prototype')).toBeNull();
  });
});

describe('getExecutableStem', () => {
  it('strips supported OS executable and bundle extensions across platforms', () => {
    expect(getExecutableStem('/games/RPG/Game.exe')).toBe('Game');
    expect(getExecutableStem('C:\\games\\RPG\\Game.EXE')).toBe('Game');
    expect(getExecutableStem('/games/RPG/Game.x86_64')).toBe('Game');
    expect(getExecutableStem('/games/RPG/Game.x86')).toBe('Game');
    expect(getExecutableStem('/games/RPG/Game.AppImage')).toBe('Game');
    expect(getExecutableStem('/games/RPG/Game.sh')).toBe('Game');
    expect(getExecutableStem('/Applications/Game.app')).toBe('Game');
    expect(getExecutableStem('')).toBe('');
  });
});

describe('product codes, Unicode normalization, and signatures', () => {
  it('matches RJ, VJ, BJ, RE, underscore-delimited codes, and bare 6-8 digit IDs', () => {
    expect(DLSITE_PRODUCT_CODE_RE.exec('Game VJ012345')?.[0]).toBe('VJ012345');
    expect(DLSITE_PRODUCT_CODE_RE.exec('Game BJ012345')?.[0]).toBe('BJ012345');
    expect(DLSITE_PRODUCT_CODE_RE.exec('Game RE012345')?.[0]).toBe('RE012345');
    expect(DLSITE_PRODUCT_CODE_RE.exec('RY-RJ01415588_V1.0.11_EN')?.[0]).toBe('RJ01415588');
    expect(DLSITE_PRODUCT_CODE_RE.exec('Archive 12345678 build')?.[0]).toBe('12345678');

    expect(
      buildContinuitySignature({ folderName: 'Game [VJ012345]', exePath: '/g/Game.exe' })
    ).toBe('id:VJ012345');
    expect(
      buildContinuitySignature({ folderName: 'Game [BJ012345]', exePath: '/g/Game.exe' })
    ).toBe('id:BJ012345');
    expect(
      buildContinuitySignature({ folderName: 'Game [RE012345]', exePath: '/g/Game.exe' })
    ).toBe('id:RE012345');
    expect(
      buildContinuitySignature({ folderName: 'RY-RJ01415588_V1.0.11_EN', exePath: '/g/Game.exe' })
    ).toBe('id:RJ01415588');
    expect(
      buildContinuitySignature({ folderName: 'Title 987654', exePath: '/g/Game.exe' })
    ).toBe('id:987654');

    expect(
      buildDuplicateSignature({ name: 'Game [VJ012345]', exePath: '/g/Game.exe' })
    ).toBe('id:VJ012345');
    expect(
      buildDuplicateSignature({ name: 'Game [BJ012345]', exePath: '/g/Game.exe' })
    ).toBe('id:BJ012345');
    expect(
      buildDuplicateSignature({ name: 'Game [RE012345]', exePath: '/g/Game.exe' })
    ).toBe('id:RE012345');
    expect(
      buildDuplicateSignature({ name: 'RY-RJ01415588_V1.0.11_EN', exePath: '/g/Game.exe' })
    ).toBe('id:RJ01415588');
    expect(
      buildDuplicateSignature({ name: 'Title 987654', exePath: '/g/Game.exe' })
    ).toBe('id:987654');
  });

  it('produces deterministic folder:/name: signatures for pure CJK titles', () => {
    expect(
      buildContinuitySignature({ folderName: '魔法', exePath: '/g/ゲーム.exe' })
    ).toBe('folder:魔法|exe:ゲーム');
    expect(
      buildDuplicateSignature({ name: '魔法', exePath: '/g/ゲーム.exe' })
    ).toBe('name:魔法|exe:ゲーム');
  });

  it('produces identical outputs for NFC and NFD kana/dakuten pairs', () => {
    const nfcTitle = '\u30ac\u30fc\u30e0';
    const nfdTitle = '\u30ab\u3099\u30fc\u30e0';
    const nfcExe = '/games/\u30ac\u30fc\u30e0.exe';
    const nfdExe = '/games/\u30ab\u3099\u30fc\u30e0.exe';

    expect(normalizeComparableText(nfcTitle)).toBe(normalizeComparableText(nfdTitle));
    expect(
      buildContinuitySignature({ folderName: nfcTitle, exePath: nfcExe })
    ).toBe(
      buildContinuitySignature({ folderName: nfdTitle, exePath: nfdExe })
    );
    expect(
      buildDuplicateSignature({ name: nfcTitle, exePath: nfcExe })
    ).toBe(
      buildDuplicateSignature({ name: nfdTitle, exePath: nfdExe })
    );
  });

  it('strips underscore-/hyphen-delimited product codes with consecutive-call idempotency', () => {
    const samples = [
      'RY-RJ01415588_V1.0.11_EN',
      'Foo_VJ012345-Remaster',
      'Bar-BJ123456_Demo',
      'Baz_RE654321-EN',
    ];
    for (const sample of samples) {
      const first = normalizeComparableText(sample);
      const second = normalizeComparableText(sample);
      expect(second).toBe(first);
      expect(first).not.toMatch(/(?:rj|vj|bj|re)\d{6,8}/i);
      expect(DLSITE_PRODUCT_CODE_GLOBAL_RE.lastIndex).toBe(0);
    }
    expect(normalizeComparableText('RY-RJ01415588_V1.0.11_EN')).toBe('ry v1 0 11 en');
    expect(normalizeComparableText('RY-RJ01415588 v1.0.11 EN')).toBe('ry');
  });

  it('preserves Linux ext4 case-sensitive roots in annotateGamesForDisplay and subsumption', () => {
    expect(isSubsumedBy('/games/MyTitle', '/Games', 'linux')).toBe(false);
    expect(isSubsumedBy('/Games/MyTitle', '/Games', 'linux')).toBe(true);

    const games: AnnotatableGameRecord[] = [
      {
        gameKey: 'Upper',
        folderPath: '/Games/Upper',
        relativePath: 'Upper',
      },
      {
        gameKey: 'Lower',
        folderPath: '/games/Lower',
        relativePath: 'Lower',
      },
    ];

    const annotated = annotateGamesForDisplay(
      games,
      ['/Games', '/games'],
      LOCATION_DISPLAY_MODES.FULL,
      'linux'
    );
    expect(annotated[0].fullLocationLabel).toBe('Games/Upper');
    expect(annotated[1].fullLocationLabel).toBe('games/Lower');
  });
});
