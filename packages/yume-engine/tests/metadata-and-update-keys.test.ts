import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSaveUpdateKey,
  isValidSaveUpdateKey,
  loadRpgMakerMvMzMetadata,
  loadWolfRpgMetadataWithSource,
  type EngineLogger,
  type IFileHandle,
  type IFileSystem,
} from '../dist/index.js';

interface MemoryEntry {
  kind: 'file' | 'dir';
  data?: Buffer | string;
  mtimeMs?: number;
}

function createMemoryFs(
  initial: Record<string, Buffer | string | { kind: 'dir' }>,
  options?: {
    readFileOverride?: (filePath: string, encoding?: BufferEncoding) => Promise<string | Buffer>;
    defaultMtimeMs?: number;
  }
): IFileSystem {
  const entries = new Map<string, MemoryEntry>();
  const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '') || '/';

  for (const [k, v] of Object.entries(initial)) {
    const key = norm(k);
    if (typeof v !== 'string' && !Buffer.isBuffer(v)) {
      entries.set(key, { kind: 'dir', mtimeMs: options?.defaultMtimeMs ?? 1000 });
    } else {
      entries.set(key, {
        kind: 'file',
        data: v,
        mtimeMs: options?.defaultMtimeMs ?? 1000,
      });
    }
  }

  return {
    async open(filePath: string): Promise<IFileHandle> {
      const entry = entries.get(norm(filePath));
      if (!entry || entry.kind !== 'file') {
        throw Object.assign(new Error(`ENOENT: ${filePath}`), { code: 'ENOENT' });
      }
      const buf = Buffer.isBuffer(entry.data)
        ? entry.data
        : Buffer.from(entry.data ?? '', 'utf8');
      return {
        async read(offset: number, length: number): Promise<Buffer> {
          return buf.subarray(offset, offset + length);
        },
        async close(): Promise<void> {},
      };
    },
    async readFile(filePath: string, encoding?: BufferEncoding): Promise<string | Buffer> {
      if (options?.readFileOverride) {
        return options.readFileOverride(filePath, encoding);
      }
      const entry = entries.get(norm(filePath));
      if (!entry || entry.kind !== 'file') {
        throw Object.assign(new Error(`ENOENT: ${filePath}`), { code: 'ENOENT' });
      }
      const raw = entry.data ?? '';
      if (encoding) {
        return Buffer.isBuffer(raw) ? raw.toString(encoding) : raw;
      }
      return raw;
    },
    async stat(filePath: string) {
      const entry = entries.get(norm(filePath));
      if (!entry) {
        throw Object.assign(new Error(`ENOENT: ${filePath}`), { code: 'ENOENT' });
      }
      const size = entry.kind === 'file'
        ? Buffer.isBuffer(entry.data)
          ? entry.data.length
          : Buffer.byteLength(entry.data ?? '', 'utf8')
        : 0;
      return {
        size,
        isDirectory: () => entry.kind === 'dir',
        isFile: () => entry.kind === 'file',
        mtimeMs: entry.mtimeMs ?? 1000,
      };
    },
    async readdir(dirPath: string): Promise<string[]> {
      const prefix = norm(dirPath);
      const out = new Set<string>();
      for (const k of entries.keys()) {
        if (k.startsWith(prefix + '/')) {
          const rest = k.slice(prefix.length + 1);
          out.add(rest.split('/')[0]);
        }
      }
      return [...out];
    },
    async exists(filePath: string): Promise<boolean> {
      return entries.has(norm(filePath));
    },
  };
}

function createSpyLogger(): {
  logger: EngineLogger;
  warnings: Array<{ message: string; context?: Record<string, unknown> }>;
} {
  const warnings: Array<{ message: string; context?: Record<string, unknown> }> = [];
  return {
    warnings,
    logger: {
      warn(message: string, context?: Record<string, unknown>) {
        warnings.push({ message, context });
      },
    },
  };
}

test('parseSaveUpdateKey / isValidSaveUpdateKey accepts punctuated/encoded tabIds and rejects dangerous/control keys', () => {
  // Valid keys including percent-encoded and punctuated tabIds
  assert.deepStrictEqual(parseSaveUpdateKey('flow_Main%20Story%3A1:Love'), {
    tabId: 'flow_Main%20Story%3A1',
    fieldKey: 'Love',
  });
  assert.equal(isValidSaveUpdateKey('flow_Main%20Story%3A1:Love'), true);
  assert.deepStrictEqual(parseSaveUpdateKey('sheet_(prologue)!:hp'), {
    tabId: 'sheet_(prologue)!',
    fieldKey: 'hp',
  });
  assert.equal(isValidSaveUpdateKey('sheet_(prologue)!:hp'), true);
  assert.deepStrictEqual(parseSaveUpdateKey('variables:a:b:c'), {
    tabId: 'variables',
    fieldKey: 'a:b:c',
  });

  // Invalid non-strings, missing colon, empty segments
  for (const invalid of [
    null,
    undefined,
    42,
    {},
    '',
    'nocolon',
    ':field',
    'tab:',
    ':',
    '__proto__:hp',
    'constructor:hp',
    'prototype:hp',
    'variables:__proto__',
    'variables:constructor',
    'variables:prototype',
    'variables:a.__proto__.b',
    'variables:a[constructor]',
    'variables:a/prototype/b',
    'variables:a\\__proto__',
    'variables:a:constructor',
  ]) {
    assert.equal(parseSaveUpdateKey(invalid), null, `Expected null for ${String(invalid)}`);
    assert.equal(isValidSaveUpdateKey(invalid), false, `Expected false for ${String(invalid)}`);
  }

  // Control characters (legacy 4 + widened C0/DEL) rejected in BOTH tabId and fieldKey
  const controlChars = ['\0', '\r', '\n', '\t', '\x01', '\x1f', '\x7f'];
  for (const ch of controlChars) {
    const badTab = `tab${ch}id:hp`;
    const badField = `variables:hp${ch}1`;
    assert.equal(parseSaveUpdateKey(badTab), null, `Expected null for control char ${JSON.stringify(ch)} in tabId`);
    assert.equal(isValidSaveUpdateKey(badTab), false);
    assert.equal(parseSaveUpdateKey(badField), null, `Expected null for control char ${JSON.stringify(ch)} in fieldKey`);
    assert.equal(isValidSaveUpdateKey(badField), false);
  }
});

test('loadRpgMakerMvMzMetadata rejects dangerous keys, non-plain elements, invalid/zero/blank IDs and uses null-prototype dicts', async () => {
  const fs = createMemoryFs({
    '/game/data/Items.json': JSON.stringify([
      null,
      42,
      [],
      { id: '__proto__', name: 'evil' },
      { id: 'constructor', name: 'evil' },
      { id: 'prototype', name: 'evil' },
      { id: {}, name: 'obj-id' },
      { id: 0, name: 'zero-id' },
      { id: '', name: 'empty' },
      { id: '   ', name: 'blank' },
      { id: 1, name: 'Potion', iconIndex: 176 },
    ]),
    '/game/data/Weapons.json': JSON.stringify([
      { id: '__proto__', name: 'evil' },
      { id: 'constructor', name: 'evil' },
      { id: 'prototype', name: 'evil' },
      { id: 1, name: 'Sword', iconIndex: 96 },
    ]),
    '/game/data/Armors.json': JSON.stringify([
      { id: '__proto__', name: 'evil' },
      { id: 'constructor', name: 'evil' },
      { id: 'prototype', name: 'evil' },
      { id: 1, name: 'Shield', iconIndex: 128 },
    ]),
  });

  const metadata = await loadRpgMakerMvMzMetadata({ dataDir: '/game/data' }, fs);

  assert.deepStrictEqual(Object.keys(metadata.items!), ['1']);
  assert.deepStrictEqual(Object.keys(metadata.weapons!), ['1']);
  assert.deepStrictEqual(Object.keys(metadata.armors!), ['1']);

  assert.equal((metadata.items as Record<string, any>)[1]?.name, 'Potion');
  assert.equal((metadata.items as Record<string, any>)[1]?.iconIndex, 176);

  for (const dict of [metadata.items!, metadata.weapons!, metadata.armors!]) {
    assert.equal(Object.hasOwn(dict, '__proto__'), false);
    assert.equal(Object.hasOwn(dict, 'constructor'), false);
    assert.equal(Object.hasOwn(dict, 'prototype'), false);
    assert.equal(Object.getPrototypeOf(dict), null);
  }
});

test('loadRpgMakerMvMzMetadata per-file failure isolation, shape guards & langDataDir precedence', async () => {
  const cases = [
    '{ broken json',
    '[]',
    '{ "variables": "bad", "switches": 123, "gameTitle": {} }',
  ];

  for (const systemPayload of cases) {
    const spy = createSpyLogger();
    const fs = createMemoryFs({
      '/game/data/System.json': systemPayload,
      '/game/data/Items.json': '{}',
      '/game/data/Weapons.json': JSON.stringify([{ id: 2, name: 'BaseBlade', iconIndex: 1 }]),
      '/game/lang/Weapons.json': JSON.stringify([{ id: 2, name: 'LangBlade', iconIndex: 5 }]),
      '/game/data/Armors.json': JSON.stringify([{ id: 3, name: 'Shield', iconIndex: 9 }]),
    });

    const metadata = await loadRpgMakerMvMzMetadata(
      { dataDir: '/game/data', langDataDir: '/game/lang' },
      fs,
      { logger: spy.logger }
    );

    assert.deepStrictEqual(metadata.variables, []);
    assert.deepStrictEqual(metadata.switches, []);
    assert.equal(metadata.gameTitle, '');
    assert.deepStrictEqual(Object.keys(metadata.items!), []);
    assert.equal((metadata.weapons as Record<string, any>)[2]?.name, 'LangBlade');
    assert.equal((metadata.armors as Record<string, any>)[3]?.name, 'Shield');

    // Warn emitted for non-array Items.json and malformed/non-object System.json
    const hasItemsWarn = spy.warnings.some((w) => w.message.includes('Items.json'));
    assert.equal(hasItemsWarn, true, 'Expected logger.warn for non-array Items.json');
    if (systemPayload !== '{ "variables": "bad", "switches": 123, "gameTitle": {} }') {
      const hasSystemWarn = spy.warnings.some((w) => w.message.includes('System.json'));
      assert.equal(hasSystemWarn, true, `Expected logger.warn for System.json payload: ${systemPayload}`);
    }
  }
});

test('loadWolfRpgMetadataWithSource trailing-string flush, fallback filenames, directory guard & negative miss', async () => {
  const fs = createMemoryFs({
    // Directory named SysDatabase.project must fall through without EISDIR
    '/wolf/Data/BasicData/SysDatabase.project': { kind: 'dir' },
    '/wolf/Data/BasicData/SysDataBase.dat': Buffer.from(
      '通常変数名\0Gold\0<なし>\0<変化なし>\0FinalVar',
      'utf8'
    ),
  });

  const result = await loadWolfRpgMetadataWithSource({ exeDir: '/wolf' }, fs);
  assert.ok(result.sourcePath?.endsWith('Data/BasicData/SysDataBase.dat'));
  assert.equal((result.metadata.variables as Record<number, string>)[0], 'Gold');
  assert.equal((result.metadata.variables as Record<number, string>)[1], undefined);
  assert.equal((result.metadata.variables as Record<number, string>)[2], undefined);
  assert.equal((result.metadata.variables as Record<number, string>)[3], 'FinalVar');

  // Negative miss when no DB file exists
  const emptyFs = createMemoryFs({});
  const miss = await loadWolfRpgMetadataWithSource({ exeDir: '/empty-wolf' }, emptyFs);
  assert.equal(miss.sourcePath, null);
  assert.equal(miss.mtimeMs, null);
  assert.deepStrictEqual(miss.metadata.variables, {});
});

test('loadWolfRpgMetadataWithSource normalizes latin1 string readFile and warns with raw error cause on throw', async () => {
  // (a) latin1 string returned by readFile
  const latin1Payload = Buffer.from('通常変数名\0Gold\0FinalVar', 'utf8').toString('latin1');
  const latin1Fs = createMemoryFs({
    '/wolf/Data/BasicData/SysDatabase.project': latin1Payload,
  });
  const latin1Result = await loadWolfRpgMetadataWithSource({ exeDir: '/wolf' }, latin1Fs);
  assert.equal((latin1Result.metadata.variables as Record<number, string>)[0], 'Gold');
  assert.equal((latin1Result.metadata.variables as Record<number, string>)[1], 'FinalVar');

  // (b) readFile throws Error with cause -> logger.warn receives raw Error preserving cause, no throw
  const rootCause = new Error('root');
  const readError = new Error('read failed', { cause: rootCause });
  const spy = createSpyLogger();
  const throwingFs = createMemoryFs(
    {
      '/wolf/Data/BasicData/SysDatabase.project': Buffer.from('placeholder'),
    },
    {
      readFileOverride: async () => {
        throw readError;
      },
    }
  );

  const errResult = await loadWolfRpgMetadataWithSource(
    { exeDir: '/wolf' },
    throwingFs,
    { logger: spy.logger }
  );
  assert.equal(errResult.sourcePath, null);
  assert.equal(errResult.mtimeMs, null);
  assert.deepStrictEqual(errResult.metadata.variables, {});
  assert.equal(spy.warnings.length, 1);
  assert.equal(spy.warnings[0].context?.error, readError);
  assert.equal((spy.warnings[0].context?.error as Error).cause, rootCause);
});
