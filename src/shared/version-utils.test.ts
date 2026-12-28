import { describe, expect, it } from 'vitest';
import { compareNumericVersions, compareSemver, type VersionValue } from './version-utils';

describe('compareSemver', () => {
  it.each<[string, string, number]>([
    // 5 baseline cases from packages/yume-addons/tests/manifest-parser.test.ts:119-123
    ['1.0.0-alpha', '1.0.0', -1],
    ['1.0.0-2', '1.0.0-10', -1],
    ['1.0.0-1', '1.0.0-alpha', -1],
    ['1.0.0+build.1', '1.0.0+build.2', 0],
    ['2.0.0', '1.9.9', 1],

    // Additional SemVer 2.0.0 §11.4 prerelease & build metadata cases
    ['1.0.0-alpha', '1.0.0-alpha.1', -1],
    ['1.0.0-alpha.1', '1.0.0-alpha', 1],
    ['1.0.0-alpha.1', '1.0.0-alpha.beta', -1],
    ['1.0.0-beta', '1.0.0-alpha', 1],
    ['1.0.0', '1.0.0-alpha', 1],
    ['1.0.0-10', '1.0.0-2', 1],
    ['1.0.0-alpha', '1.0.0-1', 1],
    ['1.0.0+sha-1', '1.0.0', 0],
    ['1.0.0+sha-1', '1.0.0-alpha', 1],
    ['1.0.0-alpha.1+sha-1', '1.0.0-alpha.1+build.9', 0],

    // Leading v/V, whitespace trimming, and 2-part versions
    ['v1.2', '1.10', -1],
    ['V1.2.0', '1.2', 0],
    ['  v2.0.0-rc.1  ', '2.0.0-rc.2', -1],

    // Malformed non-throwing localeCompare fallback
    ['invalid-a', 'invalid-b', -1],
    ['invalid-b', 'invalid-a', 1],
    ['1..2', '1..2', 0],
    ['1.2.', '1.3.', -1],
  ])('compareSemver(%j, %j) === %d', (a, b, expected) => {
    const result = compareSemver(a, b);
    expect(Math.sign(result)).toBe(expected);
    if (expected === 0) {
      expect(result).toBe(0);
    }
  });

  it('does not throw on malformed version inputs', () => {
    expect(() => compareSemver('1..2', '1.2.0')).not.toThrow();
    expect(() => compareSemver('1.2.', '1.2.0')).not.toThrow();
    expect(() => compareSemver('invalid-a', 'invalid-b')).not.toThrow();
    expect(() => compareSemver('1.0.0-', '1.0.0')).not.toThrow();
  });
});

describe('compareNumericVersions', () => {
  it.each<[VersionValue, VersionValue, number]>([
    ['1.0.0', '1.0.0', 0],
    ['1.2', '1.10', -8],
    ['2.0.0', '1.9.9', 1],
    ['1.2.3.4', '1.2.3', 4],
    [null, undefined, 0],
    ['1.0', '0', 1],
    [2, '1.9', 1],
  ])('compareNumericVersions(%j, %j) === %d', (left, right, expected) => {
    expect(compareNumericVersions(left, right)).toBe(expected);
  });
});
