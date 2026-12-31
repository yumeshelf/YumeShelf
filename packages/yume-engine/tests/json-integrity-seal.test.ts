import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import {
  JSON_INTEGRITY_SEAL_META,
  MAX_INTEGRITY_PROBE_BYTES,
  MAX_INTEGRITY_CANDIDATE_KEYS,
  MAX_INTEGRITY_SIBLING_TARGETS,
  MAX_INTEGRITY_HASH_ATTEMPTS,
  detectJsonFormatting,
  formatJsonWithFormatting,
  probeAndAttachJsonIntegritySeal,
  readJsonIntegritySealMeta,
  applyJsonIntegritySeal,
  decodeSaveFile,
  encodeSaveFile,
  applySaveUpdates,
  type JsonIntegrityAlgorithm,
  type JsonIntegrityEncoding,
  type JsonIntegritySealMeta,
  type UnityAesKeyDescriptor,
} from '../dist/index.js';

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeTestDigest(
  text: string,
  algorithm: JsonIntegrityAlgorithm,
  encoding: JsonIntegrityEncoding
): string {
  const buf = Buffer.from(text, 'utf8');
  let raw: Buffer;
  if (algorithm === 'crc32') {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    }
    raw = Buffer.allocUnsafe(4);
    raw.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0);
  } else {
    raw = crypto.createHash(algorithm).update(buf).digest();
  }
  if (encoding === 'hex-lower') return raw.toString('hex');
  if (encoding === 'hex-upper') return raw.toString('hex').toUpperCase();
  return raw.toString('base64');
}

function wrapKeyedJson(jsonStr: string, key = 'MyGameKey2025'): Buffer {
  const b64 = Buffer.from(key + jsonStr + key, 'utf8').toString('base64');
  return Buffer.from(b64.split('').reverse().join(''), 'utf8');
}

function unwrapKeyedJson(rawBuf: Buffer, key = 'MyGameKey2025'): string {
  const reversed = rawBuf.toString('utf8').trim().split('').reverse().join('');
  const decoded = Buffer.from(reversed, 'base64').toString('utf8');
  assert.equal(decoded.startsWith(key), true);
  assert.equal(decoded.endsWith(key), true);
  return decoded.slice(key.length, decoded.length - key.length);
}

function encryptUnityAesJson(
  plainText: string,
  descriptor: UnityAesKeyDescriptor,
  opts?: { hasInnerBom?: boolean; hasOuterBom?: boolean }
): Buffer {
  const inner = opts?.hasInnerBom ? `\uFEFF${plainText}` : plainText;
  const keyBuf = Buffer.from(descriptor.keyHex, 'hex');
  const iv =
    descriptor.ivMode === 'fixed-iv' && descriptor.ivHex
      ? Buffer.from(descriptor.ivHex, 'hex')
      : descriptor.ivMode === 'prepended-iv'
        ? crypto.randomBytes(16)
        : null;
  const cipher = crypto.createCipheriv(descriptor.algorithm, keyBuf, iv);
  const encrypted = Buffer.concat([cipher.update(Buffer.from(inner, 'utf8')), cipher.final()]);
  const raw =
    descriptor.ivMode === 'prepended-iv' && iv ? Buffer.concat([iv, encrypted]) : encrypted;
  if (descriptor.encoding === 'base64') {
    const b64 = Buffer.from(raw.toString('base64'), 'utf8');
    return opts?.hasOuterBom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), b64]) : b64;
  }
  return raw;
}

describe('json-integrity-seal helper & codec re-signing', () => {
  it('re-signs sibling { mData, mSha256 } pure-json envelope on zero-edit, mutate, and applySaveUpdates', async () => {
    const mData = { gold: 100, day: 3, name: 'Player' };
    const mSha256 = computeTestDigest(JSON.stringify(mData), 'sha256', 'hex-lower');
    const raw = Buffer.from(JSON.stringify({ mData, mSha256 }), 'utf8');

    // Zero-edit round-trip
    const decoded0 = await decodeSaveFile('pure-json', raw);
    const meta0 = readJsonIntegritySealMeta(decoded0);
    assert.ok(meta0);
    assert.equal(meta0.hashKey, 'mSha256');
    assert.equal(meta0.target, 'sibling');
    assert.equal(meta0.payloadKey, 'mData');
    assert.equal(meta0.algorithm, 'sha256');
    assert.equal(meta0.encoding, 'hex-lower');
    assert.equal(Object.getOwnPropertyDescriptor(decoded0, JSON_INTEGRITY_SEAL_META)?.enumerable, false);

    const reencoded0 = await encodeSaveFile('pure-json', decoded0);
    assert.equal(reencoded0.toString('utf8'), raw.toString('utf8'));

    // Direct decode -> mutate -> encode
    const decoded1 = await decodeSaveFile('pure-json', raw);
    decoded1.mData.gold = 999;
    const reencoded1 = await encodeSaveFile('pure-json', decoded1);
    const parsed1 = JSON.parse(reencoded1.toString('utf8')) as { mData: typeof mData; mSha256: string };
    assert.equal(parsed1.mData.gold, 999);
    assert.equal(parsed1.mSha256, computeTestDigest(JSON.stringify(parsed1.mData), 'sha256', 'hex-lower'));

    // Via applySaveUpdates
    const updated = await applySaveUpdates('pure-json', raw, { 'mData:gold': 4321 });
    const parsed2 = JSON.parse(updated.toString('utf8')) as { mData: typeof mData; mSha256: string };
    assert.equal(parsed2.mData.gold, 4321);
    assert.equal(parsed2.mSha256, computeTestDigest(JSON.stringify(parsed2.mData), 'sha256', 'hex-lower'));
  });

  it('re-signs self-omit flat envelope and ignores $type and _userMappings', async () => {
    const base = { money: 100, chapter: 2 };
    const checksum = computeTestDigest(JSON.stringify(base), 'sha256', 'hex-lower');
    const raw = Buffer.from(JSON.stringify({ ...base, checksum }), 'utf8');

    const decoded = await decodeSaveFile('pure-json', raw);
    assert.equal(decoded.$type, 'PureJsonSave');
    decoded._userMappings = { money: 'Gold' };
    const meta = readJsonIntegritySealMeta(decoded);
    assert.ok(meta);
    assert.equal(meta.target, 'self-omit');
    assert.equal(meta.hashKey, 'checksum');
    assert.equal(meta.payloadKey, undefined);

    decoded.money = 500;
    const encoded = await encodeSaveFile('pure-json', decoded);
    const parsed = JSON.parse(encoded.toString('utf8')) as {
      money: number;
      chapter: number;
      checksum: string;
    };
    assert.equal(parsed.money, 500);
    assert.equal(
      parsed.checksum,
      computeTestDigest(JSON.stringify({ money: 500, chapter: 2 }), 'sha256', 'hex-lower')
    );
  });

  it('preserves algorithm and encoding across md5/sha1/sha256 x hex-lower/hex-upper/base64', async () => {
    const algorithms: readonly JsonIntegrityAlgorithm[] = ['md5', 'sha1', 'sha256'];
    const encodings: readonly JsonIntegrityEncoding[] = ['hex-lower', 'hex-upper', 'base64'];

    for (const algorithm of algorithms) {
      for (const encoding of encodings) {
        const data = { hp: 50, mp: 20 };
        const hash = computeTestDigest(JSON.stringify(data), algorithm, encoding);
        const raw = Buffer.from(JSON.stringify({ data, hash }), 'utf8');
        const decoded = await decodeSaveFile('pure-json', raw);
        const meta = readJsonIntegritySealMeta(decoded);
        assert.ok(meta, `Expected seal meta for ${algorithm}/${encoding}`);
        assert.equal(meta.algorithm, algorithm);
        assert.equal(meta.encoding, encoding);

        decoded.data.hp = 99;
        const encoded = await encodeSaveFile('pure-json', decoded);
        const parsed = JSON.parse(encoded.toString('utf8')) as { data: typeof data; hash: string };
        assert.equal(parsed.hash, computeTestDigest(JSON.stringify(parsed.data), algorithm, encoding));
      }
    }
  });

  it('gates crc32 strictly on key-name hint', () => {
    const data = { score: 42 };
    const crc = computeTestDigest(JSON.stringify(data), 'crc32', 'hex-lower');

    const hintedObj = { data, checksum: crc };
    probeAndAttachJsonIntegritySeal(hintedObj, JSON.stringify(hintedObj));
    const hintedMeta = readJsonIntegritySealMeta(hintedObj);
    assert.ok(hintedMeta);
    assert.equal(hintedMeta.algorithm, 'crc32');
    assert.equal(hintedMeta.encoding, 'hex-lower');

    const unhintedObj = { data, itemId: crc };
    probeAndAttachJsonIntegritySeal(unhintedObj, JSON.stringify(unhintedObj));
    assert.equal(readJsonIntegritySealMeta(unhintedObj), undefined);
  });

  it('handles cross-formatting seals (pretty outer, compact inner digest)', async () => {
    const mData = { gold: 7, level: 2 };
    const mSha256 = computeTestDigest(JSON.stringify(mData), 'sha256', 'hex-lower');
    const prettyRaw = JSON.stringify({ mData, mSha256 }, null, 2).replace(/\n/g, '\r\n');

    const decoded = await decodeSaveFile('pure-json', Buffer.from(prettyRaw, 'utf8'));
    const meta = readJsonIntegritySealMeta(decoded);
    assert.ok(meta);
    assert.equal(meta.indent, 2);
    assert.equal(meta.lineEnding, '\r\n');
    assert.equal(meta.hashIndent, null);
    assert.equal(meta.hashLineEnding, '\n');

    decoded.mData.gold = 77;
    const encodedStr = (await encodeSaveFile('pure-json', decoded)).toString('utf8');
    assert.equal(encodedStr.includes('\r\n  "mData": {'), true);
    const parsed = JSON.parse(encodedStr) as { mData: typeof mData; mSha256: string };
    assert.equal(parsed.mSha256, computeTestDigest(JSON.stringify(parsed.mData), 'sha256', 'hex-lower'));
  });

  it('enforces negative guards: salted/HMAC, truncated hex, UTF-8 byte cap, probe caps, decoys, unsealed parity', async () => {
    // Salted / HMAC digest
    const mData = { gold: 10 };
    const hmac = crypto.createHmac('sha256', 'secret-salt').update(JSON.stringify(mData)).digest('hex');
    const saltedRaw = Buffer.from(JSON.stringify({ mData, mSha256: hmac }), 'utf8');
    const saltedDecoded = await decodeSaveFile('pure-json', saltedRaw);
    assert.equal(readJsonIntegritySealMeta(saltedDecoded), undefined);
    saltedDecoded.mData.gold = 20;
    const saltedEncoded = JSON.parse((await encodeSaveFile('pure-json', saltedDecoded)).toString('utf8'));
    assert.equal(saltedEncoded.mSha256, hmac);

    // 4-char truncated hex string
    const truncated = computeTestDigest(JSON.stringify(mData), 'sha256', 'hex-lower').slice(0, 4);
    const truncObj = { mData, mHash: truncated };
    probeAndAttachJsonIntegritySeal(truncObj, JSON.stringify(truncObj));
    assert.equal(readJsonIntegritySealMeta(truncObj), undefined);

    // Non-ASCII UTF-8 byte length exceeding MAX_INTEGRITY_PROBE_BYTES while UTF-16 .length is below it
    const multiByteCharCount = Math.floor(MAX_INTEGRITY_PROBE_BYTES / 2) + 16; // < 16M UTF-16 chars, > 16MB UTF-8 bytes
    const hugeNonAscii = 'あ'.repeat(multiByteCharCount);
    assert.equal(hugeNonAscii.length < MAX_INTEGRITY_PROBE_BYTES, true);
    assert.equal(Buffer.byteLength(hugeNonAscii, 'utf8') > MAX_INTEGRITY_PROBE_BYTES, true);
    const hugeObj = {
      mData: { gold: 1 },
      mSha256: computeTestDigest(JSON.stringify({ gold: 1 }), 'sha256', 'hex-lower'),
    };
    probeAndAttachJsonIntegritySeal(hugeObj, hugeNonAscii);
    assert.equal(readJsonIntegritySealMeta(hugeObj), undefined);

    // Many fake 32-hex keys and many sibling objects respect probe caps
    const crowded: Record<string, unknown> = {};
    for (let i = 0; i < MAX_INTEGRITY_CANDIDATE_KEYS + 20; i += 1) {
      crowded[`fake${i}`] = i.toString(16).padStart(32, '0');
    }
    for (let i = 0; i < MAX_INTEGRITY_SIBLING_TARGETS + 5; i += 1) {
      crowded[`sib${i}`] = { i };
    }
    let stringifyCalls = 0;
    probeAndAttachJsonIntegritySeal(crowded, JSON.stringify(crowded), {
      maxCandidateKeys: MAX_INTEGRITY_CANDIDATE_KEYS,
      maxSiblingTargets: MAX_INTEGRITY_SIBLING_TARGETS,
      maxHashAttempts: MAX_INTEGRITY_HASH_ATTEMPTS,
      stringify: (value, indent) => {
        stringifyCalls += 1;
        return JSON.stringify(value, null, indent ?? undefined);
      },
    });
    assert.equal(readJsonIntegritySealMeta(crowded), undefined);
    assert.equal(stringifyCalls <= MAX_INTEGRITY_HASH_ATTEMPTS, true);

    // Decoy non-Base64 24/28/44-char strings placed before a valid digest do not starve detection
    const decoyObj: Record<string, unknown> = {};
    for (let i = 0; i < MAX_INTEGRITY_CANDIDATE_KEYS + 10; i += 1) {
      decoyObj[`decoy${i}`] =
        i % 3 === 0
          ? 'not_valid_base64_len_24!'
          : i % 3 === 1
            ? 'invalid-base64-string-len-28'
            : 'invalid-base64-string-payload-with-length-44';
    }
    decoyObj.mData = { ok: true };
    decoyObj.mSha256 = computeTestDigest(JSON.stringify(decoyObj.mData), 'sha256', 'hex-lower');
    probeAndAttachJsonIntegritySeal(decoyObj, JSON.stringify(decoyObj));
    const decoyMeta = readJsonIntegritySealMeta(decoyObj);
    assert.ok(decoyMeta);
    assert.equal(decoyMeta.hashKey, 'mSha256');

    // Unsealed pure-json saves produce identical compact byte output
    const unsealedRaw = Buffer.from(JSON.stringify({ gold: 5, name: 'hero' }), 'utf8');
    const unsealedDecoded = await decodeSaveFile('pure-json', unsealedRaw);
    const unsealedEncoded = await encodeSaveFile('pure-json', unsealedDecoded);
    assert.equal(unsealedEncoded.toString('utf8'), unsealedRaw.toString('utf8'));
  });

  it('keeps applyJsonIntegritySeal immutable and guards invalid payloadKey values', () => {
    const original = {
      $type: 'PureJsonSave',
      mData: { gold: 10 },
      mSha256: '0'.repeat(64),
    };
    const meta: JsonIntegritySealMeta = {
      hashKey: 'mSha256',
      target: 'sibling',
      payloadKey: 'mData',
      algorithm: 'sha256',
      encoding: 'hex-lower',
      hashIndent: null,
      hashLineEnding: '\n',
      lineEnding: '\n',
      indent: null,
      trailingNewline: false,
      hasBom: false,
    };
    const signed = applyJsonIntegritySeal(original, meta);
    assert.notEqual(signed, original);
    assert.equal(original.mSha256, '0'.repeat(64));
    assert.equal(signed.mSha256, computeTestDigest(JSON.stringify(original.mData), 'sha256', 'hex-lower'));
    assert.equal(signed.$type, 'PureJsonSave');

    // Invalid payloadKey guards return caller input unchanged without throwing
    assert.equal(applyJsonIntegritySeal(original, { ...meta, payloadKey: undefined }), original);
    assert.equal(applyJsonIntegritySeal(original, { ...meta, payloadKey: '__proto__' }), original);
    assert.equal(applyJsonIntegritySeal(original, { ...meta, payloadKey: 'missingKey' }), original);
    const scalarPayload = { mData: 123, mSha256: '0'.repeat(64) };
    assert.equal(applyJsonIntegritySeal(scalarPayload, meta), scalarPayload);
  });

  it('preserves formatting fidelity for sealed pure-json and keyed-json saves', async () => {
    // pure-json with BOM + CRLF + indent 2 + trailing newline
    const data = { coin: 12 };
    const hash = computeTestDigest(JSON.stringify(data), 'sha256', 'hex-lower');
    const formatted = formatJsonWithFormatting(
      { data, hash },
      { lineEnding: '\r\n', indent: 2, trailingNewline: true, hasBom: true }
    );
    const pureFmt = detectJsonFormatting(formatted);
    assert.equal(pureFmt.hasBom, true);
    assert.equal(pureFmt.lineEnding, '\r\n');
    assert.equal(pureFmt.indent, 2);
    assert.equal(pureFmt.trailingNewline, true);

    const pureDecoded = await decodeSaveFile('pure-json', Buffer.from(formatted, 'utf8'));
    pureDecoded.data.coin = 99;
    const pureEncoded = (await encodeSaveFile('pure-json', pureDecoded)).toString('utf8');
    assert.equal(pureEncoded.startsWith('\uFEFF'), true);
    assert.equal(pureEncoded.endsWith('\r\n'), true);
    assert.equal(pureEncoded.includes('\r\n  "data": {'), true);
    const pureParsed = JSON.parse(pureEncoded.slice(1)) as { data: typeof data; hash: string };
    assert.equal(pureParsed.hash, computeTestDigest(JSON.stringify(pureParsed.data), 'sha256', 'hex-lower'));

    // keyed-json pretty-printed wrapped round-trip: decode -> mutate -> encode -> decode
    const keyedInner = JSON.stringify({ data, hash }, null, 2).replace(/\n/g, '\r\n');
    const keyedBuf = wrapKeyedJson(keyedInner, 'SecretKey');
    const keyedDecoded1 = await decodeSaveFile('keyed-json', keyedBuf, {
      options: { key: 'SecretKey' },
    });
    assert.ok(readJsonIntegritySealMeta(keyedDecoded1));
    keyedDecoded1.data.coin = 333;
    const keyedReencoded = await encodeSaveFile('keyed-json', keyedDecoded1, {
      options: { key: 'SecretKey' },
    });
    const keyedDecoded2 = await decodeSaveFile('keyed-json', keyedReencoded, {
      options: { key: 'SecretKey' },
    });
    assert.ok(readJsonIntegritySealMeta(keyedDecoded2));
    assert.equal(keyedDecoded2.data.coin, 333);

    // keyed-json BOM-prefixed direct-JSON does not embed \uFEFF inside wrapped payload
    const bomDirectBuf = Buffer.from(`\uFEFF${JSON.stringify({ data, hash })}`, 'utf8');
    const bomDirectDecoded = await decodeSaveFile('keyed-json', bomDirectBuf, {
      options: { key: 'SecretKey' },
    });
    assert.equal(readJsonIntegritySealMeta(bomDirectDecoded)?.hasBom, true);
    bomDirectDecoded.data.coin = 444;
    const bomDirectEncoded = await encodeSaveFile('keyed-json', bomDirectDecoded, {
      options: { key: 'SecretKey' },
    });
    const unwrapped = unwrapKeyedJson(bomDirectEncoded, 'SecretKey');
    assert.equal(unwrapped.startsWith('{'), true);
    assert.equal(unwrapped.includes('\uFEFF'), false);
    const bomParsed = JSON.parse(unwrapped) as { data: typeof data; hash: string };
    assert.equal(bomParsed.hash, computeTestDigest(JSON.stringify(bomParsed.data), 'sha256', 'hex-lower'));
  });

  it('re-signs sealed unity-aes-json saves and preserves inner BOM metadata', async () => {
    const descriptor: UnityAesKeyDescriptor = {
      keyHex: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      algorithm: 'aes-256-cbc',
      ivMode: 'fixed-iv',
      ivHex: 'abcdef0123456789abcdef0123456789',
      encoding: 'base64',
    };
    const mData = { stage: 5, gems: 120 };
    const mSha256 = computeTestDigest(JSON.stringify(mData), 'sha256', 'hex-lower');
    const plain = JSON.stringify({ mData, mSha256 }, null, 2);
    const encrypted = encryptUnityAesJson(plain, descriptor, { hasInnerBom: true });

    const decoded = await decodeSaveFile('unity-aes-json', encrypted, {
      options: { engine: 'unity', unityAesKey: descriptor },
    });
    const sealMeta = readJsonIntegritySealMeta(decoded);
    assert.ok(sealMeta);
    assert.equal(sealMeta.hasBom, true);
    assert.equal(sealMeta.hashKey, 'mSha256');
    assert.equal(sealMeta.hashIndent, null);

    decoded.mData.gems = 9999;
    const reencoded = await encodeSaveFile('unity-aes-json', decoded);
    const keyBuf = Buffer.from(descriptor.keyHex, 'hex');
    const ivBuf = Buffer.from(descriptor.ivHex!, 'hex');
    const decipher = crypto.createDecipheriv(descriptor.algorithm, keyBuf, ivBuf);
    const cipherBuf = Buffer.from(reencoded.toString('utf8'), 'base64');
    const decryptedText = Buffer.concat([decipher.update(cipherBuf), decipher.final()]).toString('utf8');
    assert.equal(decryptedText.startsWith('\uFEFF'), true);

    const parsed = JSON.parse(decryptedText.slice(1)) as { mData: typeof mData; mSha256: string };
    assert.equal(parsed.mData.gems, 9999);
    assert.equal(parsed.mSha256, computeTestDigest(JSON.stringify(parsed.mData), 'sha256', 'hex-lower'));
  });
});
