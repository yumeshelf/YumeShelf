import {
  SaveCodecError,
  formatSaveTooLargeCodecMessage,
  resolveMaxDecompressedBytes,
} from './errors.js';
import { safeLog } from './safe-log.js';
import { isDotNetBinaryFormatterMagic, isHikariSkyFinfoMagic } from './binary-magic.js';
import {
  NRBF_WIRE_META,
  attachNrbfWireMeta,
  decodeNrbf,
  encodeNrbfFromTemplate,
  type NrbfWireMeta,
} from './nrbf-ast.js';
import {
  decodeHikariSkyFinfo,
  encodeHikariSkyFinfo,
  isHikariSkyFinfoPayload,
} from './hikari-sky-finfo.js';
import type { SaveCodecContext } from '../types.js';

function getSafeFileName(rawName?: string): string | undefined {
  if (typeof rawName !== 'string') {
    return undefined;
  }
  const base = rawName.trim().replace(/\\/g, '/').split('/').pop();
  return base && base.length > 0 ? base : undefined;
}

function readNrbfWireMeta(jsonData: unknown): NrbfWireMeta | undefined {
  if (jsonData === null || typeof jsonData !== 'object') {
    return undefined;
  }
  const raw = (jsonData as Record<PropertyKey, unknown>)[NRBF_WIRE_META];
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const candidate = raw as Partial<NrbfWireMeta>;
  if (
    (candidate.kind !== 'nrbf' && candidate.kind !== 'finfo') ||
    !Buffer.isBuffer(candidate.rawBuffer) ||
    candidate.rawBuffer.length === 0
  ) {
    return undefined;
  }
  return {
    kind: candidate.kind,
    rawBuffer: candidate.rawBuffer,
  };
}

export class UnityBinaryFormatterSaveCodec {
  /**
   * Decodes Unity BinaryFormatter (MS-NRBF) or Hikari Sky XOR-LCG `finfo` save data
   * in memory using pure TypeScript.
   */
  static async decode(
    rawBuffer: Buffer,
    context?: SaveCodecContext
  ): Promise<any> {
    const safeFileName = getSafeFileName(context?.fileName);
    try {
      if (!Buffer.isBuffer(rawBuffer)) {
        throw new SaveCodecError(
          'Invalid Unity binary save input: expected Buffer',
          'PARSE_FAILED'
        );
      }

      const maxBytes = resolveMaxDecompressedBytes(context?.options);
      if (maxBytes !== undefined && rawBuffer.length > maxBytes) {
        throw new SaveCodecError(
          formatSaveTooLargeCodecMessage(rawBuffer.length, maxBytes, 'Unity binary save'),
          'DECOMPRESSION_FAILED'
        );
      }

      const isFinfoByName =
        safeFileName !== undefined && safeFileName.toLowerCase().includes('finfo');

      if (!isDotNetBinaryFormatterMagic(rawBuffer) && (isHikariSkyFinfoMagic(rawBuffer) || isFinfoByName)) {
        const decodedFinfo = decodeHikariSkyFinfo(rawBuffer, context?.options);
        attachNrbfWireMeta(decodedFinfo, {
          kind: 'finfo',
          rawBuffer: Buffer.from(rawBuffer),
        });
        return decodedFinfo;
      }

      return decodeNrbf(rawBuffer, context?.options);
    } catch (err: unknown) {
      safeLog(context?.options?.logger, 'error', 'Failed to decode Unity binary save', {
        ...(safeFileName !== undefined ? { fileName: safeFileName } : {}),
        error: err instanceof Error ? err.message : String(err),
        ...(err instanceof SaveCodecError ? { code: err.code } : {}),
      });
      if (err instanceof SaveCodecError) {
        throw err;
      }
      throw new SaveCodecError(
        `Failed to decode Unity binary save: ${err instanceof Error ? err.message : String(err)}`,
        'PARSE_FAILED',
        { cause: err }
      );
    }
  }

  /**
   * Encodes structured JSON back into Unity BinaryFormatter (MS-NRBF) or Hikari Sky
   * XOR-LCG `finfo` save format in memory using pure TypeScript.
   */
  static async encode(
    jsonData: any,
    context?: SaveCodecContext
  ): Promise<Buffer> {
    const safeFileName = getSafeFileName(context?.fileName);
    try {
      const meta = readNrbfWireMeta(jsonData);
      if (meta) {
        if (meta.kind === 'finfo') {
          const maxBytes = resolveMaxDecompressedBytes(context?.options);
          if (maxBytes !== undefined && meta.rawBuffer.length > maxBytes) {
            throw new SaveCodecError(
              formatSaveTooLargeCodecMessage(meta.rawBuffer.length, maxBytes, 'Unity binary save'),
              'DECOMPRESSION_FAILED'
            );
          }
          return encodeHikariSkyFinfo(jsonData, context?.options);
        }
        return encodeNrbfFromTemplate(meta.rawBuffer, jsonData, context?.options);
      }

      const originalBuffer = context?.options?.originalBuffer;
      if (Buffer.isBuffer(originalBuffer) && originalBuffer.length > 0) {
        const maxBytes = resolveMaxDecompressedBytes(context?.options);
        if (maxBytes !== undefined && originalBuffer.length > maxBytes) {
          throw new SaveCodecError(
            formatSaveTooLargeCodecMessage(originalBuffer.length, maxBytes, 'Unity binary save'),
            'DECOMPRESSION_FAILED'
          );
        }
        if (isHikariSkyFinfoMagic(originalBuffer)) {
          return encodeHikariSkyFinfo(jsonData, context?.options);
        }
        return encodeNrbfFromTemplate(originalBuffer, jsonData, context?.options);
      }

      if (isHikariSkyFinfoPayload(jsonData)) {
        return encodeHikariSkyFinfo(jsonData, context?.options);
      }

      throw new SaveCodecError(
        'Cannot encode MS-NRBF save without original buffer or NRBF wire metadata',
        'PARSE_FAILED'
      );
    } catch (err: unknown) {
      safeLog(context?.options?.logger, 'error', 'Failed to encode Unity binary save', {
        ...(safeFileName !== undefined ? { fileName: safeFileName } : {}),
        error: err instanceof Error ? err.message : String(err),
        ...(err instanceof SaveCodecError ? { code: err.code } : {}),
      });
      if (err instanceof SaveCodecError) {
        throw err;
      }
      throw new SaveCodecError(
        `Failed to encode Unity binary save: ${err instanceof Error ? err.message : String(err)}`,
        'PARSE_FAILED',
        { cause: err }
      );
    }
  }
}
