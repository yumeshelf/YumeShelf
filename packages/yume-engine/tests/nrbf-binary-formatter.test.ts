import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  UnityBinaryFormatterSaveCodec,
  NRBF_WIRE_META,
  isHikariSkyFinfoMagic,
  isCandidateSaveFile,
  detectSaveStrategy,
  applySaveUpdates,
  SaveCodecError,
  type NrbfWireMeta,
  type EngineLogger,
} from '../dist/index.js';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_SRC_DIR = path.resolve(__dirname, '../src/save-codecs');

// ---------------------------------------------------------------------------
// Minimal NRBF wire builders for deterministic independent test fixtures
// ---------------------------------------------------------------------------
const w = {
  u8: (v: number) => Buffer.from([v & 0xff]),
  i8: (v: number) => {
    const b = Buffer.alloc(1);
    b.writeInt8(v, 0);
    return b;
  },
  i16: (v: number) => {
    const b = Buffer.alloc(2);
    b.writeInt16LE(v, 0);
    return b;
  },
  u16: (v: number) => {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(v, 0);
    return b;
  },
  i32: (v: number) => {
    const b = Buffer.alloc(4);
    b.writeInt32LE(v, 0);
    return b;
  },
  u32: (v: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v >>> 0, 0);
    return b;
  },
  f32: (v: number) => {
    const b = Buffer.alloc(4);
    b.writeFloatLE(v, 0);
    return b;
  },
  f64: (v: number) => {
    const b = Buffer.alloc(8);
    b.writeDoubleLE(v, 0);
    return b;
  },
  i64: (v: bigint) => {
    const b = Buffer.alloc(8);
    b.writeBigInt64LE(v, 0);
    return b;
  },
  u64: (v: bigint) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(v, 0);
    return b;
  },
  lenPrefStr: (s: string) => {
    const data = Buffer.from(s, 'utf8');
    const lenBytes: number[] = [];
    let n = data.length;
    while (n >= 0x80) {
      lenBytes.push((n & 0x7f) | 0x80);
      n >>>= 7;
    }
    lenBytes.push(n & 0x7f);
    return Buffer.concat([Buffer.from(lenBytes), data]);
  },
  header: (rootId = 1, headerId = -1, major = 1, minor = 0) =>
    Buffer.concat([w.u8(0x00), w.i32(rootId), w.i32(headerId), w.i32(major), w.i32(minor)]),
  library: (id: number, name: string) =>
    Buffer.concat([w.u8(0x0c), w.i32(id), w.lenPrefStr(name)]),
  binStr: (id: number, val: string) =>
    Buffer.concat([w.u8(0x06), w.i32(id), w.lenPrefStr(val)]),
  memRef: (idRef: number) => Buffer.concat([w.u8(0x09), w.i32(idRef)]),
  nullObj: () => w.u8(0x0a),
  nullMult256: (count: number) => Buffer.concat([w.u8(0x0d), w.u8(count)]),
  nullMult: (count: number) => Buffer.concat([w.u8(0x0e), w.i32(count)]),
  end: () => w.u8(0x0b),
  stream: (...parts: Buffer[]) => Buffer.concat(parts),
  classInfo: (id: number, name: string, members: string[]) =>
    Buffer.concat([w.i32(id), w.lenPrefStr(name), w.i32(members.length), ...members.map(w.lenPrefStr)]),
  arrSinglePrim: (id: number, primType: number, values: Buffer[]) =>
    Buffer.concat([w.u8(0x0f), w.i32(id), w.i32(values.length), w.u8(primType), ...values]),
  arrSingleObj: (id: number, length: number, elements: Buffer[]) =>
    Buffer.concat([w.u8(0x10), w.i32(id), w.i32(length), ...elements]),
  arrSingleStr: (id: number, length: number, elements: Buffer[]) =>
    Buffer.concat([w.u8(0x11), w.i32(id), w.i32(length), ...elements]),
};

function buildFinfoBuffer(flags: string[]): Buffer {
  const encodedFlags = flags.map((f) => Buffer.from(f, 'utf8'));
  const totalBytes = 8 + encodedFlags.reduce((acc, b) => acc + 4 + b.length, 0);
  const buf = Buffer.alloc(totalBytes);
  buf.writeUInt32LE(flags.length >>> 0, 4);
  let pos = 8;
  for (const fb of encodedFlags) {
    buf.writeUInt32LE(fb.length >>> 0, pos);
    pos += 4;
    fb.copy(buf, pos);
    pos += fb.length;
  }
  buf.writeUInt32LE((totalBytes ^ 0xd37ca24e) >>> 0, 0);
  let state = 2369738012 >>> 0;
  for (let i = 4; i < totalBytes; i += 1) {
    buf[i] ^= state & 0xff;
    state = ((((state << 3) >>> 0) + 16701) ^ (state >>> 16)) >>> 0;
  }
  return buf;
}

function buildEncryptedFinfoRaw(plaintextAfterHeader: Buffer): Buffer {
  const total = 4 + plaintextAfterHeader.length;
  const buf = Buffer.alloc(total);
  buf.writeUInt32LE((total ^ 0xd37ca24e) >>> 0, 0);
  plaintextAfterHeader.copy(buf, 4);
  let state = 2369738012 >>> 0;
  for (let i = 4; i < total; i += 1) {
    buf[i] ^= state & 0xff;
    state = ((((state << 3) >>> 0) + 16701) ^ (state >>> 16)) >>> 0;
  }
  return buf;
}

function buildUnityPlayerSaveNrbf(): Buffer {
  // Root class (objectId 1, lib 2): PlayerSaveData
  // Members:
  //   gold (Int32 = 1234)
  //   hp (Single = 98.5)
  //   mana (Double = 123.456789)
  //   xp (Int64 = 9007199254740993n -> string beyond MAX_SAFE_INTEGER)
  //   <Level>k__BackingField (Int32 = 42)
  //   name (String -> ref 3)
  //   alias (String -> ref 3, shared MemberReference DAG)
  //   active (Boolean = true)
  //   grade (Byte = 250)
  //   temp (SByte = -12)
  //   rank (Char = 'S')
  //   price (Decimal = "99.95")
  //   shortVal (Int16 = -321)
  //   ushortVal (UInt16 = 65000)
  //   uintVal (UInt32 = 3000000000)
  //   ulongVal (UInt64 = 18446744073709551615n)
  //   createdAt (DateTime = ticks 638000000000000000n)
  //   playTime (TimeSpan = ticks 36000000000n)
  //   scores (Int32[] via ArraySinglePrimitive)
  //   flags (Boolean[] via ArraySinglePrimitive)
  //   doubles (Double[] via ArraySinglePrimitive)
  //   singles (Single[] via ArraySinglePrimitive)
  //   bigs (Int64[] via ArraySinglePrimitive)
  //   partner (ClassWithId referencing metadataId 10)
  //   slotA (ClassWithMembersAndTypes objectId 10)
  const memberNames = [
    'gold',
    'hp',
    'mana',
    'xp',
    '<Level>k__BackingField',
    'name',
    'alias',
    'active',
    'grade',
    'temp',
    'rank',
    'price',
    'shortVal',
    'ushortVal',
    'uintVal',
    'ulongVal',
    'createdAt',
    'playTime',
    'scores',
    'flags',
    'doubles',
    'singles',
    'bigs',
    'slotA',
    'slotB',
  ];
  const binaryTypes = Buffer.from([
    0, 0, 0, 0, 0, // gold, hp, mana, xp, Level
    1, 1,          // name, alias (String)
    0, 0, 0, 0, 0, // active, grade, temp, rank, price
    0, 0, 0, 0,    // shortVal, ushortVal, uintVal, ulongVal
    0, 0,          // createdAt, playTime
    7, 7, 7, 7, 7, // PrimitiveArrays
    4, 4,          // slotA, slotB (Class)
  ]);
  const additionalInfos = Buffer.concat([
    w.u8(8),  // Int32
    w.u8(11), // Single
    w.u8(6),  // Double
    w.u8(9),  // Int64
    w.u8(8),  // Int32
    w.u8(1),  // Boolean
    w.u8(2),  // Byte
    w.u8(10), // SByte
    w.u8(3),  // Char
    w.u8(5),  // Decimal
    w.u8(7),  // Int16
    w.u8(14), // UInt16
    w.u8(15), // UInt32
    w.u8(16), // UInt64
    w.u8(13), // DateTime
    w.u8(12), // TimeSpan
    w.u8(8),  // Int32[]
    w.u8(1),  // Boolean[]
    w.u8(6),  // Double[]
    w.u8(11), // Single[]
    w.u8(9),  // Int64[]
    w.lenPrefStr('SlotEntry'), w.i32(2), // slotA ClassTypeInfo
    w.lenPrefStr('SlotEntry'), w.i32(2), // slotB ClassTypeInfo
  ]);

  const slotA = Buffer.concat([
    w.u8(0x05),
    w.classInfo(10, 'SlotEntry', ['slotId']),
    w.u8(0), // Primitive
    w.u8(8), // Int32
    w.i32(2),
    w.i32(101),
  ]);
  const slotB = Buffer.concat([
    w.u8(0x01), // ClassWithId
    w.i32(11),
    w.i32(10), // metadataId -> slotA
    w.i32(202),
  ]);

  const root = Buffer.concat([
    w.u8(0x05),
    w.classInfo(1, 'PlayerSaveData', memberNames),
    binaryTypes,
    additionalInfos,
    w.i32(2), // libraryId
    w.i32(1234),
    w.f32(98.5),
    w.f64(123.456789),
    w.i64(9007199254740993n),
    w.i32(42),
    w.memRef(3),
    w.memRef(3),
    w.u8(1),
    w.u8(250),
    w.i8(-12),
    Buffer.from('S', 'utf8'),
    w.lenPrefStr('99.95'),
    w.i16(-321),
    w.u16(65000),
    w.u32(3000000000),
    w.u64(18446744073709551615n),
    w.i64(638000000000000000n),
    w.i64(36000000000n),
    w.arrSinglePrim(20, 8, [w.i32(10), w.i32(20)]),
    w.arrSinglePrim(21, 1, [w.u8(1), w.u8(0)]),
    w.arrSinglePrim(22, 6, [w.f64(1.5), w.f64(2.5)]),
    w.arrSinglePrim(23, 11, [w.f32(0.25), w.f32(0.75)]),
    w.arrSinglePrim(24, 9, [w.i64(100n), w.i64(200n)]),
    slotA,
    slotB,
  ]);

  return w.stream(
    w.header(1),
    w.library(2, 'Assembly-CSharp, Version=0.0.0.0'),
    root,
    w.binStr(3, 'Sayuki'),
    w.end()
  );
}

describe('Pure-TS MS-NRBF BinaryFormatter & Hikari Sky finfo Codec', () => {
  it('round-trips Unity [Serializable] classes, backing fields, ClassWithId, wire types, shared MemberReference, and originalBuffer fallback', async () => {
    const raw = buildUnityPlayerSaveNrbf();
    assert.strictEqual(detectSaveStrategy('Save01.bin', raw), 'unity-binary-formatter');

    const decoded = await UnityBinaryFormatterSaveCodec.decode(raw);
    assert.strictEqual(detectSaveStrategy('unknown.dat', undefined, decoded), 'unity-binary-formatter');

    assert.strictEqual(decoded.$type, 'PlayerSaveData');
    assert.strictEqual(decoded.gold, 1234);
    assert.strictEqual(decoded.hp, 98.5);
    assert.strictEqual(decoded.mana, 123.456789);
    assert.strictEqual(decoded.xp, '9007199254740993');
    assert.strictEqual(decoded['<Level>k__BackingField'], 42);
    assert.strictEqual(decoded.name, 'Sayuki');
    assert.strictEqual(decoded.alias, 'Sayuki');
    assert.strictEqual(decoded.active, true);
    assert.strictEqual(decoded.grade, 250);
    assert.strictEqual(decoded.temp, -12);
    assert.strictEqual(decoded.rank, 'S');
    assert.strictEqual(decoded.price, '99.95');
    assert.strictEqual(decoded.shortVal, -321);
    assert.strictEqual(decoded.ushortVal, 65000);
    assert.strictEqual(decoded.uintVal, 3000000000);
    assert.strictEqual(decoded.ulongVal, '18446744073709551615');
    assert.strictEqual(decoded.createdAt, '638000000000000000');
    assert.strictEqual(decoded.playTime, '36000000000');
    assert.deepStrictEqual(decoded.scores, [10, 20]);
    assert.deepStrictEqual(decoded.flags, [true, false]);
    assert.deepStrictEqual(decoded.doubles, [1.5, 2.5]);
    assert.deepStrictEqual(decoded.singles, [0.25, 0.75]);
    assert.deepStrictEqual(decoded.bigs, [100, 200]);
    assert.strictEqual(decoded.slotA.slotId, 101);
    assert.strictEqual(decoded.slotB.slotId, 202);

    // Unmodified re-encode produces byte-identical buffer
    const identical = await UnityBinaryFormatterSaveCodec.encode(decoded);
    assert.deepStrictEqual(identical, raw);

    // Mutate gold & name via symbol-stripped plain object + originalBuffer fallback
    const stripped = structuredClone(decoded);
    assert.strictEqual((stripped as Record<PropertyKey, unknown>)[NRBF_WIRE_META], undefined);
    stripped.gold = 99999;
    stripped['<Level>k__BackingField'] = 50;
    stripped.name = 'Rin';
    stripped.slotB.slotId = 303;

    const reencoded = await UnityBinaryFormatterSaveCodec.encode(stripped, {
      options: { originalBuffer: raw },
    });
    const redecoded = await UnityBinaryFormatterSaveCodec.decode(reencoded);
    assert.strictEqual(redecoded.gold, 99999);
    assert.strictEqual(redecoded['<Level>k__BackingField'], 50);
    assert.strictEqual(redecoded.name, 'Rin');
    assert.strictEqual(redecoded.alias, 'Sayuki'); // shared sibling preserved
    assert.strictEqual(redecoded.hp, 98.5);
    assert.strictEqual(redecoded.mana, 123.456789);
    assert.strictEqual(redecoded.xp, '9007199254740993');
    assert.strictEqual(redecoded.slotA.slotId, 101);
    assert.strictEqual(redecoded.slotB.slotId, 303);
  });

  it('round-trips Dictionary/List with Mono InternalStringComparer, BinaryArray, and ObjectNullMultiple256/ObjectNullMultiple', async () => {
    const comparer = Buffer.concat([
      w.u8(0x04), // SystemClassWithMembersAndTypes
      w.classInfo(5, 'Mono.InternalStringComparer', []),
    ]);
    const listObj = Buffer.concat([
      w.u8(0x04),
      w.classInfo(2, 'System.Collections.Generic.List`1[System.String]', ['_items', '_size']),
      Buffer.from([6, 0]), // StringArray, Primitive
      w.u8(8), // Int32
      w.arrSingleStr(3, 5, [
        w.binStr(4, 'sword'),
        w.nullMult256(2),
        w.nullMult(2),
      ]),
      w.i32(1),
    ]);
    const dictObj = Buffer.concat([
      w.u8(0x04),
      w.classInfo(6, 'System.Collections.Generic.Dictionary`2[System.String,System.Int32]', ['count', 'Comparer', 'entries']),
      Buffer.from([0, 2, 5]), // Primitive, Object, ObjectArray
      w.u8(8), // Int32
      w.i32(1),
      comparer,
      w.arrSingleObj(7, 2, [w.nullObj(), w.nullObj()]),
    ]);
    // Rectangular 2x2 BinaryArray of Int32
    const rectArr = Buffer.concat([
      w.u8(0x07),
      w.i32(8),
      w.u8(2), // Rectangular
      w.i32(2), // rank
      w.i32(2), w.i32(2), // lengths
      w.u8(0), // BinaryTypeEnum.Primitive
      w.u8(8), // Int32
      w.i32(11), w.i32(12), w.i32(21), w.i32(22),
    ]);
    const root = Buffer.concat([
      w.u8(0x04),
      w.classInfo(1, 'Container', ['list', 'dict', 'grid']),
      Buffer.from([2, 2, 2]), // Object, Object, Object
      listObj,
      dictObj,
      rectArr,
    ]);
    const raw = w.stream(w.header(1), root, w.end());

    const decoded = await UnityBinaryFormatterSaveCodec.decode(raw);
    assert.deepStrictEqual(decoded.list._items, ['sword', null, null, null, null]);
    assert.strictEqual(decoded.list._size, 1);
    assert.strictEqual(decoded.dict.Comparer.$type, 'Mono.InternalStringComparer');
    assert.strictEqual(decoded.dict.count, 1);
    assert.deepStrictEqual(decoded.grid, [[11, 12], [21, 22]]);

    // Byte-identical unmodified round-trip
    assert.deepStrictEqual(await UnityBinaryFormatterSaveCodec.encode(decoded), raw);

    // Mutate an element inside a null run and a cell in rectangular BinaryArray
    decoded.list._items[2] = 'shield';
    decoded.grid[1][0] = 99;
    const reencoded = await UnityBinaryFormatterSaveCodec.encode(decoded);
    const redecoded = await UnityBinaryFormatterSaveCodec.decode(reencoded);
    assert.deepStrictEqual(redecoded.list._items, ['sword', null, 'shield', null, null]);
    assert.deepStrictEqual(redecoded.grid, [[11, 12], [99, 22]]);
  });

  it('enforces UnityBinaryFormatterSaveCodec.encode() fallback contract', async () => {
    await assert.rejects(
      () => UnityBinaryFormatterSaveCodec.encode({ gold: 1 }),
      (err: unknown) => {
        assert.ok(err instanceof SaveCodecError);
        assert.strictEqual(err.code, 'PARSE_FAILED');
        assert.match(err.message, /without original buffer or NRBF wire metadata/i);
        return true;
      }
    );

    const freshFinfo = await UnityBinaryFormatterSaveCodec.encode({
      $type: 'GameGflagMapInfo',
      flag_map: ['a', 'flag_unicode_日本語'],
    });
    assert.strictEqual(isHikariSkyFinfoMagic(freshFinfo), true);
    const decoded = await UnityBinaryFormatterSaveCodec.decode(freshFinfo);
    assert.strictEqual(decoded.$type, 'GameGflagMapInfo');
    assert.deepStrictEqual(decoded.flag_map, ['a', 'flag_unicode_日本語']);
  });

  it('sniffs, round-trips, and validates Hikari Sky finfo.bin (including >128B flags, >4096B slices, and truncation vectors)', async () => {
    const longFlag = 'FLAG_' + 'あ'.repeat(60); // > 180 UTF-8 bytes
    const flags = Array.from({ length: 120 }, (_, i) => (i === 0 ? longFlag : `scene_flag_${i}_xxxxxxxxxxxxxxxxxxxx`));
    const fullBuf = buildFinfoBuffer(flags);
    assert.ok(fullBuf.length > 4096);

    // Full-buffer sniffing including non-.bin filename
    assert.strictEqual(isHikariSkyFinfoMagic(fullBuf), true);
    assert.strictEqual(detectSaveStrategy('finfo.dat', fullBuf), 'unity-binary-formatter');

    // Truncated 4096-byte header slice sniffing
    const headerSlice = fullBuf.subarray(0, 4096);
    assert.strictEqual(isHikariSkyFinfoMagic(headerSlice, fullBuf.length), true);
    assert.strictEqual(
      isCandidateSaveFile('finfo.dat', headerSlice, { engine: 'unity', byteLength: fullBuf.length }),
      false
    );
    assert.strictEqual(isHikariSkyFinfoMagic(headerSlice), false);
    assert.strictEqual(isHikariSkyFinfoMagic(fullBuf.subarray(0, 4), 8192), false);
    assert.strictEqual(isHikariSkyFinfoMagic(fullBuf, 4.5), false);
    assert.strictEqual(isHikariSkyFinfoMagic(fullBuf, 7), false);
    assert.strictEqual(isHikariSkyFinfoMagic(fullBuf, 8), false);

    // Round-trip encode/decode including long (>128B UTF-8) flag
    const decoded = await UnityBinaryFormatterSaveCodec.decode(fullBuf, { fileName: 'finfo.dat' });
    assert.strictEqual(decoded.$type, 'GameGflagMapInfo');
    assert.deepStrictEqual(decoded.flag_map, flags);
    const reencoded = await UnityBinaryFormatterSaveCodec.encode(decoded);
    assert.deepStrictEqual(reencoded, fullBuf);

    // Mid-loop pos + 4 > num passing remainingBytes >= count * 4:
    // num = 16, count = 2, entry 0 nlen = 2 -> pos after entry 0 = 4 + 4 + 4 + 2 = 14
    const truncMidLoop = buildEncryptedFinfoRaw(
      Buffer.concat([w.u32(2), w.u32(2), Buffer.from('ab'), Buffer.from([0, 0])])
    );
    assert.strictEqual(truncMidLoop.length, 16);
    await assert.rejects(
      () => UnityBinaryFormatterSaveCodec.decode(truncMidLoop, { fileName: 'finfo.bin' }),
      (err: unknown) => {
        assert.ok(err instanceof SaveCodecError);
        assert.strictEqual(err.code, 'PARSE_FAILED');
        assert.match(err.message, /index 1/);
        assert.match(err.message, /offset 14/);
        return true;
      }
    );

    // Companion pos + nlen > num: num = 16, count = 1, nlen = 9
    const truncString = buildEncryptedFinfoRaw(
      Buffer.concat([w.u32(1), w.u32(9), Buffer.from('1234')])
    );
    assert.strictEqual(truncString.length, 16);
    await assert.rejects(
      () => UnityBinaryFormatterSaveCodec.decode(truncString, { fileName: 'finfo.bin' }),
      (err: unknown) => {
        assert.ok(err instanceof SaveCodecError);
        assert.strictEqual(err.code, 'PARSE_FAILED');
        assert.match(err.message, /length 9/);
        return true;
      }
    );

    // Oversized count / nlen
    const oversizedCount = buildEncryptedFinfoRaw(w.u32(100_001));
    await assert.rejects(
      () => UnityBinaryFormatterSaveCodec.decode(oversizedCount, { fileName: 'finfo.bin' }),
      (err: unknown) => err instanceof SaveCodecError && err.code === 'PARSE_FAILED'
    );
    const oversizedNlen = buildEncryptedFinfoRaw(Buffer.concat([w.u32(1), w.u32(16 * 1024 * 1024 + 1)]));
    await assert.rejects(
      () => UnityBinaryFormatterSaveCodec.decode(oversizedNlen, { fileName: 'finfo.bin' }),
      (err: unknown) => err instanceof SaveCodecError && err.code === 'PARSE_FAILED'
    );
  });

  it('logs basename-only diagnostics via BYOL options.logger, resists throwing loggers, and wraps non-SaveCodecError with cause', async () => {
    const logged: Array<{ level: string; message: string; ctx?: Record<string, unknown> }> = [];
    const logger: EngineLogger = {
      debug() {},
      info() {},
      warn() {},
      error(message, ctx) {
        logged.push({ level: 'error', message, ctx });
      },
    };

    const badBuf = Buffer.from([0xff, 0x00, 0x01]);
    await assert.rejects(
      () =>
        UnityBinaryFormatterSaveCodec.decode(badBuf, {
          fileName: 'C:\\Users\\player\\Save01.bin',
          options: { logger },
        }),
      (err: unknown) => err instanceof SaveCodecError && err.code === 'PARSE_FAILED'
    );
    assert.strictEqual(logged.length, 1);
    assert.strictEqual(logged[0].ctx?.fileName, 'Save01.bin');
    assert.strictEqual(logged[0].ctx?.code, 'PARSE_FAILED');

    // Throwing logger must never mask SaveCodecError
    const throwingLogger: EngineLogger = {
      error() {
        throw new Error('LOGGER_BOOM');
      },
    };
    await assert.rejects(
      () =>
        UnityBinaryFormatterSaveCodec.decode(badBuf, {
          fileName: '/tmp/Save01.bin',
          options: { logger: throwingLogger },
        }),
      (err: unknown) => err instanceof SaveCodecError && err.code === 'PARSE_FAILED'
    );

    // Unexpected non-SaveCodecError wrapped with { cause: err }
    const boom = new TypeError('PROXY_GET_BOOM');
    const hostileProxy = new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === NRBF_WIRE_META) throw boom;
          return undefined;
        },
      }
    );
    await assert.rejects(
      () =>
        UnityBinaryFormatterSaveCodec.encode(hostileProxy, {
          fileName: '/tmp/Save02.bin',
          options: { logger },
        }),
      (err: unknown) => {
        assert.ok(err instanceof SaveCodecError);
        assert.strictEqual(err.code, 'PARSE_FAILED');
        assert.strictEqual(err.cause, boom);
        return true;
      }
    );
  });

  it('supports applySaveUpdates surgical mutation on NRBF .bin and Hikari Sky finfo (omitted & 0-byte originalBuffer)', async (t) => {
    const rawNrbf = buildUnityPlayerSaveNrbf();

    // (a) NRBF with omitted originalBuffer
    const updatedNrbf1 = await applySaveUpdates(
      'unity-binary-formatter',
      rawNrbf,
      { 'variables:gold': 77777 },
      { fileName: 'Save01.bin' }
    );
    const dec1 = await UnityBinaryFormatterSaveCodec.decode(updatedNrbf1);
    assert.strictEqual(dec1.gold, 77777);
    assert.strictEqual(dec1.hp, 98.5);
    assert.strictEqual(dec1.mana, 123.456789);
    assert.strictEqual(dec1.xp, '9007199254740993');

    // (a) NRBF with Buffer.alloc(0) must resolve originalBuffer === rawNrbf
    const origEncode = UnityBinaryFormatterSaveCodec.encode.bind(UnityBinaryFormatterSaveCodec);
    let capturedOriginalBuffer: Buffer | undefined;
    const encodeMock = mock.method(
      UnityBinaryFormatterSaveCodec,
      'encode',
      async (data: unknown, ctx?: Parameters<typeof UnityBinaryFormatterSaveCodec.encode>[1]) => {
        capturedOriginalBuffer = ctx?.options?.originalBuffer;
        return origEncode(data, ctx);
      }
    );
    t.after(() => encodeMock.mock.restore());

    const updatedNrbf2 = await applySaveUpdates(
      'unity-binary-formatter',
      rawNrbf,
      { 'variables:gold': 88888 },
      { fileName: 'Save01.bin', originalBuffer: Buffer.alloc(0) }
    );
    assert.strictEqual(capturedOriginalBuffer, rawNrbf);
    const dec2 = await UnityBinaryFormatterSaveCodec.decode(updatedNrbf2);
    assert.strictEqual(dec2.gold, 88888);
    assert.strictEqual(dec2.name, 'Sayuki');

    // (b) Hikari Sky finfo with omitted and 0-byte originalBuffer
    const rawFinfo = buildFinfoBuffer(['flag_a', 'flag_b', 'flag_c']);
    const updatedFinfo1 = await applySaveUpdates(
      'unity-binary-formatter',
      rawFinfo,
      { 'flag_map:[0]': 'flag_a_updated' },
      { fileName: 'finfo.bin' }
    );
    const decFinfo1 = await UnityBinaryFormatterSaveCodec.decode(updatedFinfo1, { fileName: 'finfo.bin' });
    assert.deepStrictEqual(decFinfo1.flag_map, ['flag_a_updated', 'flag_b', 'flag_c']);

    capturedOriginalBuffer = undefined;
    const updatedFinfo2 = await applySaveUpdates(
      'unity-binary-formatter',
      rawFinfo,
      { 'flag_map:[0]': 'flag_a_zero_buf' },
      { fileName: 'finfo.bin', originalBuffer: Buffer.alloc(0) }
    );
    assert.strictEqual(capturedOriginalBuffer, rawFinfo);
    const decFinfo2 = await UnityBinaryFormatterSaveCodec.decode(updatedFinfo2, { fileName: 'finfo.bin' });
    assert.deepStrictEqual(decFinfo2.flag_map, ['flag_a_zero_buf', 'flag_b', 'flag_c']);
  });

  it('rejects adversarial NRBF vectors cleanly', async () => {
    const expectParseFailed = async (buf: Buffer, pattern?: RegExp) => {
      await assert.rejects(
        () => UnityBinaryFormatterSaveCodec.decode(buf),
        (err: unknown) => {
          assert.ok(err instanceof SaveCodecError);
          assert.strictEqual(err.code, 'PARSE_FAILED');
          if (pattern) assert.match(err.message, pattern);
          return true;
        }
      );
    };

    // 1. Cyclic MemberReference (A -> B -> A)
    const cyclic = w.stream(
      w.header(1),
      Buffer.concat([w.u8(0x04), w.classInfo(1, 'Node', ['next']), w.u8(2), w.memRef(2)]),
      Buffer.concat([w.u8(0x04), w.classInfo(2, 'Node', ['next']), w.u8(2), w.memRef(1)]),
      w.end()
    );
    await expectParseFailed(cyclic, /Cyclic MemberReference/i);

    // 2. Multi-level (23-level 2x) acyclic diamond MemberReference DAG > MAX_EXPANDED_NODES
    const diamondParts: Buffer[] = [w.header(23)];
    // Leaf node id=1
    diamondParts.push(w.binStr(1, 'x'));
    for (let level = 2; level <= 23; level += 1) {
      diamondParts.push(w.arrSingleObj(level, 2, [w.memRef(level - 1), w.memRef(level - 1)]));
    }
    diamondParts.push(w.end());
    await expectParseFailed(w.stream(...diamondParts), /expansion exceeds maximum node ceiling/i);

    // Smaller valid shared diamond DAG below ceiling succeeds
    const smallDiamond = w.stream(
      w.header(4),
      w.binStr(1, 'ok'),
      w.arrSingleObj(2, 2, [w.memRef(1), w.memRef(1)]),
      w.arrSingleObj(3, 2, [w.memRef(2), w.memRef(2)]),
      w.arrSingleObj(4, 2, [w.memRef(3), w.memRef(3)]),
      w.end()
    );
    const smallDecoded = await UnityBinaryFormatterSaveCodec.decode(smallDiamond);
    assert.strictEqual(smallDecoded[0][0][0], 'ok');
    assert.strictEqual(smallDecoded[1][1][1], 'ok');

    // 3. EOF missing MessageEnd
    await expectParseFailed(w.stream(w.header(1), w.binStr(1, 'hello')), /MessageEnd/i);

    // 4. Malformed 7-bit string length (5-byte overflow > 0x07 & length past EOF)
    const bad7Bit = w.stream(
      w.header(1),
      w.u8(0x06),
      w.i32(1),
      Buffer.from([0x80, 0x80, 0x80, 0x80, 0x08]),
      w.end()
    );
    await expectParseFailed(bad7Bit, /7-bit/i);
    const eofStr = w.stream(w.header(1), w.u8(0x06), w.i32(1), w.u8(50), Buffer.from('abc'), w.end());
    await expectParseFailed(eofStr, /EOF/i);

    // 5. Excessive nesting depth (> MAX_DEPTH = 128)
    const deepParts: Buffer[] = [w.header(1)];
    for (let i = 1; i <= 135; i += 1) {
      deepParts.push(Buffer.concat([w.u8(0x04), w.classInfo(i, 'D', ['c']), w.u8(2)]));
    }
    deepParts.push(w.nullObj(), w.end());
    await expectParseFailed(w.stream(...deepParts), /MAX_DEPTH/i);

    // 6. BinaryArray (0x07) bounds
    const makeBinArray = (rank: number, lengths: number[], primType = 8, values: Buffer[] = []) =>
      w.stream(
        w.header(1),
        w.u8(0x07),
        w.i32(1),
        w.u8(rank > 1 ? 2 : 0),
        w.i32(rank),
        ...lengths.map((l) => w.i32(l)),
        w.u8(0), // BinaryTypeEnum.Primitive
        w.u8(primType),
        ...values,
        w.end()
      );
    await expectParseFailed(makeBinArray(0, []));
    await expectParseFailed(makeBinArray(-1, []));
    await expectParseFailed(makeBinArray(129, Array.from({ length: 129 }, () => 1)));
    await expectParseFailed(makeBinArray(1, [-1]));
    await expectParseFailed(makeBinArray(1, [1_000_001]));
    await expectParseFailed(makeBinArray(2, [2000, 2000]));
    await expectParseFailed(makeBinArray(3, [1_000_000, 1_000_000, 0]));
    await expectParseFailed(makeBinArray(3, [1_000_000, 1_000_000, 1_000_000]));
    // Valid empty shape [0, 100] accepted
    const emptyRect = await UnityBinaryFormatterSaveCodec.decode(makeBinArray(2, [0, 100], 9));
    assert.deepStrictEqual(emptyRect, []);

    // 7. ObjectNullMultiple (0x0E) & ObjectNullMultiple256 (0x0D) bounds
    const makeArrWithNullMult = (len: number, payload: Buffer) =>
      w.stream(w.header(1), w.arrSingleObj(1, len, [payload]), w.end());
    await expectParseFailed(makeArrWithNullMult(5, w.nullMult(0)));
    await expectParseFailed(makeArrWithNullMult(5, w.nullMult(-1)));
    await expectParseFailed(makeArrWithNullMult(5, w.nullMult(1_000_001)));
    await expectParseFailed(makeArrWithNullMult(5, w.nullMult(6)));
    await expectParseFailed(w.stream(w.header(1), w.nullMult(2), w.end()));

    // ObjectNullMultiple256 valid unsigned 200
    const null200 = await UnityBinaryFormatterSaveCodec.decode(makeArrWithNullMult(200, w.nullMult256(200)));
    assert.strictEqual(null200.length, 200);
    assert.strictEqual(null200[199], null);
    await expectParseFailed(makeArrWithNullMult(5, w.nullMult256(0)));
    await expectParseFailed(makeArrWithNullMult(5, w.nullMult256(6)));
    await expectParseFailed(w.stream(w.header(1), w.nullMult256(2), w.end()));

    // 8. Tiny-buffer pre-allocation truncation checks on 0x0F and primitive 0x07
    const tinySinglePrim = w.stream(w.header(1), w.u8(0x0f), w.i32(1), w.i32(1_000_000), w.u8(9));
    await expectParseFailed(tinySinglePrim, /0x0f.*objectId 1.*offset.*elementCount 1000000.*minBytesNeeded 8000000.*remainingBytes/i);
    const tinyBinArr = w.stream(
      w.header(1),
      w.u8(0x07),
      w.i32(7),
      w.u8(0),
      w.i32(1),
      w.i32(1_000_000),
      w.u8(0),
      w.u8(9)
    );
    await expectParseFailed(tinyBinArr, /0x07.*objectId 7.*offset.*elementCount 1000000.*minBytesNeeded 8000000.*remainingBytes/i);

    // 9. Invalid / non-inline PrimitiveTypeEnum (4, 17, 18)
    for (const badPrim of [4, 17, 18]) {
      await expectParseFailed(
        w.stream(w.header(1), w.u8(0x0f), w.i32(1), w.i32(1), w.u8(badPrim), w.end()),
        /PrimitiveTypeEnum/i
      );
    }

    // 10. Stream-wide MAX_TOTAL_ARRAY_ELEMENTS overrun
    const fourMillionNulls = (id: number) =>
      w.arrSingleObj(id, 1_000_000, [
        w.nullMult(250_000),
        w.nullMult(250_000),
        w.nullMult(250_000),
        w.nullMult(250_000),
      ]);
    const totalOverrun = w.stream(
      w.header(1),
      w.arrSingleObj(1, 5, [
        fourMillionNulls(2),
        fourMillionNulls(3),
        fourMillionNulls(4),
        fourMillionNulls(5),
        w.arrSingleObj(6, 1, [w.nullObj()]),
      ]),
      w.end()
    );
    await expectParseFailed(totalOverrun, /MAX_TOTAL_ARRAY_ELEMENTS/i);

    // 11. Prototype-pollution member keys filtered from projected JS objects
    const polluted = w.stream(
      w.header(1),
      Buffer.concat([
        w.u8(0x04),
        w.classInfo(1, 'Polluted', ['__proto__', 'constructor', 'prototype', 'safe']),
        Buffer.from([0, 0, 0, 0]),
        w.u8(8), w.u8(8), w.u8(8), w.u8(8),
        w.i32(1), w.i32(2), w.i32(3), w.i32(42),
      ]),
      w.end()
    );
    const clean = await UnityBinaryFormatterSaveCodec.decode(polluted);
    assert.strictEqual(clean.safe, 42);
    assert.strictEqual(Object.hasOwn(clean, '__proto__'), false);
    assert.strictEqual(Object.hasOwn(clean, 'constructor'), false);
    assert.strictEqual(Object.hasOwn(clean, 'prototype'), false);

    // 12. Byte-limit overrun throws DECOMPRESSION_FAILED with SAVE_TOO_LARGE:
    const validRaw = buildUnityPlayerSaveNrbf();
    await assert.rejects(
      () => UnityBinaryFormatterSaveCodec.decode(validRaw, { options: { maxBufferSizeBytes: 32 } }),
      (err: unknown) => {
        assert.ok(err instanceof SaveCodecError);
        assert.strictEqual(err.code, 'DECOMPRESSION_FAILED');
        assert.match(err.message, /SAVE_TOO_LARGE:/);
        return true;
      }
    );
  });

  it('exports NRBF_WIRE_META, UnityBinaryFormatterSaveCodec, and isHikariSkyFinfoMagic from ESM and CJS with zero Node/console dependencies', async () => {
    // Compile-time type assertion for NrbfWireMeta
    const metaShape: NrbfWireMeta = { kind: 'nrbf', rawBuffer: Buffer.from([0]) };
    assert.strictEqual(metaShape.kind, 'nrbf');

    // CJS runtime export verification
    const cjs = require('../dist/index.cjs') as Record<string, unknown>;
    assert.strictEqual(cjs.NRBF_WIRE_META, NRBF_WIRE_META);
    assert.strictEqual(typeof cjs.UnityBinaryFormatterSaveCodec, 'function');
    assert.strictEqual(typeof cjs.isHikariSkyFinfoMagic, 'function');

    // Static source checks
    const forbidden = [
      'node:child_process',
      'node:fs',
      'os.tmpdir',
      'ModernSaveConverter',
      'dotnet',
      'console.',
      'process.stdout',
      'process.stderr',
    ];
    for (const fileName of ['nrbf-ast.ts', 'hikari-sky-finfo.ts', 'unity-binary-formatter.ts']) {
      const src = await fs.readFile(path.join(ENGINE_SRC_DIR, fileName), 'utf8');
      for (const token of forbidden) {
        assert.strictEqual(
          src.includes(token),
          false,
          `Unexpected forbidden token "${token}" found in ${fileName}`
        );
      }
    }
  });
});
