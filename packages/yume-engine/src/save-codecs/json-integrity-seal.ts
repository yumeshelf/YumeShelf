/**
 * Self-verifying JSON integrity envelope detection and re-signing helper.
 *
 * Known Limitations:
 * - Salted hashes and HMACs (whose secret is not present in the save file) are not detected or re-signed.
 * - Custom post-hash transforms, obfuscation, and truncated/partial hash slices are not supported.
 * - Non-JS-canonical serialization (such as Unity `JsonUtility` emitting integer-valued floats as `1.0`
 *   while `JSON.stringify` emits `1`, or custom key-order sorters) can fail exact-string verification
 *   even when the stored digest is valid.
 * - Game-level semantic invariants (for example stat bounds or cross-collection consistency) are
 *   outside codec scope.
 * - Cross-file backup/slot mirroring (for example main save vs slot backup copies) is outside codec scope.
 */
import * as crypto from 'node:crypto';
import { isDangerousKey, isPlainObject } from './sanitize.js';

export const JSON_INTEGRITY_SEAL_META = Symbol.for('yumeshelf.jsonIntegritySeal.wireMeta');
export const MAX_INTEGRITY_PROBE_BYTES = 16 * 1024 * 1024;
export const MAX_INTEGRITY_CANDIDATE_KEYS = 32;
export const MAX_INTEGRITY_SIBLING_TARGETS = 16;
export const MAX_INTEGRITY_HASH_ATTEMPTS = 64;

export type JsonIntegrityAlgorithm = 'md5' | 'sha1' | 'sha256' | 'crc32';
export type JsonIntegrityEncoding = 'hex-lower' | 'hex-upper' | 'base64';

export interface JsonFormatting {
  readonly lineEnding: '\r\n' | '\n';
  readonly indent: number | string | null;
  readonly trailingNewline: boolean;
  readonly hasBom: boolean;
}

export interface JsonIntegritySealMeta extends JsonFormatting {
  readonly hashKey: string;
  readonly target: 'sibling' | 'self-omit';
  readonly payloadKey?: string;
  readonly algorithm: JsonIntegrityAlgorithm;
  readonly encoding: JsonIntegrityEncoding;
  readonly hashIndent: number | string | null;
  readonly hashLineEnding: '\r\n' | '\n';
}

export interface JsonIntegrityProbeOptions {
  readonly stringify?: (value: unknown, indent?: number | string | null) => string;
  readonly hasBom?: boolean;
  readonly byteLength?: number;
  readonly maxCandidateKeys?: number;
  readonly maxSiblingTargets?: number;
  readonly maxHashAttempts?: number;
}

interface DigestFormatMatch {
  readonly algorithm: JsonIntegrityAlgorithm;
  readonly encoding: JsonIntegrityEncoding;
}

interface CandidateEntry {
  readonly key: string;
  readonly value: string;
  readonly hinted: boolean;
  readonly formats: readonly DigestFormatMatch[];
}

interface HashFormatVariant {
  readonly hashIndent: number | string | null;
  readonly hashLineEnding: '\r\n' | '\n';
}

const HEX_MD5_RE = /^[0-9a-fA-F]{32}$/;
const HEX_SHA1_RE = /^[0-9a-fA-F]{40}$/;
const HEX_SHA256_RE = /^[0-9a-fA-F]{64}$/;
const HEX_CRC32_RE = /^[0-9a-fA-F]{8}$/;

const B64_MD5_RE = /^[A-Za-z0-9+/]{22}==$/;
const B64_SHA1_RE = /^[A-Za-z0-9+/]{27}=$/;
const B64_SHA256_RE = /^[A-Za-z0-9+/]{43}=$/;

const CRC_KEY_HINT_RE = /crc|checksum|cksum/i;
const HASH_KEY_HINT_RE = /hash|sha|md5|crc|checksum|cksum|sig|digest/i;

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

function defaultJsonStringify(value: unknown, indent?: number | string | null): string {
  return JSON.stringify(value, null, indent ?? undefined);
}

function sanitizeCap(value: number | undefined, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return fallback;
}

function crc32Bytes(input: Buffer): Buffer {
  let crc = 0xffffffff;
  for (let i = 0; i < input.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ input[i]) & 0xff] ^ (crc >>> 8);
  }
  const out = Buffer.allocUnsafe(4);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0);
  return out;
}

function computeDigest(
  payloadText: string,
  algorithm: JsonIntegrityAlgorithm,
  encoding: JsonIntegrityEncoding
): string {
  const bytes = Buffer.from(payloadText, 'utf8');
  const rawDigest =
    algorithm === 'crc32'
      ? crc32Bytes(bytes)
      : crypto.createHash(algorithm).update(bytes).digest();

  if (encoding === 'hex-lower') {
    return rawDigest.toString('hex');
  }
  if (encoding === 'hex-upper') {
    return rawDigest.toString('hex').toUpperCase();
  }
  return rawDigest.toString('base64');
}

function resolveHexCaseEncoding(value: string): 'hex-lower' | 'hex-upper' | null {
  if (value === value.toLowerCase()) {
    return 'hex-lower';
  }
  if (value === value.toUpperCase()) {
    return 'hex-upper';
  }
  return null;
}

function matchDigestFormats(key: string, value: string): DigestFormatMatch[] {
  const len = value.length;
  if (len === 8) {
    if (CRC_KEY_HINT_RE.test(key) && HEX_CRC32_RE.test(value)) {
      const encoding = resolveHexCaseEncoding(value);
      if (encoding) {
        return [{ algorithm: 'crc32', encoding }];
      }
    }
    return [];
  }

  if (len === 24) {
    return B64_MD5_RE.test(value) ? [{ algorithm: 'md5', encoding: 'base64' }] : [];
  }
  if (len === 28) {
    return B64_SHA1_RE.test(value) ? [{ algorithm: 'sha1', encoding: 'base64' }] : [];
  }
  if (len === 32) {
    if (HEX_MD5_RE.test(value)) {
      const encoding = resolveHexCaseEncoding(value);
      if (encoding) {
        return [{ algorithm: 'md5', encoding }];
      }
    }
    return [];
  }
  if (len === 40) {
    if (HEX_SHA1_RE.test(value)) {
      const encoding = resolveHexCaseEncoding(value);
      if (encoding) {
        return [{ algorithm: 'sha1', encoding }];
      }
    }
    return [];
  }
  if (len === 44) {
    return B64_SHA256_RE.test(value) ? [{ algorithm: 'sha256', encoding: 'base64' }] : [];
  }
  if (len === 64) {
    if (HEX_SHA256_RE.test(value)) {
      const encoding = resolveHexCaseEncoding(value);
      if (encoding) {
        return [{ algorithm: 'sha256', encoding }];
      }
    }
    return [];
  }

  return [];
}

function normalizeLineEndings(text: string, lineEnding: '\r\n' | '\n'): string {
  return lineEnding === '\r\n' ? text.replace(/\r?\n/g, '\r\n') : text;
}

export function detectJsonFormatting(text: string): JsonFormatting {
  const hasBom = text.charCodeAt(0) === 0xfeff;
  const lineEnding: '\r\n' | '\n' = text.includes('\r\n') ? '\r\n' : '\n';
  const trailingNewline = text.endsWith('\n');
  let indent: number | string | null = null;

  const firstNewline = text.indexOf('\n');
  if (firstNewline !== -1 && firstNewline + 1 < text.length) {
    const rest = text.slice(firstNewline + 1);
    const tabMatch = /^(\t+)/.exec(rest);
    if (tabMatch) {
      indent = '\t';
    } else {
      const spaceMatch = /^( +)/.exec(rest);
      if (spaceMatch) {
        indent = Math.min(spaceMatch[1].length, 8);
      }
    }
  }

  return { lineEnding, indent, trailingNewline, hasBom };
}

export function formatJsonWithFormatting(
  value: unknown,
  formatting: JsonFormatting,
  stringifyFn: (value: unknown, indent?: number | string | null) => string = defaultJsonStringify
): string {
  let jsonText = stringifyFn(value, formatting.indent);
  if (formatting.lineEnding === '\r\n') {
    jsonText = jsonText.replace(/\r?\n/g, '\r\n');
  }
  if (formatting.trailingNewline) {
    jsonText += formatting.lineEnding;
  }
  if (formatting.hasBom) {
    jsonText = `\uFEFF${jsonText}`;
  }
  return jsonText;
}

export function readJsonIntegritySealMeta(data: unknown): JsonIntegritySealMeta | undefined {
  if (!data || typeof data !== 'object') {
    return undefined;
  }
  const meta = (data as Record<symbol, unknown>)[JSON_INTEGRITY_SEAL_META];
  if (!meta || typeof meta !== 'object') {
    return undefined;
  }
  return meta as JsonIntegritySealMeta;
}

function attachSealMeta<T extends object>(target: T, meta: JsonIntegritySealMeta): T {
  Object.defineProperty(target, JSON_INTEGRITY_SEAL_META, {
    value: Object.freeze(meta),
    enumerable: false,
    configurable: true,
    writable: false,
  });
  return target;
}

export function probeAndAttachJsonIntegritySeal<T>(
  target: T,
  rawText: string,
  options?: JsonIntegrityProbeOptions
): T {
  if (!isPlainObject(target) || typeof rawText !== 'string') {
    return target;
  }

  const byteLength =
    typeof options?.byteLength === 'number' &&
    Number.isFinite(options.byteLength) &&
    options.byteLength >= 0
      ? options.byteLength
      : Buffer.byteLength(rawText, 'utf8');
  if (byteLength > MAX_INTEGRITY_PROBE_BYTES) {
    return target;
  }

  const maxCandidateKeys = sanitizeCap(options?.maxCandidateKeys, MAX_INTEGRITY_CANDIDATE_KEYS);
  const maxSiblingTargets = sanitizeCap(options?.maxSiblingTargets, MAX_INTEGRITY_SIBLING_TARGETS);
  const maxHashAttempts = sanitizeCap(options?.maxHashAttempts, MAX_INTEGRITY_HASH_ATTEMPTS);
  if (maxCandidateKeys === 0 || maxHashAttempts === 0) {
    return target;
  }

  const keys = Object.keys(target);
  const hintedCandidates: CandidateEntry[] = [];
  const otherCandidates: CandidateEntry[] = [];

  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (isDangerousKey(key)) {
      continue;
    }
    const val = target[key];
    if (typeof val !== 'string') {
      continue;
    }
    const formats = matchDigestFormats(key, val);
    if (formats.length === 0) {
      continue;
    }
    const hinted = HASH_KEY_HINT_RE.test(key);
    const entry: CandidateEntry = { key, value: val, hinted, formats };
    if (hinted) {
      hintedCandidates.push(entry);
    } else {
      otherCandidates.push(entry);
    }
  }

  if (hintedCandidates.length === 0 && otherCandidates.length === 0) {
    return target;
  }

  const candidates = hintedCandidates.concat(otherCandidates).slice(0, maxCandidateKeys);
  const stringifyFn = options?.stringify ?? defaultJsonStringify;
  const detectedFmt = detectJsonFormatting(rawText);
  const outerFmt: JsonFormatting = {
    lineEnding: detectedFmt.lineEnding,
    indent: detectedFmt.indent,
    trailingNewline: detectedFmt.trailingNewline,
    hasBom: options?.hasBom ?? detectedFmt.hasBom,
  };

  const variants: HashFormatVariant[] = [{ hashIndent: null, hashLineEnding: '\n' }];
  if (outerFmt.indent !== null || outerFmt.lineEnding === '\r\n') {
    variants.push({ hashIndent: outerFmt.indent, hashLineEnding: outerFmt.lineEnding });
  }

  let attempts = 0;

  for (let c = 0; c < candidates.length; c += 1) {
    const candidate = candidates[c];

    // 1. Sibling plain-object or array targets
    if (maxSiblingTargets > 0) {
      const siblingKeys: string[] = [];
      for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i];
        if (key === candidate.key || isDangerousKey(key)) {
          continue;
        }
        const val = target[key];
        if (isPlainObject(val) || Array.isArray(val)) {
          siblingKeys.push(key);
        }
      }

      const boundedSiblings = siblingKeys.slice(0, maxSiblingTargets);
      for (let s = 0; s < boundedSiblings.length; s += 1) {
        const payloadKey = boundedSiblings[s];
        const siblingVal = target[payloadKey];
        for (let v = 0; v < variants.length; v += 1) {
          if (attempts >= maxHashAttempts) {
            return target;
          }
          const variant = variants[v];
          let serialized: string;
          try {
            const rawSerialized = stringifyFn(siblingVal, variant.hashIndent);
            if (typeof rawSerialized !== 'string') {
              continue;
            }
            serialized = normalizeLineEndings(rawSerialized, variant.hashLineEnding);
          } catch {
            continue;
          }

          for (let f = 0; f < candidate.formats.length; f += 1) {
            if (attempts >= maxHashAttempts) {
              return target;
            }
            attempts += 1;
            const fmt = candidate.formats[f];
            const computed = computeDigest(serialized, fmt.algorithm, fmt.encoding);
            if (computed === candidate.value) {
              return attachSealMeta(target, {
                hashKey: candidate.key,
                target: 'sibling',
                payloadKey,
                algorithm: fmt.algorithm,
                encoding: fmt.encoding,
                hashIndent: variant.hashIndent,
                hashLineEnding: variant.hashLineEnding,
                lineEnding: outerFmt.lineEnding,
                indent: outerFmt.indent,
                trailingNewline: outerFmt.trailingNewline,
                hasBom: outerFmt.hasBom,
              });
            }
          }
        }
      }
    }

    // 2. Self-omit target (root object omitting hashKey, $type, _userMappings, and dangerous keys)
    const selfCopy: Record<string, unknown> = {};
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      if (
        key === candidate.key ||
        key === '$type' ||
        key === '_userMappings' ||
        isDangerousKey(key)
      ) {
        continue;
      }
      selfCopy[key] = target[key];
    }

    for (let v = 0; v < variants.length; v += 1) {
      if (attempts >= maxHashAttempts) {
        return target;
      }
      const variant = variants[v];
      let serialized: string;
      try {
        const rawSerialized = stringifyFn(selfCopy, variant.hashIndent);
        if (typeof rawSerialized !== 'string') {
          continue;
        }
        serialized = normalizeLineEndings(rawSerialized, variant.hashLineEnding);
      } catch {
        continue;
      }

      for (let f = 0; f < candidate.formats.length; f += 1) {
        if (attempts >= maxHashAttempts) {
          return target;
        }
        attempts += 1;
        const fmt = candidate.formats[f];
        const computed = computeDigest(serialized, fmt.algorithm, fmt.encoding);
        if (computed === candidate.value) {
          return attachSealMeta(target, {
            hashKey: candidate.key,
            target: 'self-omit',
            algorithm: fmt.algorithm,
            encoding: fmt.encoding,
            hashIndent: variant.hashIndent,
            hashLineEnding: variant.hashLineEnding,
            lineEnding: outerFmt.lineEnding,
            indent: outerFmt.indent,
            trailingNewline: outerFmt.trailingNewline,
            hasBom: outerFmt.hasBom,
          });
        }
      }
    }
  }

  return target;
}

export function applyJsonIntegritySeal<T>(
  cleanPayload: T,
  meta: JsonIntegritySealMeta,
  stringifyFn: (value: unknown, indent?: number | string | null) => string = defaultJsonStringify
): T {
  if (!isPlainObject(cleanPayload)) {
    return cleanPayload;
  }
  if (isDangerousKey(meta.hashKey) || !Object.hasOwn(cleanPayload, meta.hashKey)) {
    return cleanPayload;
  }

  let targetValue: unknown;
  if (meta.target === 'sibling') {
    if (
      typeof meta.payloadKey !== 'string' ||
      isDangerousKey(meta.payloadKey) ||
      !Object.hasOwn(cleanPayload, meta.payloadKey)
    ) {
      return cleanPayload;
    }
    const candidate = cleanPayload[meta.payloadKey];
    if (!isPlainObject(candidate) && !Array.isArray(candidate)) {
      return cleanPayload;
    }
    targetValue = candidate;
  } else {
    const selfCopy: Record<string, unknown> = {};
    const keys = Object.keys(cleanPayload);
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      if (
        key === meta.hashKey ||
        key === '$type' ||
        key === '_userMappings' ||
        isDangerousKey(key)
      ) {
        continue;
      }
      selfCopy[key] = cleanPayload[key];
    }
    targetValue = selfCopy;
  }

  const serialized = stringifyFn(targetValue, meta.hashIndent);
  if (typeof serialized !== 'string') {
    return cleanPayload;
  }
  const normalized = normalizeLineEndings(serialized, meta.hashLineEnding);
  const digest = computeDigest(normalized, meta.algorithm, meta.encoding);

  const cloned: Record<string, unknown> = { ...cleanPayload };
  cloned[meta.hashKey] = digest;
  return cloned as T;
}
