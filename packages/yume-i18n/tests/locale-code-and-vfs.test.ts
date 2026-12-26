import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import type { PathLike } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import * as util from 'node:util';
import {
  I18nError,
  InMemoryI18nFileSystem,
  MAX_LANGUAGE_CODE_LENGTH,
  MAX_NORMALIZED_LOCALE_DISPLAY_LENGTH,
  matchLocaleCandidate,
  mergeLocaleStrings,
  normalizeLanguageCode,
  parseLanguageCode,
  resolveLocaleStringsFromState,
} from '../src/index.ts';
import type { LanguageCode, LocaleStateInput } from '../src/index.ts';
import { NodeI18nFileSystem } from '../src/node.ts';
import type { NodeI18nFsOps } from '../src/node.ts';

function makeErrno(code: string, message?: string): NodeJS.ErrnoException {
  const err = new Error(message ?? code) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function createDeferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('I18nError', () => {
  it('serializes structured fields and redacts raw cause/stack in JSON and util.inspect', () => {
    const err = new I18nError('NETWORK_ERROR', 'Unable to fetch language manifest.', {
      cause: new Error('connect failed /home/alice/secret'),
      offline: true,
    });

    const jsonText = JSON.stringify(err);
    assert.equal(jsonText.includes('alice'), false);
    assert.deepEqual(JSON.parse(jsonText), {
      name: 'I18nError',
      code: 'NETWORK_ERROR',
      message: 'Unable to fetch language manifest.',
      offline: true,
    });

    const inspected = util.inspect(err);
    assert.equal(inspected.includes('alice'), false);
    assert.equal(inspected.includes('I18nError'), true);
    assert.equal(inspected.includes('NETWORK_ERROR'), true);
  });

  it('omits offline property when not provided', () => {
    const err = new I18nError('INVALID_LANGUAGE_CODE', 'Invalid language code.');
    assert.equal(Object.hasOwn(err.toJSON(), 'offline'), false);
  });
});

describe('parseLanguageCode & normalizeLanguageCode', () => {
  it('accepts valid language codes including a 64-char code and normalizes underscore/case', () => {
    const valid64 = `${'a'.repeat(8)}-${'b'.repeat(12)}-${'c'.repeat(12)}-${'d'.repeat(12)}-${'e'.repeat(12)}-${'f'.repeat(3)}`;
    assert.equal(valid64.length, MAX_LANGUAGE_CODE_LENGTH);

    assert.equal(parseLanguageCode('en'), 'en');
    assert.equal(parseLanguageCode('ja'), 'ja');
    assert.equal(parseLanguageCode('zh-cn'), 'zh-cn');
    assert.equal(parseLanguageCode('pt-br'), 'pt-br');
    assert.equal(parseLanguageCode('zh_TW'), 'zh-tw');
    assert.equal(parseLanguageCode('  EN_US  '), 'en-us');
    assert.equal(parseLanguageCode(valid64), valid64);

    // Compile-time check: unbranded string must not be assignable to LanguageCode
    const raw: string = 'en';
    // @ts-expect-error unbranded string is not assignable to LanguageCode
    const branded: LanguageCode = raw;
    assert.equal(branded, 'en');
  });

  it('rejects traversal, prototype keys, reserved Windows names, non-strings, and >64 chars without echoing input', () => {
    const invalidInputs: readonly unknown[] = [
      '../secret',
      '/home/alice/evil',
      'en/../../x',
      'en\0',
      '__proto__',
      'constructor',
      'prototype',
      '',
      '   ',
      null,
      undefined,
      123,
      'a'.repeat(65),
      'con',
      ' CON ',
      'NUL',
      'prn',
      'aux',
      'Com9',
      'Lpt9',
    ];

    for (const input of invalidInputs) {
      assert.throws(
        () => parseLanguageCode(input),
        (err: unknown) => {
          assert.ok(err instanceof I18nError);
          assert.equal(err.code, 'INVALID_LANGUAGE_CODE');
          assert.equal(err.message.includes('secret'), false);
          assert.equal(err.message.includes('alice'), false);
          return true;
        },
        `Expected parseLanguageCode(${String(input)}) to throw INVALID_LANGUAGE_CODE`
      );
    }
  });

  it('normalizeLanguageCode honors MAX_NORMALIZED_LOCALE_DISPLAY_LENGTH without throwing', () => {
    const len256 = ` ${'A'.repeat(254)} `;
    assert.equal(len256.length, MAX_NORMALIZED_LOCALE_DISPLAY_LENGTH);
    assert.equal(normalizeLanguageCode(len256), 'a'.repeat(254));

    const len257 = 'a'.repeat(257);
    assert.equal(normalizeLanguageCode(len257), '');
    assert.equal(normalizeLanguageCode(null as unknown as string), '');
    assert.equal(normalizeLanguageCode(123 as unknown as string), '');
  });
});

describe('matchLocaleCandidate', () => {
  const candidates = [
    { code: 'en', aliases: ['english', 'en_US'] },
    { code: 'ja', aliases: ['japanese', 'jp'] },
    { code: 'vi', aliases: ['tiếng việt', 'vietnamese'] },
    { code: 'zh', aliases: ['simplified chinese', 'zh_CN'] },
  ] as const;

  it('matches NFC/NFD aliases, underscore codes, and base-subtag fallback', () => {
    const nfc = 'tiếng việt'.normalize('NFC');
    const nfd = 'tiếng việt'.normalize('NFD');
    assert.equal(matchLocaleCandidate(candidates, nfc)?.code, 'vi');
    assert.equal(matchLocaleCandidate(candidates, nfd)?.code, 'vi');
    assert.equal(matchLocaleCandidate(candidates, 'vietnamese')?.code, 'vi');
    assert.equal(matchLocaleCandidate(candidates, 'simplified chinese')?.code, 'zh');
    assert.equal(matchLocaleCandidate(candidates, 'zh_CN')?.code, 'zh');
    assert.equal(matchLocaleCandidate(candidates, 'ja-JP')?.code, 'ja');
  });

  it('returns null without throwing on empty, whitespace, and adversarial inputs', () => {
    assert.equal(matchLocaleCandidate(candidates, ''), null);
    assert.equal(matchLocaleCandidate(candidates, '   '), null);
    assert.equal(matchLocaleCandidate(candidates, '../evil'), null);
    assert.equal(matchLocaleCandidate(candidates, '__proto__'), null);
  });
});

describe('mergeLocaleStrings', () => {
  it('strips prototype keys and replaces arrays atomically', () => {
    const malicious = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":"bad","prototype":"bad","items":["x"],"title":"New"}'
    ) as Record<string, unknown>;
    const result = mergeLocaleStrings(
      { title: 'Old', items: ['a', 'b', 'c'] },
      malicious
    );

    assert.equal(result.title, 'New');
    assert.deepEqual(result.items, ['x']);
    assert.equal(Object.hasOwn(result, '__proto__'), false);
    assert.equal(Object.hasOwn(result, 'constructor'), false);
    assert.equal(Object.hasOwn(result, 'prototype'), false);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });

  it('handles variadic accumulator precedence and omits absent placeholders/no_results keys', () => {
    // (a) Absent optional keys are never materialized
    const a = mergeLocaleStrings({ title: 'A' }, { settings: 'B' }, undefined);
    assert.deepEqual(a, { title: 'A', settings: 'B' });
    assert.equal(Object.hasOwn(a, 'placeholders'), false);
    assert.equal(Object.hasOwn(a, 'no_results'), false);

    // (b) Non-empty override wins and subsequent empty override leaves accumulator intact
    const b = mergeLocaleStrings(
      { title: 'A', placeholders: ['base'], no_results: 'Base' },
      { placeholders: ['p1'], no_results: 'P1' },
      { placeholders: [], no_results: '' }
    );
    assert.deepEqual(b, { title: 'A', placeholders: ['p1'], no_results: 'P1' });

    // (c) Empty override with absent base keys omits both keys
    const c = mergeLocaleStrings({ title: 'A' }, { placeholders: [], no_results: '' });
    assert.deepEqual(c, { title: 'A' });
    assert.equal(Object.hasOwn(c, 'placeholders'), false);
    assert.equal(Object.hasOwn(c, 'no_results'), false);
  });
});

describe('resolveLocaleStringsFromState', () => {
  it('resolves built-in packs, installed packs, regional subtags, and per-key English fallback', () => {
    const state: LocaleStateInput = {
      builtIn: [
        { code: 'en', strings: { title: 'Built-in EN', body: 'EN Body' } },
        { code: 'ja', aliases: ['japanese'], strings: { title: '日本語タイトル' } },
      ],
      installed: [
        { code: 'vi', aliases: ['tieng viet'] },
        { code: 'ja', strings: { title: 'Installed JA should lose to built-in' } },
      ],
      locales: {
        en: { title: 'State EN', body: 'State EN Body', shared: 'From State EN' },
        vi: { title: 'Tiếng Việt' },
      },
    };

    const jaStrings = resolveLocaleStringsFromState(state, 'ja-JP', {
      title: 'Default Title',
      body: 'Default Body',
      onlyDefault: 'Fallback',
    });
    assert.equal(jaStrings.title, '日本語タイトル');
    assert.equal(jaStrings.body, 'State EN Body');
    assert.equal(jaStrings.shared, 'From State EN');
    assert.equal(jaStrings.onlyDefault, 'Fallback');

    const viStrings = resolveLocaleStringsFromState(state, 'tieng viet', {
      title: 'Default Title',
      body: 'Default Body',
    });
    assert.equal(viStrings.title, 'Tiếng Việt');
    assert.equal(viStrings.body, 'State EN Body');

    const enStrings = resolveLocaleStringsFromState(state, 'en', {
      title: 'Default Title',
      body: 'Default Body',
      onlyDefault: 'Fallback',
    });
    assert.equal(enStrings.title, 'State EN');
    assert.equal(enStrings.onlyDefault, 'Fallback');
  });

  it('rejects prototype-pollution keys and handles null/undefined state safely', () => {
    const state: LocaleStateInput = {
      builtIn: [{ code: 'en', strings: { title: 'Safe EN' } }],
      installed: [
        { code: '__proto__', strings: { title: 'PWNED_PROTO' } },
        { code: 'constructor', strings: { title: 'PWNED_CTOR' } },
      ],
      locales: JSON.parse(
        '{"__proto__":{"polluted":true},"en":{"title":"Safe State EN"}}'
      ) as Record<string, unknown>,
    };

    const protoResult = resolveLocaleStringsFromState(state, '__proto__', { title: 'Base' });
    assert.equal(protoResult.title, 'Safe State EN');
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(Object.hasOwn(protoResult, '__proto__'), false);

    const ctorResult = resolveLocaleStringsFromState(state, 'constructor', { title: 'Base' });
    assert.equal(ctorResult.title, 'Safe State EN');

    const nullStateResult = resolveLocaleStringsFromState(null, 'ja-JP', {
      title: 'Fallback Title',
      body: 'Fallback Body',
    });
    assert.deepEqual(nullStateResult, {
      title: 'Fallback Title',
      body: 'Fallback Body',
    });
  });

  it('supports locales-only state and alias matching', () => {
    const state: LocaleStateInput = {
      locales: {
        en: { title: 'EN', body: 'EN Body' },
        zh: { title: 'ZH' },
      },
    };
    const zhStrings = resolveLocaleStringsFromState(state, 'zh_CN', {
      title: 'Default',
      body: 'Default Body',
    });
    assert.equal(zhStrings.title, 'ZH');
    assert.equal(zhStrings.body, 'EN Body');
  });
});

describe('InMemoryI18nFileSystem', () => {
  it('clones Uint8Array on both writeFileAtomic and readFileBytes', async () => {
    const vfs = new InMemoryI18nFileSystem();
    const input = new Uint8Array([1, 2, 3, 4]);
    await vfs.writeFileAtomic('/locales/ja.bin', input, { rootDir: '/locales' });

    // Mutate caller input after write
    input[0] = 99;
    const firstRead = await vfs.readFileBytes('/locales/ja.bin');
    assert.deepEqual(Array.from(firstRead), [1, 2, 3, 4]);

    // Mutate returned buffer
    firstRead[1] = 88;
    const secondRead = await vfs.readFileBytes('/locales/ja.bin');
    assert.deepEqual(Array.from(secondRead), [1, 2, 3, 4]);
  });

  it('rejects immediately when options.signal is already aborted', async () => {
    const vfs = new InMemoryI18nFileSystem();
    const controller = new AbortController();
    const reason = new Error('pre-aborted');
    controller.abort(reason);

    await assert.rejects(
      () => vfs.writeFileAtomic('/locales/ja.json', '{}', { signal: controller.signal }),
      (err) => err === reason
    );
    assert.equal(await vfs.exists('/locales/ja.json'), false);
  });

  it('supports mkdir, readdir with isFile(), readFile, exists, and rootDir lexical containment', async () => {
    const vfs = new InMemoryI18nFileSystem();
    await vfs.mkdir('/locales/nested', { recursive: true });
    await vfs.writeFileAtomic('/locales/en.json', '{"hello":"hi"}', { rootDir: '/locales' });
    assert.equal(await vfs.exists('/locales/en.json'), true);
    assert.equal(await vfs.readFile('/locales/en.json'), '{"hello":"hi"}');

    const entries = await vfs.readdir('/locales');
    const byName = new Map(entries.map((e) => [e.name, e.isFile()]));
    assert.equal(byName.get('en.json'), true);
    assert.equal(byName.get('nested'), false);

    await assert.rejects(() =>
      vfs.writeFileAtomic('/locales/../escape.json', '{}', { rootDir: '/locales' })
    );
    await assert.rejects(() =>
      vfs.writeFileAtomic('/locales-evil/ja.json', '{}', { rootDir: '/locales' })
    );
  });
});

describe('NodeI18nFileSystem', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yume-i18n-vfs-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('reads directories with isFile() filtering, strings, bytes, and exists', async () => {
    const dir = path.join(tmpDir, 'locales');
    await fs.mkdir(path.join(dir, 'fake.json'), { recursive: true });
    await fs.writeFile(path.join(dir, 'ja.json'), '{"ok":true}', 'utf8');

    const vfs = new NodeI18nFileSystem();
    assert.equal(await vfs.exists(path.join(dir, 'ja.json')), true);
    assert.equal(await vfs.exists(path.join(dir, 'missing.json')), false);
    assert.equal(await vfs.readFile(path.join(dir, 'ja.json')), '{"ok":true}');
    const bytes = await vfs.readFileBytes(path.join(dir, 'ja.json'));
    assert.equal(new TextDecoder().decode(bytes), '{"ok":true}');

    const entries = await vfs.readdir(dir);
    const byName = new Map(entries.map((e) => [e.name, e.isFile()]));
    assert.equal(byName.get('ja.json'), true);
    assert.equal(byName.get('fake.json'), false);
  });

  describe('fresh-install rootDir creation and containment matrix', () => {
    it('(a) creates multi-level missing rootDir on fresh install', async () => {
      const rootDir = path.join(tmpDir, 'fresh-locales');
      const target = path.join(rootDir, 'sub', 'ja.json');
      const vfs = new NodeI18nFileSystem();

      await vfs.writeFileAtomic(target, '{}', { rootDir });
      assert.equal(await fs.readFile(target, 'utf8'), '{}');
    });

    it('(b) rejects raw ../escape and sibling-prefix escapes with mkdirCalls === 0', async () => {
      let mkdirCalls = 0;
      const vfs = new NodeI18nFileSystem({
        fsOps: {
          mkdir: (async (...args: Parameters<typeof fs.mkdir>) => {
            mkdirCalls++;
            return fs.mkdir(...args);
          }) as NodeI18nFsOps['mkdir'],
        },
      });
      const rootDir = path.join(tmpDir, 'fresh-locales');

      await assert.rejects(() =>
        vfs.writeFileAtomic(path.join(rootDir, '../escape.json'), '{}', { rootDir })
      );
      await assert.rejects(() =>
        vfs.writeFileAtomic(`${rootDir}${path.sep}..${path.sep}escape.json`, '{}', { rootDir })
      );
      await assert.rejects(() =>
        vfs.writeFileAtomic(path.join(tmpDir, 'fresh-locales-evil', 'ja.json'), '{}', { rootDir })
      );
      assert.equal(mkdirCalls, 0);
    });

    it('(c) rejects Branch (a) symlink escape below existing rootDir with mkdirCalls === 0', async () => {
      const rootDir = path.join(tmpDir, 'fresh-locales');
      const outsideDir = path.join(tmpDir, 'outside');
      await fs.mkdir(rootDir, { recursive: true });
      await fs.mkdir(outsideDir, { recursive: true });
      const linkDir = path.join(rootDir, 'link');
      const target = path.join(linkDir, 'nested', 'ja.json');

      let mkdirCalls = 0;
      const vfs = new NodeI18nFileSystem({
        fsOps: {
          realpath: (async (p: PathLike) => {
            const pStr = path.resolve(String(p));
            if (pStr === path.resolve(rootDir)) return pStr;
            if (pStr === path.resolve(linkDir)) return path.resolve(outsideDir);
            throw makeErrno('ENOENT');
          }) as NodeI18nFsOps['realpath'],
          mkdir: (async (...args: Parameters<typeof fs.mkdir>) => {
            mkdirCalls++;
            return fs.mkdir(...args);
          }) as NodeI18nFsOps['mkdir'],
        },
      });

      await assert.rejects(() => vfs.writeFileAtomic(target, '{}', { rootDir }));
      assert.equal(mkdirCalls, 0);
    });

    it('(d) rejects dangling symlink with mkdirCalls === 0', async () => {
      const rootDir = path.join(tmpDir, 'fresh-locales');
      await fs.mkdir(rootDir, { recursive: true });
      const subDir = path.join(rootDir, 'sub');
      const target = path.join(subDir, 'ja.json');

      let mkdirCalls = 0;
      const vfs = new NodeI18nFileSystem({
        fsOps: {
          realpath: (async (p: PathLike) => {
            if (path.resolve(String(p)) === path.resolve(rootDir)) {
              return path.resolve(rootDir);
            }
            throw makeErrno('ENOENT');
          }) as NodeI18nFsOps['realpath'],
          lstat: (async (p: PathLike) => {
            if (path.resolve(String(p)) === path.resolve(subDir)) {
              return { isSymbolicLink: () => true };
            }
            throw makeErrno('ENOENT');
          }) as unknown as NodeI18nFsOps['lstat'],
          mkdir: (async (...args: Parameters<typeof fs.mkdir>) => {
            mkdirCalls++;
            return fs.mkdir(...args);
          }) as NodeI18nFsOps['mkdir'],
        },
      });

      await assert.rejects(() => vfs.writeFileAtomic(target, '{}', { rootDir }));
      assert.equal(mkdirCalls, 0);
    });

    it('(e) propagates non-ENOENT realpath failure (EACCES) without walking above rootDir', async () => {
      const rootDir = path.join(tmpDir, 'fresh-locales');
      const target = path.join(rootDir, 'sub', 'ja.json');
      const realpathCalls: string[] = [];
      let mkdirCalls = 0;

      const vfs = new NodeI18nFileSystem({
        fsOps: {
          realpath: (async (p: PathLike) => {
            const pStr = path.resolve(String(p));
            realpathCalls.push(pStr);
            if (pStr === path.resolve(rootDir)) {
              throw makeErrno('EACCES');
            }
            throw makeErrno('ENOENT');
          }) as NodeI18nFsOps['realpath'],
          mkdir: (async (...args: Parameters<typeof fs.mkdir>) => {
            mkdirCalls++;
            return fs.mkdir(...args);
          }) as NodeI18nFsOps['mkdir'],
        },
      });

      await assert.rejects(
        () => vfs.writeFileAtomic(target, '{}', { rootDir }),
        (err: unknown) => (err as NodeJS.ErrnoException)?.code === 'EACCES'
      );
      assert.deepEqual(realpathCalls, [path.resolve(rootDir)]);
      assert.equal(mkdirCalls, 0);
    });
  });

  describe('retryable lock rename and constructor clamping', () => {
    for (const lockCode of ['EBUSY', 'EPERM', 'EACCES'] as const) {
      it(`retries ${lockCode} using wx open and cleans up .tmp on terminal failure`, async () => {
        const target = path.join(tmpDir, `${lockCode.toLowerCase()}.json`);
        const openFlags: string[] = [];
        const sleepDelays: number[] = [];
        let renameAttempts = 0;

        const vfs = new NodeI18nFileSystem({
          initialBackoffMs: 10,
          jitterFn: () => 5,
          sleepFn: async (ms) => {
            sleepDelays.push(ms);
          },
          fsOps: {
            open: async (p, flags) => {
              openFlags.push(String(flags));
              return fs.open(p, flags);
            },
            lstat: (async () => {
              throw makeErrno('ENOENT');
            }) as unknown as NodeI18nFsOps['lstat'],
            rename: async (oldPath, newPath) => {
              renameAttempts++;
              if (renameAttempts === 1) {
                throw makeErrno(lockCode);
              }
              return fs.rename(oldPath, newPath);
            },
          },
        });

        await vfs.writeFileAtomic(target, '{"retry":true}');
        assert.deepEqual(openFlags, ['wx']);
        assert.deepEqual(sleepDelays, [15]);
        assert.equal(renameAttempts, 2);
        assert.equal(await fs.readFile(target, 'utf8'), '{"retry":true}');

        // Terminal failure unlinks sibling .tmp
        const failTarget = path.join(tmpDir, `fail-${lockCode.toLowerCase()}.json`);
        const unlinked: string[] = [];
        const failingVfs = new NodeI18nFileSystem({
          maxRetries: 2,
          initialBackoffMs: 10,
          jitterFn: () => 0,
          sleepFn: async () => {},
          fsOps: {
            lstat: (async () => {
              throw makeErrno('ENOENT');
            }) as unknown as NodeI18nFsOps['lstat'],
            rename: async () => {
              throw makeErrno(lockCode);
            },
            unlink: async (p) => {
              unlinked.push(String(p));
              return fs.unlink(p);
            },
          },
        });

        await assert.rejects(
          () => failingVfs.writeFileAtomic(failTarget, '{}'),
          (err: unknown) => (err as NodeJS.ErrnoException)?.code === lockCode
        );
        assert.equal(unlinked.length, 1);
        assert.equal(await fileExists(unlinked[0]), false);
      });
    }

    for (const maxRetries of [0, -1, Number.NaN]) {
      it(`clamps maxRetries=${String(maxRetries)} independently`, async () => {
        const okTarget = path.join(tmpDir, `ok-${String(maxRetries)}.json`);
        let okRenames = 0;
        const okVfs = new NodeI18nFileSystem({
          maxRetries,
          sleepFn: async () => {},
          fsOps: {
            rename: async (src, dst) => {
              okRenames++;
              return fs.rename(src, dst);
            },
          },
        });
        await okVfs.writeFileAtomic(okTarget, '{"ok":1}');
        assert.equal(okRenames, 1);
        assert.equal(await fs.readFile(okTarget, 'utf8'), '{"ok":1}');

        const retryTarget = path.join(tmpDir, `retry-${String(maxRetries)}.json`);
        let renames = 0;
        const sleeps: number[] = [];
        const retryVfs = new NodeI18nFileSystem({
          maxRetries,
          jitterFn: () => 0,
          sleepFn: async (ms) => {
            sleeps.push(ms);
          },
          fsOps: {
            rename: async (src, dst) => {
              renames++;
              if (renames === 1) {
                throw makeErrno('EBUSY');
              }
              return fs.rename(src, dst);
            },
          },
        });

        if (Number.isNaN(maxRetries)) {
          await retryVfs.writeFileAtomic(retryTarget, '{"ok":2}');
          assert.equal(renames, 2);
          assert.equal(sleeps.length, 1);
          assert.ok(sleeps[0] >= 1 && Number.isFinite(sleeps[0]));
          assert.equal(await fs.readFile(retryTarget, 'utf8'), '{"ok":2}');
        } else {
          await assert.rejects(
            () => retryVfs.writeFileAtomic(retryTarget, '{"ok":2}'),
            (err: unknown) => (err as NodeJS.ErrnoException)?.code === 'EBUSY'
          );
          assert.equal(renames, 1);
          assert.equal(sleeps.length, 0);
        }
      });
    }

    for (const [initialBackoffMs, expectedDelay] of [
      [0, 1],
      [-1, 1],
      [Number.NaN, 50],
    ] as const) {
      it(`clamps initialBackoffMs=${String(initialBackoffMs)} to ${expectedDelay}ms`, async () => {
        const target = path.join(tmpDir, `backoff-${String(initialBackoffMs)}.json`);
        const sleeps: number[] = [];
        let renames = 0;
        const vfs = new NodeI18nFileSystem({
          maxRetries: 2,
          initialBackoffMs,
          jitterFn: () => 0,
          sleepFn: async (ms) => {
            sleeps.push(ms);
          },
          fsOps: {
            rename: async (src, dst) => {
              renames++;
              if (renames === 1) {
                throw makeErrno('EBUSY');
              }
              return fs.rename(src, dst);
            },
          },
        });

        await vfs.writeFileAtomic(target, '{"backoff":true}');
        assert.deepEqual(sleeps, [expectedDelay]);
        assert.equal(await fs.readFile(target, 'utf8'), '{"backoff":true}');
      });
    }
  });

  describe('AbortSignal cancellation during retry backoff', () => {
    it('rejects verbatim with custom reason, unlinks .tmp, removes listener, and avoids unhandledRejection', async () => {
      const target = path.join(tmpDir, 'abort-custom.json');
      const controller = new AbortController();
      const customAbortReason = new Error('cancelled-by-caller');
      const sleepStarted = createDeferred<void>();
      const deferredSleep = createDeferred<void>();
      let tmpPath: string | undefined;
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown): void => {
        unhandled.push(reason);
      };
      process.on('unhandledRejection', onUnhandled);

      try {
        const vfs = new NodeI18nFileSystem({
          maxRetries: 3,
          initialBackoffMs: 100,
          jitterFn: () => 0,
          sleepFn: () => {
            sleepStarted.resolve();
            return deferredSleep.promise;
          },
          fsOps: {
            rename: async (src) => {
              tmpPath = String(src);
              throw makeErrno('EBUSY');
            },
          },
        });

        const pending = vfs.writeFileAtomic(target, '{}', { signal: controller.signal });
        await sleepStarted.promise;
        controller.abort(customAbortReason);
        // Reject the sleep promise after abort already won the race
        deferredSleep.reject(new Error('late-sleep-rejection'));

        await assert.rejects(
          () => pending,
          (err) => err === customAbortReason
        );
        await new Promise((res) => setImmediate(res));
        assert.equal(unhandled.length, 0);
        assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
        assert.ok(tmpPath !== undefined);
        assert.equal(await fileExists(tmpPath), false);
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }
    });

    it('cancels defaultSleep timer cleanly when initialBackoffMs is 60_000', async () => {
      const target = path.join(tmpDir, 'abort-default-sleep.json');
      const controller = new AbortController();
      const customAbortReason = new Error('cancel-default-sleep');
      let tmpPath: string | undefined;

      const fsAdapter = new NodeI18nFileSystem({
        initialBackoffMs: 60_000,
        jitterFn: () => 0,
        fsOps: {
          rename: async (src) => {
            tmpPath = String(src);
            throw makeErrno('EBUSY');
          },
        },
      });

      // Verify defaultSleep actually scheduled the 60_000ms timer and cleared it on abort.
      let scheduledTimer: ReturnType<typeof setTimeout> | undefined;
      let scheduledDelay: number | undefined;
      const origSetTimeout = globalThis.setTimeout;
      const origClearTimeout = globalThis.clearTimeout;
      const clearedTimers: unknown[] = [];

      globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
        scheduledDelay = ms;
        const handle = origSetTimeout(fn, ms, ...args);
        if (ms === 60_000) {
          scheduledTimer = handle;
          queueMicrotask(() => controller.abort(customAbortReason));
        }
        return handle;
      }) as typeof setTimeout;
      globalThis.clearTimeout = ((handle?: ReturnType<typeof setTimeout>) => {
        clearedTimers.push(handle);
        return origClearTimeout(handle);
      }) as typeof clearTimeout;

      try {
        await assert.rejects(
          () => fsAdapter.writeFileAtomic(target, '{}', { signal: controller.signal }),
          (err) => err === customAbortReason
        );
        assert.equal(scheduledDelay, 60_000);
        assert.ok(scheduledTimer !== undefined && clearedTimers.includes(scheduledTimer));
        assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
        assert.ok(tmpPath !== undefined);
        assert.equal(await fileExists(tmpPath), false);
      } finally {
        if (scheduledTimer !== undefined) origClearTimeout(scheduledTimer);
        globalThis.setTimeout = origSetTimeout;
        globalThis.clearTimeout = origClearTimeout;
      }
    });
  });

  describe('EXDEV fallback staging', () => {
    it('opens both temp and staging with wx, syncs/closes before rename, commits target, and unlinks source tmp', async () => {
      const target = path.join(tmpDir, 'exdev-ok.json');
      const openCalls: Array<{ p: string; flags: string }> = [];
      const events: string[] = [];
      const unlinked: string[] = [];
      let renameCall = 0;

      const vfs = new NodeI18nFileSystem({
        fsOps: {
          open: async (p, flags) => {
            const pStr = String(p);
            openCalls.push({ p: pStr, flags: String(flags) });
            const handle = await fs.open(pStr, flags);
            const isStaging = pStr.includes('_exdev_');
            return {
              writeFile: (...args: Parameters<typeof handle.writeFile>) => handle.writeFile(...args),
              sync: async () => {
                if (isStaging) events.push('staging:sync');
                return handle.sync();
              },
              close: async () => {
                if (isStaging) events.push('staging:close');
                return handle.close();
              },
            } as unknown as fs.FileHandle;
          },
          rename: async (src, dst) => {
            renameCall++;
            if (renameCall === 1) {
              throw makeErrno('EXDEV');
            }
            events.push('staging:rename');
            return fs.rename(src, dst);
          },
          unlink: async (p) => {
            unlinked.push(String(p));
            return fs.unlink(p);
          },
        },
      });

      await vfs.writeFileAtomic(target, '{"exdev":true}');
      assert.equal(openCalls.length, 2);
      assert.deepEqual(
        openCalls.map((c) => c.flags),
        ['wx', 'wx']
      );
      assert.deepEqual(events, ['staging:sync', 'staging:close', 'staging:rename']);
      assert.equal(await fs.readFile(target, 'utf8'), '{"exdev":true}');
      assert.equal(unlinked.length, 1);
      assert.equal(unlinked[0], openCalls[0].p);
      assert.equal(await fileExists(openCalls[0].p), false);
    });

    it('closes stagingHandle before unlinking staging and source tmp when staging write fails', async () => {
      const target = path.join(tmpDir, 'exdev-fail.json');
      const events: string[] = [];
      let sleepCalls = 0;
      const openPaths: string[] = [];
      let closeCount = 0;

      const vfs = new NodeI18nFileSystem({
        sleepFn: async () => {
          sleepCalls++;
        },
        fsOps: {
          open: async (p, flags) => {
            const pStr = String(p);
            openPaths.push(pStr);
            const handle = await fs.open(pStr, flags);
            const isStaging = pStr.includes('_exdev_');
            return {
              writeFile: async (...args: Parameters<typeof handle.writeFile>) => {
                if (isStaging) {
                  throw makeErrno('ENOSPC');
                }
                return handle.writeFile(...args);
              },
              sync: () => handle.sync(),
              close: async () => {
                if (isStaging) {
                  closeCount++;
                  events.push('staging:close');
                }
                return handle.close();
              },
            } as unknown as fs.FileHandle;
          },
          rename: async () => {
            throw makeErrno('EXDEV');
          },
          unlink: async (p) => {
            const pStr = String(p);
            events.push(pStr.includes('_exdev_') ? 'staging:unlink' : 'tmp:unlink');
            return fs.unlink(pStr);
          },
        },
      });

      await assert.rejects(
        () => vfs.writeFileAtomic(target, '{"exdev":"fail"}'),
        (err: unknown) => (err as NodeJS.ErrnoException)?.code === 'ENOSPC'
      );
      assert.equal(closeCount, 1);
      assert.deepEqual(events, ['staging:close', 'staging:unlink', 'tmp:unlink']);
      assert.equal(await fileExists(target), false);
      assert.equal(await fileExists(openPaths[0]), false);
      assert.equal(await fileExists(openPaths[1]), false);
      assert.equal(sleepCalls, 0);
    });
  });

  describe('EPERM recovery lstat(dest) guards', () => {
    for (const mode of ['primary', 'exdev'] as const) {
      it(`refuses symlink target on ${mode} EPERM recovery without calling stat/chmod and cleans up temp files`, async () => {
        const target = path.join(tmpDir, `symlink-${mode}.json`);
        let statCalls = 0;
        let chmodCalls = 0;
        const unlinked: string[] = [];
        let renameCall = 0;

        const vfs = new NodeI18nFileSystem({
          sleepFn: async () => {},
          fsOps: {
            lstat: (async (p: PathLike) => {
              if (path.resolve(String(p)) === path.resolve(target)) {
                return { isSymbolicLink: () => true };
              }
              return fs.lstat(p);
            }) as unknown as NodeI18nFsOps['lstat'],
            stat: (async () => {
              statCalls++;
              return { mode: 0o444 };
            }) as unknown as NodeI18nFsOps['stat'],
            chmod: (async () => {
              chmodCalls++;
            }) as NodeI18nFsOps['chmod'],
            rename: async () => {
              renameCall++;
              if (mode === 'exdev' && renameCall === 1) {
                throw makeErrno('EXDEV');
              }
              throw makeErrno('EPERM');
            },
            unlink: async (p) => {
              unlinked.push(String(p));
              return fs.unlink(p);
            },
          },
        });

        await assert.rejects(
          () => vfs.writeFileAtomic(target, '{}'),
          /symbolic link/i
        );
        assert.equal(statCalls, 0);
        assert.equal(chmodCalls, 0);
        if (mode === 'primary') {
          assert.equal(unlinked.length, 1);
          assert.equal(unlinked[0].includes('_exdev_'), false);
        } else {
          assert.equal(unlinked.length, 2);
          assert.equal(unlinked.some((p) => p.includes('_exdev_')), true);
          assert.equal(unlinked.some((p) => !p.includes('_exdev_')), true);
        }
      });

      it(`short-circuits concurrent ENOENT on lstat(dest) during ${mode} EPERM recovery without calling stat/chmod`, async () => {
        const target = path.join(tmpDir, `enoent-${mode}.json`);
        let statCalls = 0;
        let chmodCalls = 0;
        let renameCall = 0;
        let sleepCalls = 0;

        const vfs = new NodeI18nFileSystem({
          maxRetries: 2,
          initialBackoffMs: 1,
          jitterFn: () => 0,
          sleepFn: async () => {
            sleepCalls++;
          },
          fsOps: {
            lstat: (async () => {
              throw makeErrno('ENOENT');
            }) as unknown as NodeI18nFsOps['lstat'],
            stat: (async () => {
              statCalls++;
              return { mode: 0o444 };
            }) as unknown as NodeI18nFsOps['stat'],
            chmod: (async () => {
              chmodCalls++;
            }) as NodeI18nFsOps['chmod'],
            rename: async (src, dst) => {
              renameCall++;
              if (mode === 'exdev') {
                if (renameCall === 1) throw makeErrno('EXDEV');
                if (renameCall === 2) throw makeErrno('EPERM');
                return fs.rename(src, dst);
              }
              if (renameCall === 1) throw makeErrno('EPERM');
              return fs.rename(src, dst);
            },
          },
        });

        await vfs.writeFileAtomic(target, '{"recovered":true}');
        assert.equal(statCalls, 0);
        assert.equal(chmodCalls, 0);
        assert.equal(sleepCalls, 1);
        assert.equal(await fs.readFile(target, 'utf8'), '{"recovered":true}');
      });
    }
  });
});
