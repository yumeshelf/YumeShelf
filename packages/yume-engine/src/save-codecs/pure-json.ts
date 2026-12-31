import {
  SaveCodecError,
  formatSaveTooLargeCodecMessage,
  resolveMaxDecompressedBytes,
} from './errors.js';
import {
  applyJsonIntegritySeal,
  formatJsonWithFormatting,
  probeAndAttachJsonIntegritySeal,
  readJsonIntegritySealMeta,
} from './json-integrity-seal.js';
import { safeJsonParse, sanitizeDeep } from './sanitize.js';
import type { SaveCodecContext } from '../types.js';
import { safeLog } from './schema/index.js';

export class PureJsonSaveCodec {
  static decode(rawData: Buffer, context?: SaveCodecContext): any {
    const maxBytes = resolveMaxDecompressedBytes(context?.options);
    if (maxBytes !== undefined && rawData && rawData.length > maxBytes) {
      throw new SaveCodecError(
        formatSaveTooLargeCodecMessage(rawData.length, maxBytes, 'Pure JSON save payload'),
        'DECOMPRESSION_FAILED'
      );
    }
    try {
      const text = rawData.toString('utf8');
      const data = safeJsonParse(text);
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        data.$type = 'PureJsonSave';
        probeAndAttachJsonIntegritySeal(data, text);
      }
      return data;
    } catch (err: any) {
      safeLog(context?.options?.logger, 'error', 'Failed to parse Pure JSON save', {
        error: err?.message ?? String(err),
      });
      if (err instanceof SaveCodecError) throw err;
      throw new SaveCodecError(`Failed to parse Pure JSON save: ${err.message}`, 'PARSE_FAILED', {
        cause: err,
      });
    }
  }

  static encode(jsonData: any, context?: SaveCodecContext): Buffer {
    try {
      const sealMeta = readJsonIntegritySealMeta(jsonData);
      const cleanData = sanitizeDeep(jsonData);
      if (cleanData && typeof cleanData === 'object') {
        delete cleanData.$type;
        delete cleanData._userMappings;
      }
      const finalData =
        sealMeta && cleanData && typeof cleanData === 'object' && !Array.isArray(cleanData)
          ? applyJsonIntegritySeal(cleanData, sealMeta)
          : cleanData;
      const output = sealMeta
        ? formatJsonWithFormatting(finalData, sealMeta)
        : JSON.stringify(finalData);
      return Buffer.from(output, 'utf8');
    } catch (err: any) {
      safeLog(context?.options?.logger, 'error', 'Failed to encode Pure JSON save', {
        error: err?.message ?? String(err),
      });
      if (err instanceof SaveCodecError) throw err;
      throw new SaveCodecError(`Failed to encode Pure JSON save: ${err.message}`, 'PARSE_FAILED', {
        cause: err,
      });
    }
  }
}
