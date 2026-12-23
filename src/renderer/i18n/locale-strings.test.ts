import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  formatLanguageLabel,
  resetLocaleCacheForTests,
  resolveStringsFromState,
  sortLanguageOptions,
} from './locale-strings';

describe('locale-strings & 4-language pack schema parity', () => {
  afterEach(() => {
    resetLocaleCacheForTests();
  });

  it('maintains 100% key parity across en, ja, zh, vi, and en.sample language packs', () => {
    const repoRoot = path.resolve(__dirname, '../../..');
    const packPaths: Record<string, string> = {
      en: path.join(repoRoot, 'src/locales/builtins/en.json'),
      ja: path.join(repoRoot, 'src/locales/builtins/ja.json'),
      zh: path.join(repoRoot, 'src/locales/builtins/zh.json'),
      vi: path.join(repoRoot, 'language-packs/packs/vi.json'),
      sample: path.join(repoRoot, 'language-packs/templates/en.sample.json'),
    };

    const keySets: Record<string, string[]> = {};
    for (const [code, filePath] of Object.entries(packPaths)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
        strings: Record<string, unknown>;
      };
      keySets[code] = Object.keys(parsed.strings).sort();
    }

    expect(keySets.ja).toEqual(keySets.en);
    expect(keySets.zh).toEqual(keySets.en);
    expect(keySets.vi).toEqual(keySets.en);
    expect(keySets.sample).toEqual(keySets.en);
  });

  it('resolves installed and built-in language pack strings from state.locales[code]', () => {
    const state = {
      builtIn: [{ code: 'en', nativeName: 'English', englishName: 'English' }],
      installed: [{ code: 'vi', nativeName: 'Tiếng Việt', englishName: 'Vietnamese' }],
      locales: {
        en: {
          title: 'YumeShelf',
          no_results: 'Nobody here but us chickens!',
          placeholders: ['What are you looking for, Dummy?'],
        },
        vi: {
          no_results: 'Ở đây chỉ có gà thôi, không thấy game nào hết!',
          placeholders: ['Đang tìm cái gì đó đồ ngốc?'],
        },
      },
    };

    const viStrings = resolveStringsFromState('vi', state);
    expect(viStrings.no_results).toBe('Ở đây chỉ có gà thôi, không thấy game nào hết!');
    expect(viStrings.placeholders).toEqual(['Đang tìm cái gì đó đồ ngốc?']);
    expect(viStrings.title).toBe('YumeShelf');
  });

  it('formats language labels as Native (English) and sorts built-ins before installed packs', () => {
    const sorted = sortLanguageOptions(
      [
        { code: 'zh', nativeName: '简体中文', englishName: 'Simplified Chinese' },
        { code: 'en', nativeName: 'English', englishName: 'English' },
        { code: 'ja', nativeName: '日本語', englishName: 'Japanese' },
      ],
      [{ code: 'vi', nativeName: 'Tiếng Việt', englishName: 'Vietnamese' }]
    );

    expect(sorted.map((item) => item.code)).toEqual(['en', 'ja', 'zh', 'vi']);
    expect(sorted[0].label).toBe('English');
    expect(sorted[1].label).toBe('日本語 (Japanese)');
    expect(sorted[3].label).toBe('Tiếng Việt (Vietnamese)');
    expect(formatLanguageLabel({ code: 'vi', nativeName: 'Tiếng Việt', englishName: 'Vietnamese' })).toBe(
      'Tiếng Việt (Vietnamese)'
    );
  });

  it('delegates alias, base-subtag, and NFC/NFD matching to @yumeshelf/i18n', () => {
    const nfcVi = 'vi'.normalize('NFC');
    const nfdLabel = 'Tie\u0302\u0301ng Vie\u0323\u0302t';
    const state = {
      builtIn: [{ code: 'en', nativeName: 'English', englishName: 'English' }],
      installed: [
        {
          code: nfcVi,
          aliases: ['vie', 'vn-VN'],
          nativeName: nfdLabel,
          englishName: 'Vietnamese',
        },
        {
          code: 'zh',
          aliases: ['zh-Hans'],
          nativeName: '简体中文',
          englishName: 'Simplified Chinese',
        },
      ],
      locales: {
        en: {
          title: 'YumeShelf',
          no_results: 'Default no results',
          placeholders: ['Default search'],
        },
        vi: {
          no_results: 'Không tìm thấy',
        },
        zh: {
          no_results: '没有结果',
        },
      },
    };

    expect(resolveStringsFromState('vi-VN', state).no_results).toBe('Không tìm thấy');
    expect(resolveStringsFromState('vie', state).no_results).toBe('Không tìm thấy');
    expect(resolveStringsFromState('vn_vn', state).no_results).toBe('Không tìm thấy');
    expect(resolveStringsFromState('zh_CN', state).no_results).toBe('没有结果');

    // NFC vs NFD input normalization via alias
    const nfdState = {
      builtIn: [{ code: 'en', nativeName: 'English', englishName: 'English' }],
      installed: [{ code: 'fr', aliases: ['é'.normalize('NFD')], nativeName: 'Français', englishName: 'French' }],
      locales: {
        en: { title: 'YumeShelf' },
        fr: { title: 'YumeShelf FR' },
      },
    };
    expect(resolveStringsFromState('é'.normalize('NFC'), nfdState).title).toBe('YumeShelf FR');
    expect(resolveStringsFromState('é'.normalize('NFD'), nfdState).title).toBe('YumeShelf FR');
  });

  it('preserves placeholders and no_results fallback guards when pack provides empty values', () => {
    const state = {
      builtIn: [{ code: 'en', nativeName: 'English', englishName: 'English' }],
      installed: [{ code: 'ja', nativeName: '日本語', englishName: 'Japanese' }],
      locales: {
        en: {
          title: 'YumeShelf',
          no_results: 'English fallback no results',
          placeholders: ['English fallback search'],
        },
        ja: {
          title: 'ユメシェルフ',
          no_results: '',
          placeholders: [],
        },
      },
    };

    const resolved = resolveStringsFromState('ja', state);
    expect(resolved.title).toBe('ユメシェルフ');
    expect(resolved.no_results).toBe('English fallback no results');
    expect(resolved.placeholders).toEqual(['English fallback search']);
  });

  it('prefers builtIn over installed .strings fallback and supports state.locales-only payloads', () => {
    const collisionState = {
      builtIn: [
        { code: 'en', strings: { title: 'EN Title' } },
        { code: 'ja', strings: { title: 'Built-in JA' } },
      ],
      installed: [{ code: 'ja', strings: { title: 'Installed JA' } }],
    };
    expect(resolveStringsFromState('ja', collisionState).title).toBe('Built-in JA');

    const localesOnlyState = {
      locales: {
        en: { title: 'EN Only', no_results: 'Nothing' },
        vi: { no_results: 'Trống' },
      },
    };
    const resolvedVi = resolveStringsFromState('vi-VN', localesOnlyState);
    expect(resolvedVi.title).toBe('EN Only');
    expect(resolvedVi.no_results).toBe('Trống');
  });

  it('handles adversarial, empty, and prototype-key inputs safely without throwing', () => {
    const state = {
      builtIn: [{ code: 'en', nativeName: 'English', englishName: 'English' }],
      installed: [
        { code: 'constructor', strings: { title: 'CONSTRUCTOR_PWN' } },
        { code: '__proto__', strings: { title: 'PROTO_PWN' } },
      ],
      locales: {
        en: { title: 'Safe EN Title', no_results: 'Safe EN Empty' },
      },
    };

    for (const input of ['', '   ', '../evil', '__proto__', 'constructor']) {
      const resolved = resolveStringsFromState(input, state);
      expect(resolved.title).toBe('Safe EN Title');
      expect(resolved.no_results).toBe('Safe EN Empty');
    }
    expect(resolveStringsFromState('ja', null).title).toBe('YumeShelf');
  });

  it('memoizes resolveStringsFromState per state reference and invalidates on state change or reset', () => {
    const state1 = {
      builtIn: [{ code: 'en', nativeName: 'English', englishName: 'English' }],
      installed: [{ code: 'vi', nativeName: 'Tiếng Việt', englishName: 'Vietnamese' }],
      locales: {
        en: { title: 'YumeShelf' },
        vi: { title: 'YumeShelf VI' },
      },
    };
    const first = resolveStringsFromState('vi-VN', state1);
    const second = resolveStringsFromState('vi-VN', state1);
    expect(first).toBe(second);

    const state2 = {
      ...state1,
      locales: {
        en: { title: 'YumeShelf' },
        vi: { title: 'YumeShelf VI 2' },
      },
    };
    const third = resolveStringsFromState('vi-VN', state2);
    expect(third).not.toBe(first);
    expect(third.title).toBe('YumeShelf VI 2');

    resetLocaleCacheForTests();
    const afterReset = resolveStringsFromState('vi-VN', state1);
    expect(afterReset).not.toBe(first);
    expect(afterReset.title).toBe('YumeShelf VI');
  });
});
