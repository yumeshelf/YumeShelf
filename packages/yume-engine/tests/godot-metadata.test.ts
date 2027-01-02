import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import {
  MAX_GODOT_CONFIG_BYTES,
  MAX_PCK_DIR_BYTES,
  MAX_PCK_FILE_COUNT,
  MAX_PCK_PATH_BYTES,
  PCK_DIR_CHUNK_BYTES,
  parseGodotProjectBinary,
  parseProjectGodotText,
  readGodotProjectMetadata,
  resolveGodotSave,
  type FileSystemProvider,
  type IFileHandle,
} from '../dist/index.js';
import { MockFileSystemProvider } from './fixtures/mock-fs-provider.ts';

const GDPC_MAGIC = 0x43504447; // 'GDPC' LE
const ECFG_MAGIC = 0x47464345; // 'ECFG' LE
const PACK_DIR_ENCRYPTED = 1 << 0;
const PACK_REL_FILEBASE = 1 << 1;
const PACK_SPARSE_BUNDLE = 1 << 2;

function createTrackingWrapper(
  base: MockFileSystemProvider,
  options?: {
    onRead?: (path: string, offset: number, length: number) => void;
    throwOnRead?: Error;
    shortReadBytes?: number;
    forbidReadFile?: boolean;
    trackProbes?: string[];
  }
): {
  fs: FileSystemProvider;
  getCounts: () => { openCount: number; closeCount: number; readCount: number };
} {
  let openCount = 0;
  let closeCount = 0;
  let readCount = 0;

  const fs: FileSystemProvider = {
    open: async (p: string): Promise<IFileHandle> => {
      openCount++;
      const inner = await base.open(p);
      return {
        read: async (offset: number, length: number): Promise<Buffer> => {
          readCount++;
          options?.onRead?.(p, offset, length);
          if (options?.throwOnRead) {
            throw options.throwOnRead;
          }
          const buf = await inner.read(offset, length);
          if (options?.shortReadBytes !== undefined && buf.length > options.shortReadBytes) {
            return buf.subarray(0, options.shortReadBytes);
          }
          return buf;
        },
        close: async (): Promise<void> => {
          closeCount++;
          await inner.close();
        },
      };
    },
    readFile: async (p: string, enc?: BufferEncoding): Promise<string | Buffer> => {
      if (
        options?.forbidReadFile !== false &&
        /(\.pck$|project\.godot$|\.exe$)/i.test(p)
      ) {
        throw new Error(`readFile MUST NOT be called on "${p}"`);
      }
      return base.readFile(p, enc);
    },
    stat: (p) => base.stat(p),
    readdir: (p) => base.readdir(p),
    exists: async (p) => {
      options?.trackProbes?.push(p);
      return base.exists(p);
    },
    realpath: async (p) => {
      options?.trackProbes?.push(p);
      return base.realpath(p);
    },
    getHomeDir: () => base.getHomeDir(),
    getAppData: () => base.getAppData(),
    getLocalAppData: () => base.getLocalAppData(),
    getDocuments: () => base.getDocuments(),
    getSavedGames: () => base.getSavedGames(),
    getAppSupportDir: () => base.getAppSupportDir(),
    getCachesDir: () => base.getCachesDir(),
    getPreferencesDir: () => base.getPreferencesDir(),
    getAppDataPath: () => base.getAppDataPath(),
    getLocalAppDataPath: () => base.getLocalAppDataPath(),
    getUserProfilePath: () => base.getUserProfilePath(),
    getDocumentsPath: () => base.getDocumentsPath(),
    getSavedGamesPath: () => base.getSavedGamesPath(),
    getXdgDataHome: () => base.getXdgDataHome(),
    getXdgConfigHome: () => base.getXdgConfigHome(),
    getMacApplicationSupportHome: () => base.getMacApplicationSupportHome(),
    getMacPreferencesHome: () => base.getMacPreferencesHome(),
    getWinePrefixRoots: () => base.getWinePrefixRoots(),
    getWineAppDataPaths: (prefix, type) => base.getWineAppDataPaths(prefix, type),
  };

  return {
    fs,
    getCounts: () => ({ openCount, closeCount, readCount }),
  };
}

interface EcfgEntry {
  key: string;
  type: 'bool' | 'string' | 'raw';
  boolVal?: boolean;
  strVal?: string;
  rawVal?: Buffer;
  headerFlags?: number;
}

function encodeVariantString(str: string, headerFlags = 0): Buffer {
  const bytes = Buffer.from(str, 'utf8');
  const pad = (4 - (bytes.length % 4)) % 4;
  const out = Buffer.alloc(8 + bytes.length + pad);
  out.writeUInt32LE((4 | headerFlags) >>> 0, 0);
  out.writeUInt32LE(bytes.length, 4);
  bytes.copy(out, 8);
  return out;
}

function encodeVariantBool(val: boolean, headerFlags = 0): Buffer {
  const out = Buffer.alloc(8);
  out.writeUInt32LE((1 | headerFlags) >>> 0, 0);
  out.writeUInt32LE(val ? 1 : 0, 4);
  return out;
}

function buildEcfgBuffer(entries: EcfgEntry[]): Buffer {
  const parts: Buffer[] = [];
  const header = Buffer.alloc(8);
  header.writeUInt32LE(ECFG_MAGIC, 0);
  header.writeUInt32LE(entries.length, 4);
  parts.push(header);

  for (const entry of entries) {
    const keyBuf = Buffer.from(entry.key, 'utf8');
    const keyLenBuf = Buffer.alloc(4);
    keyLenBuf.writeUInt32LE(keyBuf.length, 0);

    let valBuf: Buffer;
    if (entry.type === 'bool') {
      valBuf = encodeVariantBool(Boolean(entry.boolVal), entry.headerFlags ?? 0);
    } else if (entry.type === 'string') {
      valBuf = encodeVariantString(entry.strVal ?? '', entry.headerFlags ?? 0);
    } else {
      valBuf = entry.rawVal ?? Buffer.alloc(4);
    }

    const valLenBuf = Buffer.alloc(4);
    valLenBuf.writeUInt32LE(valBuf.length, 0);
    parts.push(keyLenBuf, keyBuf, valLenBuf, valBuf);
  }

  return Buffer.concat(parts);
}

interface PckEntry {
  path: string;
  data: Buffer;
  padPathTo?: number;
  entryFlags?: number;
  overrideSize?: bigint;
}

function buildPckBuffer(opts: {
  formatVersion: 1 | 2 | 3 | 4;
  packFlags?: number;
  entries: PckEntry[];
  embeddedPrefix?: Buffer;
  trailingBytes?: Buffer;
  overrideDirOff?: bigint;
  fileBaseRelative?: boolean;
}): Buffer {
  const { formatVersion, entries } = opts;
  const packFlags = opts.packFlags ?? 0;
  const prefix = opts.embeddedPrefix ?? Buffer.alloc(0);
  const isRelBase =
    formatVersion >= 3 ||
    (formatVersion === 2 && (packFlags & PACK_REL_FILEBASE) !== 0);

  const headerSize = formatVersion === 1 ? 88 : formatVersion === 2 ? 100 : 104;

  // Build directory entry metadata buffers to know exact size
  const encodedPaths = entries.map((e) => {
    const raw = Buffer.from(e.path, 'utf8');
    if (e.padPathTo !== undefined) {
      const padded = Buffer.alloc(e.padPathTo);
      raw.copy(padded, 0, 0, Math.min(raw.length, e.padPathTo));
      return padded;
    }
    const pad = (4 - (raw.length % 4)) % 4;
    const out = Buffer.alloc(raw.length + pad);
    raw.copy(out, 0);
    return out;
  });

  const metaLen = formatVersion === 1 ? 32 : 36;
  const dirEntriesSize = encodedPaths.reduce(
    (sum, p) => sum + 4 + p.length + metaLen,
    0
  );

  // Place data after header+dir for v1/v2, or after header (before dir) for v3/v4
  const dataParts = entries.map((e) => e.data);
  const totalDataSize = dataParts.reduce((s, d) => s + d.length, 0);

  const fileBaseNum =
    formatVersion <= 2
      ? (isRelBase ? headerSize + dirEntriesSize : prefix.length + headerSize + dirEntriesSize)
      : headerSize;
  const dirOffNum =
    formatVersion >= 3 ? headerSize + totalDataSize : headerSize;

  const header = Buffer.alloc(headerSize);
  header.writeUInt32LE(GDPC_MAGIC, 0);
  header.writeUInt32LE(formatVersion, 4);
  header.writeUInt32LE(4, 8); // major
  header.writeUInt32LE(7, 12); // minor
  header.writeUInt32LE(0, 16); // patch

  if (formatVersion === 1) {
    header.writeUInt32LE(entries.length, 84);
  } else if (formatVersion === 2) {
    header.writeUInt32LE(packFlags, 20);
    header.writeBigUInt64LE(BigInt(fileBaseNum), 24);
    header.writeUInt32LE(entries.length, 96);
  } else {
    header.writeUInt32LE(packFlags, 20);
    header.writeBigUInt64LE(BigInt(fileBaseNum), 24);
    header.writeBigUInt64LE(opts.overrideDirOff ?? BigInt(dirOffNum), 32);
  }

  const dirParts: Buffer[] = [];
  if (formatVersion >= 3) {
    const cntBuf = Buffer.alloc(4);
    cntBuf.writeUInt32LE(entries.length, 0);
    dirParts.push(cntBuf);
  }

  let runningDataOffset = formatVersion === 1 ? headerSize + dirEntriesSize : 0;
  for (let i = 0; i < entries.length; i++) {
    const pathBuf = encodedPaths[i];
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32LE(pathBuf.length, 0);
    const meta = Buffer.alloc(metaLen);
    meta.writeBigUInt64LE(BigInt(runningDataOffset), 0);
    meta.writeBigUInt64LE(entries[i].overrideSize ?? BigInt(entries[i].data.length), 8);
    if (formatVersion >= 2) {
      meta.writeUInt32LE(entries[i].entryFlags ?? 0, 32);
    }
    dirParts.push(lenBuf, pathBuf, meta);
    runningDataOffset += entries[i].data.length;
  }

  const dirBuf = Buffer.concat(dirParts);
  const dataBuf = Buffer.concat(dataParts);
  const trailing = opts.trailingBytes ?? Buffer.alloc(0);

  const pckBody =
    formatVersion <= 2
      ? Buffer.concat([header, dirBuf, dataBuf, trailing])
      : Buffer.concat([header, dataBuf, dirBuf, trailing]);

  if (opts.embeddedPrefix) {
    const trailer = Buffer.alloc(12);
    trailer.writeBigUInt64LE(BigInt(pckBody.length), 0);
    trailer.writeUInt32LE(GDPC_MAGIC, 8);
    return Buffer.concat([prefix, pckBody, trailer]);
  }
  return pckBody;
}

function createWindowsGodotMockFs(): MockFileSystemProvider {
  return new MockFileSystemProvider({
    userProfilePath: 'C:/Users/Sayu',
    appDataPath: 'C:/Users/Sayu/AppData/Roaming',
    localAppDataPath: 'C:/Users/Sayu/AppData/Local',
    documentsPath: 'C:/Users/Sayu/Documents',
    savedGamesPath: 'C:/Users/Sayu/Saved Games',
    xdgDataHome: '',
    xdgConfigHome: '',
    macApplicationSupportHome: '',
    macPreferencesHome: '',
    cachesDir: '',
    winePrefixRoots: [],
  });
}

describe('parseProjectGodotText', () => {
  it('parses LF, CRLF, and UTF-8 BOM project.godot strictly within [application]', () => {
    const fixtures = [
      '\uFEFF[gd_resource]\nconfig/name="Wrong"\n\n[application]\nconfig/use_custom_user_dir=true\nconfig/custom_user_dir_name="Custom Cafe"\nconfig/name="喫茶グリンド"\n\n[display]\nconfig/name="Ignored"\n',
      '[application]\r\nconfig/use_custom_user_dir=true\r\nconfig/custom_user_dir_name="Custom Cafe"\r\nconfig/name="喫茶グリンド"\r\n[rendering]\r\nconfig/use_custom_user_dir=false\r\n',
    ];
    for (const text of fixtures) {
      const parsed = parseProjectGodotText(text);
      assert.deepEqual(parsed, {
        useCustomUserDir: true,
        customUserDirName: 'Custom Cafe',
        projectName: '喫茶グリンド',
        source: 'project.godot',
      });
    }
  });

  it('enforces exact MAX_GODOT_CONFIG_BYTES ceiling', () => {
    const prefix = '[application]\nconfig/name="ok"\n;';
    const exact = prefix + 'a'.repeat(MAX_GODOT_CONFIG_BYTES - prefix.length);
    assert.equal(exact.length, MAX_GODOT_CONFIG_BYTES);
    assert.ok(parseProjectGodotText(exact));
    assert.equal(parseProjectGodotText(exact + 'a'), null);
  });

  it('fails closed on malformed/truncated INI escape sequences and preserves escaped traversal for downstream sanitization', () => {
    const badEsc = parseProjectGodotText(
      '[application]\nconfig/custom_user_dir_name="foo\\"\nconfig/name="foo\\x"\n'
    );
    assert.ok(badEsc);
    assert.equal(badEsc.customUserDirName, undefined);
    assert.equal(badEsc.projectName, undefined);

    const traversal = parseProjectGodotText(
      '[application]\nconfig/use_custom_user_dir=true\nconfig/custom_user_dir_name="..\\\\..\\\\YumeShelf"\n'
    );
    assert.ok(traversal);
    assert.equal(traversal.customUserDirName, '..\\..\\YumeShelf');
  });
});

describe('parseGodotProjectBinary', () => {
  it('parses bool/string entries with upper flag bits, skips nested variants O(1), and ignores __proto__', () => {
    const nestedRaw = Buffer.alloc(16);
    nestedRaw.writeUInt32LE(27, 0); // Dictionary variant type
    nestedRaw.writeUInt32LE(0xdeadbeef, 4);

    const buf = buildEcfgBuffer([
      { key: '__proto__', type: 'string', strVal: 'polluted' },
      { key: 'nested/dict', type: 'raw', rawVal: nestedRaw },
      { key: 'application/config/use_custom_user_dir', type: 'bool', boolVal: true, headerFlags: 0x10000 },
      { key: 'application/config/custom_user_dir_name', type: 'string', strVal: 'Custom Cafe', headerFlags: 0x20000 },
      { key: 'application/config/name', type: 'string', strVal: '喫茶グリンド' },
    ]);

    const parsed = parseGodotProjectBinary(buf);
    assert.deepEqual(parsed, {
      useCustomUserDir: true,
      customUserDirName: 'Custom Cafe',
      projectName: '喫茶グリンド',
      source: 'pck',
    });
  });

  it('enforces exact maxBytes boundary and rejects adversarial/truncated buffers without partial metadata', () => {
    const valid = buildEcfgBuffer([
      { key: 'application/config/use_custom_user_dir', type: 'bool', boolVal: true },
    ]);
    assert.ok(parseGodotProjectBinary(valid, valid.length));
    assert.equal(parseGodotProjectBinary(valid, valid.length - 1), null);

    // count = MAX_PCK_FILE_COUNT on tiny buffer (must not pre-allocate)
    const hugeCount = Buffer.alloc(8);
    hugeCount.writeUInt32LE(ECFG_MAGIC, 0);
    hugeCount.writeUInt32LE(MAX_PCK_FILE_COUNT, 4);
    assert.equal(parseGodotProjectBinary(hugeCount), null);

    // valLen < 4
    const shortValLen = Buffer.concat([
      Buffer.from([0x45, 0x43, 0x46, 0x47, 1, 0, 0, 0, 1, 0, 0, 0, 0x61, 2, 0, 0, 0, 0, 0]),
    ]);
    assert.equal(parseGodotProjectBinary(shortValLen), null);

    // strLen = 0xFFFFFFFE (padding overflow)
    const overflowStr = Buffer.alloc(12);
    overflowStr.writeUInt32LE(4, 0);
    overflowStr.writeUInt32LE(0xfffffffe, 4);
    const overflowBuf = buildEcfgBuffer([
      { key: 'application/config/name', type: 'raw', rawVal: overflowStr },
    ]);
    assert.equal(parseGodotProjectBinary(overflowBuf), null);

    // Truncated mid-entry EOF (must return null, never partial metadata)
    const full = buildEcfgBuffer([
      { key: 'application/config/use_custom_user_dir', type: 'bool', boolVal: true },
      { key: 'application/config/name', type: 'string', strVal: 'FullGame' },
    ]);
    assert.equal(parseGodotProjectBinary(full.subarray(0, full.length - 5)), null);
  });
});

describe('readGodotProjectMetadata (standalone, embedded, macOS, adversarial, chunked)', () => {
  const ecfgPayload = buildEcfgBuffer([
    { key: 'application/config/use_custom_user_dir', type: 'bool', boolVal: true },
    { key: 'application/config/custom_user_dir_name', type: 'string', strVal: 'KissaCustom' },
    { key: 'application/config/name', type: 'string', strVal: '喫茶グリンド' },
  ]);

  const expectedFromPck = {
    useCustomUserDir: true,
    customUserDirName: 'KissaCustom',
    projectName: '喫茶グリンド',
    source: 'pck' as const,
  };

  it('reads unencrypted standalone GDPC v1, v2 (with/without PACK_REL_FILEBASE), and v4 packs with zero readFile calls and balanced closes', async () => {
    const cases = [
      { label: 'v1 (Godot 3)', formatVersion: 1 as const, packFlags: 0 },
      { label: 'v2 (abs fileBase)', formatVersion: 2 as const, packFlags: 0 },
      { label: 'v2 (PACK_REL_FILEBASE)', formatVersion: 2 as const, packFlags: PACK_REL_FILEBASE },
      { label: 'v4 (Godot 4.7, PACK_REL_FILEBASE)', formatVersion: 4 as const, packFlags: PACK_REL_FILEBASE },
    ];

    for (const tc of cases) {
      const base = createWindowsGodotMockFs();
      const pck = buildPckBuffer({
        formatVersion: tc.formatVersion,
        packFlags: tc.packFlags,
        entries: [
          { path: 'res://icon.png', data: Buffer.from('PNG') },
          { path: 'res://project.binary\0\0', data: ecfgPayload },
        ],
      });
      base.writeFile('D:/Games/Test/game.pck', pck);
      const { fs, getCounts } = createTrackingWrapper(base);

      const meta = await readGodotProjectMetadata('D:/Games/Test/game.exe', 'D:/Games/Test', fs);
      assert.deepEqual(meta, expectedFromPck, tc.label);
      const counts = getCounts();
      assert.equal(counts.openCount, counts.closeCount, `${tc.label}: leaked handle`);
    }
  });

  it('dispatches res://project.godot inside .pck with source: pck and rejects 0-byte, oversized, and invalid-UTF-8 expansion entries', async () => {
    const validText = Buffer.from(
      '[application]\nconfig/use_custom_user_dir=true\nconfig/custom_user_dir_name="FromPckText"\nconfig/name="TextGame"\n',
      'utf8'
    );
    const baseOk = createWindowsGodotMockFs();
    baseOk.writeFile(
      'D:/Games/TextPck/game.pck',
      buildPckBuffer({
        formatVersion: 4,
        packFlags: PACK_REL_FILEBASE,
        entries: [{ path: 'res://project.godot', data: validText }],
      })
    );
    const wOk = createTrackingWrapper(baseOk);
    assert.deepEqual(
      await readGodotProjectMetadata('D:/Games/TextPck/game.exe', 'D:/Games/TextPck', wOk.fs),
      {
        useCustomUserDir: true,
        customUserDirName: 'FromPckText',
        projectName: 'TextGame',
        source: 'pck',
      }
    );
    assert.equal(wOk.getCounts().openCount, wOk.getCounts().closeCount);

    const invalidCases = [
      { label: '0-byte project.godot', data: Buffer.alloc(0) },
      { label: 'oversized project.godot', data: Buffer.alloc(MAX_GODOT_CONFIG_BYTES + 1, 0x61) },
      {
        label: 'invalid UTF-8 expansion boundary',
        data: Buffer.alloc(Math.floor(MAX_GODOT_CONFIG_BYTES / 2) + 1, 0xff),
      },
    ];
    for (const tc of invalidCases) {
      const base = createWindowsGodotMockFs();
      base.writeFile(
        'D:/Games/BadTextPck/game.pck',
        buildPckBuffer({
          formatVersion: 4,
          packFlags: PACK_REL_FILEBASE,
          entries: [{ path: 'res://project.godot', data: tc.data }],
        })
      );
      const w = createTrackingWrapper(base);
      const meta = await readGodotProjectMetadata('D:/Games/BadTextPck/game.exe', 'D:/Games/BadTextPck', w.fs);
      assert.equal(meta, null, tc.label);
      assert.equal(w.getCounts().openCount, w.getCounts().closeCount, `${tc.label}: leaked handle`);
    }
  });

  it('reads embedded GDPC tail from executable and rejects encrypted/sparse/unknown flags', async () => {
    const base = createWindowsGodotMockFs();
    const embedded = buildPckBuffer({
      formatVersion: 4,
      packFlags: PACK_REL_FILEBASE,
      embeddedPrefix: Buffer.from('MZ' + 'x'.repeat(62)),
      entries: [{ path: 'res://project.binary', data: ecfgPayload }],
    });
    base.writeFile('D:/Games/Emb/emb.exe', embedded);
    const w = createTrackingWrapper(base);
    assert.deepEqual(await readGodotProjectMetadata('D:/Games/Emb/emb.exe', 'D:/Games/Emb', w.fs), expectedFromPck);
    assert.equal(w.getCounts().openCount, w.getCounts().closeCount);

    for (const flags of [PACK_DIR_ENCRYPTED | PACK_REL_FILEBASE, PACK_SPARSE_BUNDLE, 1 << 3]) {
      const badBase = createWindowsGodotMockFs();
      badBase.writeFile(
        'D:/Games/Flagged/game.pck',
        buildPckBuffer({
          formatVersion: 4,
          packFlags: flags,
          entries: [{ path: 'res://project.binary', data: ecfgPayload }],
        })
      );
      const wb = createTrackingWrapper(badBase);
      assert.equal(
        await readGodotProjectMetadata('D:/Games/Flagged/game.exe', 'D:/Games/Flagged', wb.fs),
        null
      );
      assert.equal(wb.getCounts().openCount, wb.getCounts().closeCount);
    }
  });

  it('handles adversarial GDPC bounds, 0-byte game.pck, short reads, and thrown read errors', async () => {
    const makeTrailerExe = (pckSize: bigint, prefixLen = 32): Buffer => {
      const trailer = Buffer.alloc(12);
      trailer.writeBigUInt64LE(pckSize, 0);
      trailer.writeUInt32LE(GDPC_MAGIC, 8);
      return Buffer.concat([Buffer.alloc(prefixLen), trailer]);
    };

    const embeddedAdversarial: { label: string; buf: Buffer }[] = [
      { label: 'fileSize < 28', buf: Buffer.alloc(27) },
      { label: 'pckSize = 0n', buf: makeTrailerExe(0n) },
      { label: 'pckSize = 15n (< 16n)', buf: makeTrailerExe(15n) },
      { label: 'pckSize = containerEnd + 1n', buf: makeTrailerExe(33n, 32) },
      { label: 'pckSize = 0xFFFFFFFFFFFFFFFFn', buf: makeTrailerExe(0xffffffffffffffffn) },
      { label: 'pckSize = 2^53 + 1', buf: makeTrailerExe(BigInt(Number.MAX_SAFE_INTEGER) + 2n) },
    ];

    for (const tc of embeddedAdversarial) {
      const base = createWindowsGodotMockFs();
      base.writeFile('D:/Games/Adv/adv.exe', tc.buf);
      const w = createTrackingWrapper(base);
      assert.equal(await readGodotProjectMetadata('D:/Games/Adv/adv.exe', 'D:/Games/Adv', w.fs), null, tc.label);
      assert.equal(w.getCounts().openCount, w.getCounts().closeCount, `${tc.label}: leaked handle`);
    }

    // 0-byte empty game.pck Brownfield row
    const emptyBase = createWindowsGodotMockFs();
    emptyBase.writeFile('D:/Games/EmptyPck/game.pck', Buffer.alloc(0));
    const wEmpty = createTrackingWrapper(emptyBase);
    assert.equal(await readGodotProjectMetadata('D:/Games/EmptyPck/game.exe', 'D:/Games/EmptyPck', wEmpty.fs), null);
    assert.equal(wEmpty.getCounts().openCount, wEmpty.getCounts().closeCount);

    // OOB dirOff
    const oobDirBase = createWindowsGodotMockFs();
    oobDirBase.writeFile(
      'D:/Games/OobDir/game.pck',
      buildPckBuffer({
        formatVersion: 4,
        packFlags: PACK_REL_FILEBASE,
        overrideDirOff: 999_999n,
        entries: [{ path: 'res://project.binary', data: ecfgPayload }],
      })
    );
    const wOob = createTrackingWrapper(oobDirBase);
    assert.equal(await readGodotProjectMetadata('D:/Games/OobDir/game.exe', 'D:/Games/OobDir', wOob.fs), null);
    assert.equal(wOob.getCounts().openCount, wOob.getCounts().closeCount);

    // pathLen = MAX_PCK_PATH_BYTES (accepted) vs MAX_PCK_PATH_BYTES + 1 (rejected)
    const maxPathBase = createWindowsGodotMockFs();
    maxPathBase.writeFile(
      'D:/Games/MaxPath/game.pck',
      buildPckBuffer({
        formatVersion: 4,
        packFlags: PACK_REL_FILEBASE,
        entries: [
          { path: 'res://a', data: Buffer.from('x'), padPathTo: MAX_PCK_PATH_BYTES },
          { path: 'res://project.binary', data: ecfgPayload },
        ],
      })
    );
    const wMax = createTrackingWrapper(maxPathBase);
    assert.deepEqual(await readGodotProjectMetadata('D:/Games/MaxPath/game.exe', 'D:/Games/MaxPath', wMax.fs), expectedFromPck);
    assert.equal(wMax.getCounts().openCount, wMax.getCounts().closeCount);

    const overPathBase = createWindowsGodotMockFs();
    overPathBase.writeFile(
      'D:/Games/OverPath/game.pck',
      buildPckBuffer({
        formatVersion: 4,
        packFlags: PACK_REL_FILEBASE,
        entries: [
          { path: 'res://a', data: Buffer.from('x'), padPathTo: MAX_PCK_PATH_BYTES + 1 },
          { path: 'res://project.binary', data: ecfgPayload },
        ],
      })
    );
    const wOver = createTrackingWrapper(overPathBase);
    assert.equal(await readGodotProjectMetadata('D:/Games/OverPath/game.exe', 'D:/Games/OverPath', wOver.fs), null);
    assert.equal(wOver.getCounts().openCount, wOver.getCounts().closeCount);

    // entrySize > MAX_GODOT_CONFIG_BYTES
    const bigEntryBase = createWindowsGodotMockFs();
    bigEntryBase.writeFile(
      'D:/Games/BigEntry/game.pck',
      buildPckBuffer({
        formatVersion: 4,
        packFlags: PACK_REL_FILEBASE,
        entries: [
          { path: 'res://project.binary', data: ecfgPayload, overrideSize: BigInt(MAX_GODOT_CONFIG_BYTES + 1) },
        ],
      })
    );
    const wBig = createTrackingWrapper(bigEntryBase);
    assert.equal(await readGodotProjectMetadata('D:/Games/BigEntry/game.exe', 'D:/Games/BigEntry', wBig.fs), null);
    assert.equal(wBig.getCounts().openCount, wBig.getCounts().closeCount);

    // Short read & thrown read error
    const shortBase = createWindowsGodotMockFs();
    shortBase.writeFile(
      'D:/Games/Short/game.pck',
      buildPckBuffer({
        formatVersion: 4,
        packFlags: PACK_REL_FILEBASE,
        entries: [{ path: 'res://project.binary', data: ecfgPayload }],
      })
    );
    const wShort = createTrackingWrapper(shortBase, { shortReadBytes: 2 });
    assert.equal(await readGodotProjectMetadata('D:/Games/Short/game.exe', 'D:/Games/Short', wShort.fs), null);
    assert.equal(wShort.getCounts().openCount, wShort.getCounts().closeCount);

    const wThrow = createTrackingWrapper(shortBase, { throwOnRead: new Error('EIO: disk error') });
    assert.equal(await readGodotProjectMetadata('D:/Games/Short/game.exe', 'D:/Games/Short', wThrow.fs), null);
    assert.equal(wThrow.getCounts().openCount, wThrow.getCounts().closeCount);
  });

  it('uses 64 KiB chunked read-ahead across 1,500+ entries and clamps near MAX_PCK_DIR_BYTES', async () => {
    // (a) 1,500 entries with buffered read-ahead
    const manyEntries: PckEntry[] = [];
    for (let i = 0; i < 1500; i++) {
      manyEntries.push({
        path: `res://assets/textures/item_${String(i).padStart(4, '0')}_diffuse.png`,
        data: Buffer.alloc(0),
        padPathTo: 64,
      });
    }
    manyEntries.push({ path: 'res://project.binary', data: ecfgPayload });

    const pckMany = buildPckBuffer({
      formatVersion: 4,
      packFlags: PACK_REL_FILEBASE,
      entries: manyEntries,
    });
    const baseMany = createWindowsGodotMockFs();
    baseMany.writeFile('D:/Games/Many/game.pck', pckMany);
    const totalDirBytesMany = 1500 * (4 + 64 + 36) + (4 + 20 + 36);
    const wMany = createTrackingWrapper(baseMany);
    const metaMany = await readGodotProjectMetadata('D:/Games/Many/game.exe', 'D:/Games/Many', wMany.fs);
    assert.deepEqual(metaMany, expectedFromPck);
    const countsMany = wMany.getCounts();
    assert.equal(countsMany.openCount, countsMany.closeCount);
    assert.ok(
      countsMany.readCount <= Math.ceil(totalDirBytesMany / PCK_DIR_CHUNK_BYTES) + 4,
      `Expected chunked read-ahead, got ${countsMany.readCount} reads for ${totalDirBytesMany} dir bytes`
    );

    // (b) Boundary .pck within < PCK_DIR_CHUNK_BYTES of MAX_PCK_DIR_BYTES
    const entrySize = 4 + MAX_PCK_PATH_BYTES + 36;
    const dummyCount = Math.floor((MAX_PCK_DIR_BYTES - 1024) / entrySize);
    const boundaryEntries: PckEntry[] = [];
    for (let i = 0; i < dummyCount; i++) {
      boundaryEntries.push({
        path: `res://d${i}`,
        data: Buffer.alloc(0),
        padPathTo: MAX_PCK_PATH_BYTES,
      });
    }
    boundaryEntries.push({ path: 'res://project.binary', data: ecfgPayload });

    const dirOffBoundary = 104 + ecfgPayload.length;
    const pckBoundary = buildPckBuffer({
      formatVersion: 4,
      packFlags: PACK_REL_FILEBASE,
      entries: boundaryEntries,
      trailingBytes: Buffer.alloc(PCK_DIR_CHUNK_BYTES * 2),
    });
    const baseBoundary = createWindowsGodotMockFs();
    baseBoundary.writeFile('D:/Games/Boundary/game.pck', pckBoundary);

    let totalRequestedDirBytes = 0;
    const wBoundary = createTrackingWrapper(baseBoundary, {
      onRead: (_p, offset, length) => {
        if (offset >= dirOffBoundary + 4) {
          totalRequestedDirBytes += length;
        }
      },
    });
    const metaBoundary = await readGodotProjectMetadata(
      'D:/Games/Boundary/game.exe',
      'D:/Games/Boundary',
      wBoundary.fs
    );
    assert.deepEqual(metaBoundary, expectedFromPck);
    assert.ok(
      totalRequestedDirBytes <= MAX_PCK_DIR_BYTES,
      `Requested ${totalRequestedDirBytes} dir bytes > MAX_PCK_DIR_BYTES (${MAX_PCK_DIR_BYTES})`
    );
    assert.equal(wBoundary.getCounts().openCount, wBoundary.getCounts().closeCount);
  });

  it('discovers project.godot and standalone .pck in macOS .app/Contents/Resources and handles .app directory exePath', async () => {
    const base = new MockFileSystemProvider({
      userProfilePath: '/Users/macuser',
      appDataPath: '',
      localAppDataPath: '',
      macApplicationSupportHome: '/Users/macuser/Library/Application Support',
      macPreferencesHome: '/Users/macuser/Library/Preferences',
      cachesDir: '/Users/macuser/Library/Caches',
      xdgDataHome: '',
      xdgConfigHome: '',
      winePrefixRoots: [],
    });
    base.writeFile(
      '/Applications/MacCafe.app/Contents/Resources/project.godot',
      '[application]\nconfig/use_custom_user_dir=true\nconfig/custom_user_dir_name="MacCafeData"\n'
    );
    const w = createTrackingWrapper(base);
    const meta = await readGodotProjectMetadata(
      '/Applications/MacCafe.app',
      '/Applications/MacCafe.app',
      w.fs
    );
    assert.deepEqual(meta, {
      useCustomUserDir: true,
      customUserDirName: 'MacCafeData',
      source: 'project.godot',
    });
    assert.equal(w.getCounts().openCount, w.getCounts().closeCount);

    // Also standalone .pck inside .app/Contents/Resources when project.godot absent
    const basePck = new MockFileSystemProvider({
      userProfilePath: '/Users/macuser',
      appDataPath: '',
      localAppDataPath: '',
      macApplicationSupportHome: '/Users/macuser/Library/Application Support',
      macPreferencesHome: '/Users/macuser/Library/Preferences',
      cachesDir: '/Users/macuser/Library/Caches',
      xdgDataHome: '',
      xdgConfigHome: '',
      winePrefixRoots: [],
    });
    basePck.writeFile(
      '/Applications/MacPck.app/Contents/Resources/MacPck.pck',
      buildPckBuffer({
        formatVersion: 4,
        packFlags: PACK_REL_FILEBASE,
        entries: [{ path: 'res://project.binary', data: ecfgPayload }],
      })
    );
    const wPck = createTrackingWrapper(basePck);
    assert.deepEqual(
      await readGodotProjectMetadata('/Applications/MacPck.app', '/Applications/MacPck.app', wPck.fs),
      expectedFromPck
    );
    assert.equal(wPck.getCounts().openCount, wPck.getCounts().closeCount);
  });
});

describe('resolveGodotSave metadata, denylist, symlink, and Linux collision invariants', () => {
  it('ignores stale customUserDirName when useCustomUserDir is false', async () => {
    const fs = createWindowsGodotMockFs();
    fs.writeFile(
      'D:/Games/StaleDir/project.godot',
      '[application]\nconfig/use_custom_user_dir=false\nconfig/custom_user_dir_name="StaleCustom"\nconfig/name="RealProject"\n'
    );
    fs.writeFile('C:/Users/Sayu/AppData/Roaming/StaleCustom/save.dat', 'stale');
    fs.writeFile('C:/Users/Sayu/AppData/Roaming/Godot/app_userdata/RealProject/save.dat', 'real');

    const result = await resolveGodotSave('D:/Games/StaleDir', 'launcher', fs, 'D:/Games/StaleDir/launcher.exe');
    assert.ok(result);
    assert.equal(result.path, 'C:/Users/Sayu/AppData/Roaming/Godot/app_userdata/RealProject');
  });

  it('defers empty/dot-only exeStem bailout until after metadata read and never probes empty app_userdata root', async () => {
    for (const emptyStem of ['', '.', '...']) {
      // useCustomUserDir: true
      const baseCustom = createWindowsGodotMockFs();
      baseCustom.writeFile(
        'D:/Games/EmptyStemCustom/project.godot',
        '[application]\nconfig/use_custom_user_dir=true\nconfig/custom_user_dir_name="CustomFromMeta"\n'
      );
      baseCustom.writeFile('C:/Users/Sayu/AppData/Roaming/CustomFromMeta/save.dat', 'data');
      const probesCustom: string[] = [];
      const wCustom = createTrackingWrapper(baseCustom, { trackProbes: probesCustom });
      const resCustom = await resolveGodotSave(
        'D:/Games/EmptyStemCustom',
        emptyStem,
        wCustom.fs,
        'D:/Games/EmptyStemCustom/game.exe'
      );
      assert.ok(resCustom);
      assert.equal(resCustom.path, 'C:/Users/Sayu/AppData/Roaming/CustomFromMeta');
      assert.equal(
        probesCustom.some((p) => p.replace(/\\/g, '/').toLowerCase().endsWith('/godot/app_userdata')),
        false
      );

      // useCustomUserDir: false
      const baseProj = createWindowsGodotMockFs();
      baseProj.writeFile(
        'D:/Games/EmptyStemProj/project.godot',
        '[application]\nconfig/use_custom_user_dir=false\nconfig/name="MetaProject"\n'
      );
      baseProj.writeFile('C:/Users/Sayu/AppData/Roaming/Godot/app_userdata/MetaProject/save.dat', 'data');
      const resProj = await resolveGodotSave(
        'D:/Games/EmptyStemProj',
        emptyStem,
        baseProj,
        'D:/Games/EmptyStemProj/game.exe'
      );
      assert.ok(resProj);
      assert.equal(resProj.path, 'C:/Users/Sayu/AppData/Roaming/Godot/app_userdata/MetaProject');

      // metadata === null -> returns null
      const baseNull = createWindowsGodotMockFs();
      assert.equal(
        await resolveGodotSave('D:/Games/NoMeta', emptyStem, baseNull, 'D:/Games/NoMeta/game.exe'),
        null
      );
    }
  });

  it('blocks path traversal and denied custom dirs while allowing real game titles', async () => {
    for (const badName of ['../../Windows', '.', '...', 'YumeShelf', 'Discord', 'Google Chrome', 'Brave-Browser', 'Code']) {
      const fs = createWindowsGodotMockFs();
      fs.writeFile(
        'D:/Games/Bad/project.godot',
        `[application]\nconfig/use_custom_user_dir=true\nconfig/custom_user_dir_name="${badName}"\n`
      );
      fs.writeFile(`C:/Users/Sayu/AppData/Roaming/${badName.replace(/^[./\\]+/, '')}/save.dat`, 'nope');
      const result = await resolveGodotSave('D:/Games/Bad', 'launcher', fs, 'D:/Games/Bad/launcher.exe');
      if (result?.path) {
        assert.equal(result.path.toLowerCase().includes('yumeshelf'), false);
        assert.equal(result.path.toLowerCase().includes('discord'), false);
        assert.equal(result.path.toLowerCase().includes('google chrome'), false);
        assert.equal(result.path.toLowerCase().includes('brave-browser'), false);
        assert.equal(result.path.toLowerCase().endsWith('/code'), false);
        assert.notEqual(result.path, 'C:/Users/Sayu/AppData/Roaming');
      }
    }

    for (const allowed of ['GodotVenture', 'Code Vein']) {
      const fs = createWindowsGodotMockFs();
      fs.writeFile(
        'D:/Games/Ok/project.godot',
        `[application]\nconfig/use_custom_user_dir=true\nconfig/custom_user_dir_name="${allowed}"\n`
      );
      fs.writeFile(`C:/Users/Sayu/AppData/Roaming/${allowed}/save.dat`, 'ok');
      const result = await resolveGodotSave('D:/Games/Ok', 'launcher', fs, 'D:/Games/Ok/launcher.exe');
      assert.ok(result);
      assert.equal(result.path, `C:/Users/Sayu/AppData/Roaming/${allowed}`);
    }
  });

  it('enforces realpath symlink containment and resolved-path Godot exemption boundaries', async () => {
    const rejectedCases = [
      {
        label: 'custom dir symlink escaping outside root',
        setup: (fs: MockFileSystemProvider) => {
          fs.writeFile('D:/Games/Sym/project.godot', '[application]\nconfig/use_custom_user_dir=true\nconfig/custom_user_dir_name="MyGame"\n');
          fs.writeFile('C:/Users/Sayu/AppData/Roaming/MyGame/save.dat', 'x');
          fs.setSymlink('C:/Users/Sayu/AppData/Roaming/MyGame', 'C:/etc');
        },
      },
      {
        label: 'custom dir symlink to YumeShelf',
        setup: (fs: MockFileSystemProvider) => {
          fs.writeFile('D:/Games/Sym/project.godot', '[application]\nconfig/use_custom_user_dir=true\nconfig/custom_user_dir_name="MyGame"\n');
          fs.writeFile('C:/Users/Sayu/AppData/Roaming/MyGame/save.dat', 'x');
          fs.setSymlink('C:/Users/Sayu/AppData/Roaming/MyGame', 'C:/Users/Sayu/AppData/Roaming/YumeShelf');
        },
      },
      {
        label: 'custom dir nested symlink to Google/Chrome/User Data',
        setup: (fs: MockFileSystemProvider) => {
          fs.writeFile('D:/Games/Sym/project.godot', '[application]\nconfig/use_custom_user_dir=true\nconfig/custom_user_dir_name="CustomGame"\n');
          fs.writeFile('C:/Users/Sayu/AppData/Roaming/CustomGame/save.dat', 'x');
          fs.setSymlink('C:/Users/Sayu/AppData/Roaming/CustomGame', 'C:/Users/Sayu/AppData/Roaming/Google/Chrome/User Data');
        },
      },
      {
        label: 'standard Godot/app_userdata symlink to Discord',
        setup: (fs: MockFileSystemProvider) => {
          fs.writeFile('C:/Users/Sayu/AppData/Roaming/Godot/app_userdata/MyGame/save.dat', 'x');
          fs.setSymlink('C:/Users/Sayu/AppData/Roaming/Godot/app_userdata/MyGame', 'C:/Users/Sayu/AppData/Roaming/Discord');
        },
      },
      {
        label: 'standard Godot/app_userdata symlink to YumeShelf',
        setup: (fs: MockFileSystemProvider) => {
          fs.writeFile('C:/Users/Sayu/AppData/Roaming/Godot/app_userdata/MyGame/save.dat', 'x');
          fs.setSymlink('C:/Users/Sayu/AppData/Roaming/Godot/app_userdata/MyGame', 'C:/Users/Sayu/AppData/Roaming/YumeShelf');
        },
      },
      {
        label: 'exemption boundary: resolves to Godot/app_userdata',
        setup: (fs: MockFileSystemProvider) => {
          fs.writeFile('D:/Games/Sym/project.godot', '[application]\nconfig/use_custom_user_dir=true\nconfig/custom_user_dir_name="MyGame"\n');
          fs.writeFile('C:/Users/Sayu/AppData/Roaming/MyGame/save.dat', 'x');
          fs.setSymlink('C:/Users/Sayu/AppData/Roaming/MyGame', 'C:/Users/Sayu/AppData/Roaming/Godot/app_userdata');
        },
      },
      {
        label: 'exemption boundary: resolves to Godot/shader_cache/MyGame',
        setup: (fs: MockFileSystemProvider) => {
          fs.writeFile('D:/Games/Sym/project.godot', '[application]\nconfig/use_custom_user_dir=true\nconfig/custom_user_dir_name="MyGame"\n');
          fs.writeFile('C:/Users/Sayu/AppData/Roaming/MyGame/save.dat', 'x');
          fs.setSymlink('C:/Users/Sayu/AppData/Roaming/MyGame', 'C:/Users/Sayu/AppData/Roaming/Godot/shader_cache/MyGame');
        },
      },
      {
        label: 'exemption boundary: resolves to Godot/app_userdata/YumeShelf',
        setup: (fs: MockFileSystemProvider) => {
          fs.writeFile('D:/Games/Sym/project.godot', '[application]\nconfig/use_custom_user_dir=true\nconfig/custom_user_dir_name="MyGame"\n');
          fs.writeFile('C:/Users/Sayu/AppData/Roaming/MyGame/save.dat', 'x');
          fs.setSymlink('C:/Users/Sayu/AppData/Roaming/MyGame', 'C:/Users/Sayu/AppData/Roaming/Godot/app_userdata/YumeShelf');
        },
      },
    ];

    for (const tc of rejectedCases) {
      const fs = createWindowsGodotMockFs();
      tc.setup(fs);
      const res = await resolveGodotSave('D:/Games/Sym', 'MyGame', fs, 'D:/Games/Sym/MyGame.exe');
      assert.equal(res, null, tc.label);
    }

    // EACCES / ELOOP fail closed on existing path
    for (const code of ['EACCES', 'ELOOP'] as const) {
      const fs = createWindowsGodotMockFs();
      fs.writeFile('C:/Users/Sayu/AppData/Roaming/Godot/app_userdata/MyGame/save.dat', 'x');
      fs.setRealpathError(
        'C:/Users/Sayu/AppData/Roaming/Godot/app_userdata/MyGame',
        Object.assign(new Error(`${code}: error`), { code })
      );
      assert.equal(await resolveGodotSave('D:/Games/Sym', 'MyGame', fs), null);
    }

    // Windows case-variant realRoot / realCandidate positive control
    const fsWinCase = createWindowsGodotMockFs();
    fsWinCase.writeFile('C:/Users/Sayu/AppData/Roaming/Godot/app_userdata/MyGame/save.dat', 'x');
    fsWinCase.setSymlink('C:/Users/Sayu/AppData/Roaming', 'c:/users/sayu/appdata/roaming');
    const winRes = await resolveGodotSave('D:/Games/Sym', 'MyGame', fsWinCase);
    assert.ok(winRes);
    assert.equal(winRes.path, 'C:/Users/Sayu/AppData/Roaming/Godot/app_userdata/MyGame');

    // ENOENT on unlaunched valid predicted path is preserved cleanly (rankSaveCandidates filters non-existent)
    const fsUnlaunched = createWindowsGodotMockFs();
    assert.equal(await resolveGodotSave('D:/Games/Unlaunched', 'MyGame', fsUnlaunched), null);
  });

  it('preserves lowercase godot/app_userdata on isolated case-sensitive Linux XDG_CONFIG_HOME collision', async () => {
    const fs = new MockFileSystemProvider({
      caseSensitive: true,
      appDataPath: '/home/gamer/.config',
      xdgConfigHome: '/home/gamer/.config',
      xdgDataHome: '/home/gamer/.local/share',
      userProfilePath: '/home/gamer',
      macApplicationSupportHome: '',
      macPreferencesHome: '',
      cachesDir: '',
      winePrefixRoots: [],
    });
    fs.writeFile('/home/gamer/.config/godot/app_userdata/LinuxCafe/save.dat', 'save');

    const result = await resolveGodotSave('/games/LinuxCafe', 'LinuxCafe', fs);
    assert.ok(result);
    assert.equal(result.path, '/home/gamer/.config/godot/app_userdata/LinuxCafe');
    assert.equal(result.source, 'appdata');
  });
});
