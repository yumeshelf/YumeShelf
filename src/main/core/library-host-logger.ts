import { isSensitiveLogKey, type LibraryLogger } from '@yumeshelf/library';
import { isSafeRecordKey } from '@yumeshelf/library/identity';
import { redactSecrets } from '@yumeshelf/translator';
import {
  extractSanitizedCauseChain,
  sanitizeUserPaths,
  type SanitizedErrorRecord,
} from '../../shared/path-sanitizer';

export interface LibraryHostLoggerOptions {
  readonly target?: Partial<Pick<Console, 'debug' | 'info' | 'warn' | 'error'>>;
}

function sanitizeText(value: string): string {
  return sanitizeUserPaths(redactSecrets(value));
}

function sanitizeErrorRecord(record: SanitizedErrorRecord): SanitizedErrorRecord {
  const sanitized: SanitizedErrorRecord = {
    ...(record.name !== undefined ? { name: record.name } : {}),
    message: sanitizeText(record.message),
    ...(record.stack !== undefined ? { stack: sanitizeText(record.stack) } : {}),
  };
  return sanitized;
}

function sanitizeErrorChain(err: unknown): SanitizedErrorRecord[] {
  return extractSanitizedCauseChain(err).map(sanitizeErrorRecord);
}

function sanitizeContextValue(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') {
    return sanitizeText(value);
  }
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  if (value instanceof Error) {
    seen.add(value);
    return sanitizeErrorChain(value);
  }
  if (Array.isArray(value)) {
    seen.add(value);
    return value.map((item) => sanitizeContextValue(item, seen));
  }
  seen.add(value);
  const out: Record<string, unknown> = {};
  for (const [key, entryValue] of Object.entries(value)) {
    if (!isSafeRecordKey(key)) continue;
    if (isSensitiveLogKey(key)) {
      out[key] = '[REDACTED]';
      continue;
    }
    if (key === 'error') {
      if (typeof entryValue === 'string') {
        const redacted = redactSecrets(entryValue);
        out.error = sanitizeUserPaths(redacted);
        out.errorChain = sanitizeErrorChain(redacted);
      } else if (entryValue !== undefined) {
        out.errorChain = sanitizeErrorChain(entryValue);
      }
      continue;
    }
    if (key === 'rollbackError' || key === 'rollbackErr') {
      if (entryValue !== undefined) {
        out.rollbackErrorChain = sanitizeErrorChain(entryValue);
      }
      continue;
    }
    if (key === 'originalError') {
      if (entryValue !== undefined) {
        out.originalErrorChain = sanitizeErrorChain(entryValue);
      }
      continue;
    }
    if (key === 'backupError') {
      if (entryValue !== undefined) {
        out.backupErrorChain = sanitizeErrorChain(entryValue);
      }
      continue;
    }
    if (key === 'cause') {
      if (entryValue !== undefined) {
        out.cause = sanitizeErrorChain(entryValue);
      }
      continue;
    }
    out[key] = sanitizeContextValue(entryValue, seen);
  }
  return out;
}

function sanitizeContext(
  context: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  return sanitizeContextValue(context, new WeakSet<object>()) as Record<string, unknown>;
}

export function createSanitizedLibraryHostLogger(
  options: LibraryHostLoggerOptions = {}
): LibraryLogger {
  const target = options.target ?? console;

  const emit = (
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    context?: Readonly<Record<string, unknown>>
  ): void => {
    const fn = target[level];
    if (typeof fn !== 'function') return;
    try {
      const safeMessage = sanitizeText(message);
      if (context !== undefined) {
        fn.call(target, safeMessage, sanitizeContext(context));
      } else {
        fn.call(target, safeMessage);
      }
    } catch {
      // Telemetry/console sink outages must never crash domain logic
    }
  };

  return {
    debug(message, context) {
      emit('debug', message, context);
    },
    info(message, context) {
      emit('info', message, context);
    },
    warn(message, context) {
      emit('warn', message, context);
    },
    error(message, context) {
      emit('error', message, context);
    },
  };
}
