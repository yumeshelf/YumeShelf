import { describe, expect, it } from 'vitest';
import {
  DANGEROUS_RECORD_KEYS,
  isPlainObject,
  isSafeRecordKey,
  isStrictPlainObject,
  isValidFileName,
  isValidGameKey,
  isValidSafeNonEmptyKey,
} from './ingress-guards';

describe('ingress-guards', () => {
  it('re-exports object-guards helpers from shared/object-guards', () => {
    expect(DANGEROUS_RECORD_KEYS.has('__proto__')).toBe(true);
    expect(DANGEROUS_RECORD_KEYS.has('constructor')).toBe(true);
    expect(DANGEROUS_RECORD_KEYS.has('prototype')).toBe(true);
    expect(isSafeRecordKey('game-1')).toBe(true);
    expect(isSafeRecordKey('__proto__')).toBe(false);
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject(null)).toBe(false);
    expect(isPlainObject([])).toBe(false);
  });

  describe('isStrictPlainObject', () => {
    it('accepts Object.prototype and null-prototype objects', () => {
      expect(isStrictPlainObject({ a: 1 })).toBe(true);
      expect(isStrictPlainObject(Object.create(null))).toBe(true);
    });

    it('rejects primitives, arrays, and non-plain prototype instances', () => {
      class Custom {
        value = 1;
      }
      expect(isStrictPlainObject(null)).toBe(false);
      expect(isStrictPlainObject(undefined)).toBe(false);
      expect(isStrictPlainObject('str')).toBe(false);
      expect(isStrictPlainObject([])).toBe(false);
      expect(isStrictPlainObject(new Date())).toBe(false);
      expect(isStrictPlainObject(new Map())).toBe(false);
      expect(isStrictPlainObject(new Custom())).toBe(false);
      expect(isStrictPlainObject(Object.create({ inherited: true }))).toBe(false);
    });
  });

  describe('isValidSafeNonEmptyKey', () => {
    it('accepts non-empty safe keys and rejects blank or prototype keys', () => {
      expect(isValidSafeNonEmptyKey('addon-1')).toBe(true);
      expect(isValidSafeNonEmptyKey('a/b')).toBe(true);
      expect(isValidSafeNonEmptyKey('')).toBe(false);
      expect(isValidSafeNonEmptyKey('   ')).toBe(false);
      expect(isValidSafeNonEmptyKey('__proto__')).toBe(false);
      expect(isValidSafeNonEmptyKey('  constructor  ')).toBe(false);
      expect(isValidSafeNonEmptyKey('prototype')).toBe(false);
      expect(isValidSafeNonEmptyKey(123)).toBe(false);
    });
  });

  describe('isValidGameKey', () => {
    it('accepts simple and nested safe game keys', () => {
      expect(isValidGameKey('game-1')).toBe(true);
      expect(isValidGameKey('series/game-1')).toBe(true);
      expect(isValidGameKey('folder / game')).toBe(true);
    });

    it('rejects traversal, backslashes, control chars, edge slashes, and prototype segments', () => {
      expect(isValidGameKey('')).toBe(false);
      expect(isValidGameKey('   ')).toBe(false);
      expect(isValidGameKey('/leading')).toBe(false);
      expect(isValidGameKey('trailing/')).toBe(false);
      expect(isValidGameKey('a//b')).toBe(false);
      expect(isValidGameKey('a\\b')).toBe(false);
      expect(isValidGameKey('a\0b')).toBe(false);
      expect(isValidGameKey('a\nb')).toBe(false);
      expect(isValidGameKey('..')).toBe(false);
      expect(isValidGameKey('a/../b')).toBe(false);
      expect(isValidGameKey('a/ . /b')).toBe(false);
      expect(isValidGameKey('a/ .. /b')).toBe(false);
      expect(isValidGameKey('a/__proto__/b')).toBe(false);
      expect(isValidGameKey('constructor')).toBe(false);
      expect(isValidGameKey('a/prototype')).toBe(false);
      expect(isValidGameKey(null)).toBe(false);
    });
  });

  describe('isValidFileName', () => {
    it('accepts safe filenames', () => {
      expect(isValidFileName('save01.json')).toBe(true);
      expect(isValidFileName('SaveFile.es3')).toBe(true);
    });

    it('rejects Windows reserved names, separators, trailing dots/spaces, control chars, and prototype keys', () => {
      expect(isValidFileName('')).toBe(false);
      expect(isValidFileName('__proto__')).toBe(false);
      expect(isValidFileName('CON')).toBe(false);
      expect(isValidFileName('nul.txt')).toBe(false);
      expect(isValidFileName('COM1')).toBe(false);
      expect(isValidFileName('lpt9.dat')).toBe(false);
      expect(isValidFileName('dir/file.sav')).toBe(false);
      expect(isValidFileName('dir\\file.sav')).toBe(false);
      expect(isValidFileName('file.')).toBe(false);
      expect(isValidFileName('file ')).toBe(false);
      expect(isValidFileName('bad:name')).toBe(false);
      expect(isValidFileName('bad\x00name')).toBe(false);
      expect(isValidFileName(42)).toBe(false);
    });
  });
});
