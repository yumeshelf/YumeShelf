import { DEFAULT_MAX_DECOMPRESSED_BYTES, type SaveCodecOptions } from '../types.js';

/**
 * Save Codec Domain Errors
 */

export type SaveCodecErrorCode =
  | 'CHECKSUM_FAILED'
  | 'DECOMPRESSION_FAILED'
  | 'PARSE_FAILED'
  | 'UNSUPPORTED_FORMAT'
  | 'PROCESS_TIMEOUT'
  | 'PROCESS_BUFFER_OVERFLOW'
  | 'PROCESS_EXECUTION_FAILED'
  | 'ES3_KEY_REQUIRED'
  | 'ES3_KEY_INVALID'
  | 'UNITY_AES_KEY_NOT_FOUND'
  | 'SAVE_VISIT_LIMIT_EXCEEDED';

export interface SaveVisitLimitMeta {
  readonly actualVisits: number | null;
  readonly limitVisits: number;
}

export class SaveCodecError extends Error {
  readonly code: SaveCodecErrorCode;
  readonly meta?: SaveVisitLimitMeta;

  constructor(
    message: string,
    code: SaveCodecErrorCode,
    options?: { cause?: unknown; meta?: SaveVisitLimitMeta }
  ) {
    super(message, options);
    this.name = 'SaveCodecError';
    this.code = code;
    if (options?.meta !== undefined) {
      this.meta = options.meta;
    }
    if (options && 'cause' in options && this.cause === undefined) {
      this.cause = options.cause;
    }
    Object.setPrototypeOf(this, SaveCodecError.prototype);
  }
}

export function resolveMaxDecompressedBytes(
  options?: Pick<SaveCodecOptions, 'maxBufferSizeBytes' | 'allowLargeSaves'>
): number | undefined {
  if (options?.allowLargeSaves === true || options?.maxBufferSizeBytes === Number.POSITIVE_INFINITY) {
    return undefined;
  }
  const rawMax = options?.maxBufferSizeBytes;
  if (typeof rawMax === 'number' && Number.isFinite(rawMax) && rawMax > 0) {
    return Math.trunc(rawMax);
  }
  return DEFAULT_MAX_DECOMPRESSED_BYTES;
}

export function formatSaveTooLargeCodecMessage(
  actualBytes: number | null | undefined,
  limitBytes: number,
  label = 'Save payload'
): string {
  const safeLimit =
    typeof limitBytes === 'number' && Number.isFinite(limitBytes) && limitBytes > 0
      ? Math.trunc(limitBytes)
      : DEFAULT_MAX_DECOMPRESSED_BYTES;
  const hasActual =
    typeof actualBytes === 'number' && Number.isFinite(actualBytes) && actualBytes >= 0;
  const actualToken = hasActual ? String(Math.trunc(actualBytes)) : 'unknown';
  return `SAVE_TOO_LARGE:${actualToken}:${safeLimit}: ${label} exceeds maximum allowed size (${safeLimit} bytes)`;
}

const DEFAULT_FALLBACK_VISIT_LIMIT = 100_000;
const SAVE_VISIT_LIMIT_RE = /SAVE_VISIT_LIMIT_EXCEEDED:(\d+|unknown):(\d+)/;

export function formatSaveVisitLimitError(
  actualVisits: number | null | undefined,
  limitVisits: number,
  label = 'Save schema traversal'
): string {
  const safeLimit =
    typeof limitVisits === 'number' &&
    Number.isFinite(limitVisits) &&
    Math.trunc(limitVisits) > 0
      ? Math.trunc(limitVisits)
      : DEFAULT_FALLBACK_VISIT_LIMIT;
  const hasActual =
    typeof actualVisits === 'number' &&
    Number.isFinite(actualVisits) &&
    Math.trunc(actualVisits) >= 0;
  const actualToken = hasActual ? String(Math.trunc(actualVisits)) : 'unknown';
  const detail = hasActual ? `${Math.trunc(actualVisits)} > ${safeLimit}` : `> ${safeLimit}`;
  return `SAVE_VISIT_LIMIT_EXCEEDED:${actualToken}:${safeLimit}: ${label} exceeded maximum node visit limit (${detail} nodes)`;
}

export function parseSaveVisitLimitError(message: unknown): SaveVisitLimitMeta | null {
  if (typeof message !== 'string') return null;
  const match = SAVE_VISIT_LIMIT_RE.exec(message);
  if (!match) return null;
  const actualVisits = match[1] === 'unknown' ? null : Number.parseInt(match[1], 10);
  const limitVisits = Number.parseInt(match[2], 10);
  if (!Number.isFinite(limitVisits) || limitVisits <= 0) return null;
  if (actualVisits !== null && !Number.isFinite(actualVisits)) return null;
  return { actualVisits, limitVisits };
}

export function isZlibBufferLimitError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'code' in err &&
      (err as { code?: unknown }).code === 'ERR_BUFFER_TOO_LARGE'
  );
}
