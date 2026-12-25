import {
  SaveCodecError,
  formatSaveTooLargeCodecMessage,
  resolveMaxDecompressedBytes,
} from './errors.js';
import { isDangerousKey, isPlainObject } from './sanitize.js';
import type { SaveCodecOptions } from '../types.js';

export const MAX_FINFO_FLAGS = 100_000;
export const MAX_FINFO_STRING_BYTES = 16 * 1024 * 1024;

const FINFO_HEADER_XOR = 0xd37ca24e;
const FINFO_LCG_SEED = 2369738012 >>> 0;
const FINFO_LCG_ADD = 16701;

export interface HikariSkyFinfoPayload {
  $type: 'GameGflagMapInfo';
  flag_map: string[];
}

function xorFinfoPayloadInPlace(buf: Buffer, endOffset: number): void {
  let state = FINFO_LCG_SEED;
  for (let i = 4; i < endOffset; i += 1) {
    buf[i] ^= state & 0xff;
    state = ((((state << 3) >>> 0) + FINFO_LCG_ADD) ^ (state >>> 16)) >>> 0;
  }
}

export function isHikariSkyFinfoPayload(val: unknown): val is HikariSkyFinfoPayload {
  return (
    isPlainObject(val) &&
    Object.hasOwn(val, '$type') &&
    val.$type === 'GameGflagMapInfo' &&
    Object.hasOwn(val, 'flag_map') &&
    Array.isArray(val.flag_map)
  );
}

export function decodeHikariSkyFinfo(
  rawBytes: Buffer,
  options?: Pick<SaveCodecOptions, 'maxBufferSizeBytes' | 'allowLargeSaves'>
): HikariSkyFinfoPayload {
  const maxBytes = resolveMaxDecompressedBytes(options);
  if (maxBytes !== undefined && rawBytes.length > maxBytes) {
    throw new SaveCodecError(
      formatSaveTooLargeCodecMessage(rawBytes.length, maxBytes, 'Unity binary save'),
      'DECOMPRESSION_FAILED'
    );
  }

  if (rawBytes.length < 8) {
    throw new SaveCodecError(
      `Invalid finfo.bin header: buffer length ${rawBytes.length} is shorter than expected minimum header length 8`,
      'PARSE_FAILED'
    );
  }

  const num = (rawBytes.readUInt32LE(0) ^ FINFO_HEADER_XOR) >>> 0;
  if (num !== rawBytes.length) {
    throw new SaveCodecError(
      `Invalid finfo.bin header length: expected ${rawBytes.length} bytes, header declared ${num}`,
      'PARSE_FAILED'
    );
  }

  const decBytes = Buffer.from(rawBytes);
  xorFinfoPayloadInPlace(decBytes, num);

  let pos = 4;
  const count = decBytes.readUInt32LE(pos);
  pos += 4;

  if (count > MAX_FINFO_FLAGS) {
    throw new SaveCodecError(
      `Invalid finfo.bin flag count ${count} at offset ${pos} exceeds limit ${MAX_FINFO_FLAGS} (buffer length ${num})`,
      'PARSE_FAILED'
    );
  }

  if (count > Math.floor((num - pos) / 4)) {
    throw new SaveCodecError(
      `Truncated finfo.bin flag table: count ${count} at offset ${pos} exceeds remaining bytes ${num - pos} (buffer length ${num})`,
      'PARSE_FAILED'
    );
  }

  const flagsList: string[] = [];
  for (let j = 0; j < count; j += 1) {
    if (pos + 4 > num) {
      throw new SaveCodecError(
        `Truncated finfo.bin flag length prefix at index ${j}, offset ${pos} (buffer length ${num})`,
        'PARSE_FAILED'
      );
    }
    const nlen = decBytes.readUInt32LE(pos);
    pos += 4;
    if (nlen > MAX_FINFO_STRING_BYTES || nlen > num - pos) {
      throw new SaveCodecError(
        `Invalid finfo.bin flag string length ${nlen} at index ${j}, offset ${pos} (buffer length ${num})`,
        'PARSE_FAILED'
      );
    }
    const key = decBytes.toString('utf8', pos, pos + nlen);
    pos += nlen;
    flagsList.push(key);
  }

  return {
    $type: 'GameGflagMapInfo',
    flag_map: flagsList,
  };
}

export function encodeHikariSkyFinfo(
  jsonData: unknown,
  options?: Pick<SaveCodecOptions, 'maxBufferSizeBytes' | 'allowLargeSaves'>
): Buffer {
  if (!isPlainObject(jsonData)) {
    throw new SaveCodecError('Invalid finfo.bin payload: expected plain object', 'PARSE_FAILED');
  }

  for (const key of Object.keys(jsonData)) {
    if (isDangerousKey(key)) {
      throw new SaveCodecError(`Invalid finfo.bin payload key: dangerous key rejected`, 'PARSE_FAILED');
    }
  }

  if (!Object.hasOwn(jsonData, 'flag_map') || !Array.isArray(jsonData.flag_map)) {
    throw new SaveCodecError('Invalid finfo.bin payload: missing flag_map array', 'PARSE_FAILED');
  }

  const flagsList = jsonData.flag_map;
  if (flagsList.length > MAX_FINFO_FLAGS) {
    throw new SaveCodecError(
      `Invalid finfo.bin flag count ${flagsList.length} exceeds limit ${MAX_FINFO_FLAGS}`,
      'PARSE_FAILED'
    );
  }

  const flagLens: number[] = new Array<number>(flagsList.length);
  let totalBytes = 8;

  for (let j = 0; j < flagsList.length; j += 1) {
    const entry = flagsList[j];
    if (typeof entry !== 'string') {
      throw new SaveCodecError(
        `Invalid finfo.bin flag entry at index ${j}: expected string`,
        'PARSE_FAILED'
      );
    }
    const flagLen = Buffer.byteLength(entry, 'utf8');
    if (flagLen > MAX_FINFO_STRING_BYTES) {
      throw new SaveCodecError(
        `Invalid finfo.bin flag string length ${flagLen} at index ${j}: exceeds limit ${MAX_FINFO_STRING_BYTES}`,
        'PARSE_FAILED'
      );
    }
    flagLens[j] = flagLen;
    totalBytes += 4 + flagLen;
    if (!Number.isSafeInteger(totalBytes) || totalBytes > 0xffffffff) {
      throw new SaveCodecError(
        `finfo.bin encoded size overflow at flag index ${j} (totalBytes ${totalBytes})`,
        'PARSE_FAILED'
      );
    }
  }

  const maxBytes = resolveMaxDecompressedBytes(options);
  if (maxBytes !== undefined && totalBytes > maxBytes) {
    throw new SaveCodecError(
      formatSaveTooLargeCodecMessage(totalBytes, maxBytes, 'Unity binary save'),
      'DECOMPRESSION_FAILED'
    );
  }

  const out = Buffer.alloc(totalBytes);
  out.writeUInt32LE(flagsList.length >>> 0, 4);

  let pos = 8;
  for (let j = 0; j < flagsList.length; j += 1) {
    const flag = flagsList[j] as string;
    const flagLen = flagLens[j];
    out.writeUInt32LE(flagLen >>> 0, pos);
    pos += 4;
    pos += out.write(flag, pos, flagLen, 'utf8');
  }

  out.writeUInt32LE((totalBytes ^ FINFO_HEADER_XOR) >>> 0, 0);
  xorFinfoPayloadInPlace(out, totalBytes);
  return out;
}
