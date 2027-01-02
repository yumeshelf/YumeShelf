import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePath,
  joinPaths,
  dirName,
  getExeStem,
  normalizeForSearch,
  normalizeUnicodeExact,
  sanitizePathComponent,
  isStrictlyContained,
} from '../dist/index.js';

describe('path-utils normalization, UNC preservation, and containment', () => {
  describe('normalizeForSearch and normalizeUnicodeExact', () => {
    const asciiCases = [
      { input: 'Novel', expected: 'novel' },
      { input: 'Seven', expected: 'seven' },
      { input: 'Love', expected: 'love' },
      { input: 'My_Game-Title.v2', expected: 'mygametitlev2' },
      { input: '', expected: '' },
      { input: null, expected: '' },
      { input: undefined, expected: '' },
    ];

    for (const tc of asciiCases) {
      it(`normalizeForSearch(${JSON.stringify(tc.input)}) === ${JSON.stringify(tc.expected)}`, () => {
        assert.equal(normalizeForSearch(tc.input), tc.expected);
      });
    }

    const unicodeCases = [
      { input: '喫茶グリンド EN', expected: '喫茶グリンドen' },
      { input: 'Café_Noir-01', expected: 'cafénoir01' },
      { input: 'e\u0301clair', expected: 'éclair' },
      { input: '', expected: '' },
      { input: null, expected: '' },
      { input: undefined, expected: '' },
    ];

    for (const tc of unicodeCases) {
      it(`normalizeUnicodeExact(${JSON.stringify(tc.input)}) === ${JSON.stringify(tc.expected)}`, () => {
        assert.equal(normalizeUnicodeExact(tc.input), tc.expected);
      });
    }
  });

  describe('getExeStem version stripping', () => {
    const stemCases = [
      { exe: 'C:/Games/kissa_grind_1.0.2.exe', expected: 'kissa_grind' },
      { exe: 'C:/Games/MyGame_v2.1.exe', expected: 'MyGame' },
      { exe: 'C:/Games/MyGame-1.0.exe', expected: 'MyGame' },
      { exe: 'C:/Games/MyGame 1.0.2.exe', expected: 'MyGame' },
      { exe: 'C:/Games/MyGame.1.0.2.exe', expected: 'MyGame' },
      { exe: 'C:/Games/2048.exe', expected: '2048' },
      { exe: 'C:/Games/2048_1.0.0.exe', expected: '2048' },
      { exe: 'C:/Games/1984_remastered.exe', expected: '1984_remastered' },
      { exe: 'C:/Games/kissa_grind_1.0.2_en.exe', expected: 'kissa_grind_en' },
    ];

    for (const tc of stemCases) {
      it(`getExeStem(${JSON.stringify(tc.exe)}) === ${JSON.stringify(tc.expected)}`, () => {
        assert.equal(getExeStem(tc.exe), tc.expected);
      });
    }
  });

  describe('UNC path preservation in normalizePath, joinPaths, and dirName', () => {
    it('preserves leading UNC // prefix and collapses repeated internal slashes', () => {
      assert.equal(normalizePath('\\\\server\\share\\AppData'), '//server/share/AppData');
      assert.equal(normalizePath('\\\\server\\share\\\\AppData\\'), '//server/share/AppData');
      assert.equal(normalizePath('///posix/path'), '/posix/path');
      assert.equal(normalizePath('//server'), '//server');
      assert.equal(normalizePath('//'), '//');
    });

    it('guards degenerate UNC roots in joinPaths and dirName', () => {
      assert.equal(joinPaths('//', 'server', 'share', 'AppData'), '//server/share/AppData');
      assert.equal(joinPaths('//', '/server'), '//server');
      assert.equal(joinPaths('//server/share', 'AppData'), '//server/share/AppData');
      assert.equal(dirName('\\\\server'), '//server');
      assert.equal(dirName('//'), '//');
      assert.equal(dirName('\\\\server\\share\\AppData'), '//server/share');
    });
  });

  describe('sanitizePathComponent adversarial inputs', () => {
    const cases = [
      { input: '.', expected: '' },
      { input: '..', expected: '' },
      { input: '...', expected: '' },
      { input: '../.', expected: '' },
      { input: './', expected: '' },
      { input: '.:.', expected: '' },
      { input: '\x01foo', expected: 'foo' },
      { input: '%00bar', expected: 'bar' },
      { input: 'foo:bar', expected: 'foobar' },
      { input: 'a/b\\c:d', expected: 'abcd' },
      { input: '  ...  ', expected: '' },
      { input: 'Valid_Game 01', expected: 'Valid_Game 01' },
    ];

    for (const tc of cases) {
      it(`sanitizePathComponent(${JSON.stringify(tc.input)}) === ${JSON.stringify(tc.expected)}`, () => {
        assert.equal(sanitizePathComponent(tc.input), tc.expected);
      });
    }
  });

  describe('isStrictlyContained hardening', () => {
    const cases = [
      {
        label: 'allows UNC child inside UNC base',
        resolved: '\\\\server\\share\\AppData\\Game',
        base: '//server/share/AppData',
        expected: true,
      },
      {
        label: 'rejects POSIX path against UNC base collision',
        resolved: '/server/share/AppData/Game',
        base: '//server/share/AppData',
        expected: false,
      },
      {
        label: 'rejects UNC path against POSIX / root',
        resolved: '//server/share',
        base: '/',
        expected: false,
      },
      {
        label: 'rejects UNC self-equality',
        resolved: '//server/share/AppData',
        base: '//server/share/AppData',
        expected: false,
      },
      {
        label: 'rejects Windows device namespace //./ on resolved',
        resolved: '//./C:/Users/alice/Game',
        base: '//./C:/Users/alice',
        expected: false,
      },
      {
        label: 'rejects Windows device namespace //?/ on resolved',
        resolved: '//?/C:/Users/alice/Game',
        base: 'C:/Users/alice',
        expected: false,
      },
      {
        label: 'rejects Windows device namespace //?/ on base',
        resolved: '//?/C:/Users/alice/Game',
        base: '//?/C:/Users/alice',
        expected: false,
      },
      {
        label: 'rejects trailing single-dot segment',
        resolved: 'C:/Users/alice/AppData/Roaming/.',
        base: 'C:/Users/alice/AppData/Roaming',
        expected: false,
      },
      {
        label: 'rejects dot-dot-dot-slash-dot-slash segment',
        resolved: 'C:/Users/alice/AppData/Roaming/..././',
        base: 'C:/Users/alice/AppData/Roaming',
        expected: false,
      },
      {
        label: 'rejects dot-dot segment inside baseDir',
        resolved: '/tmp/a/b',
        base: '/tmp/x/../a',
        expected: false,
      },
      {
        label: 'rejects single-dot segment inside baseDir',
        resolved: '/tmp/a/b',
        base: '/tmp/./a',
        expected: false,
      },
      {
        label: 'allows valid segment containing double dots',
        resolved: '/tmp/a/foo..bar',
        base: '/tmp/a',
        expected: true,
      },
    ];

    for (const tc of cases) {
      it(tc.label, () => {
        assert.equal(isStrictlyContained(tc.resolved, tc.base), tc.expected);
      });
    }
  });
});
