import { isSensitiveLogKey } from './logger.js';

export type LibraryErrorCode =
  | 'INVALID_ARGUMENT'
  | 'INVALID_STATE'
  | 'NOT_FOUND'
  | 'MAX_DEPTH_EXCEEDED'
  | 'STORAGE_READ_FAILED'
  | 'STORAGE_WRITE_FAILED'
  | 'STORAGE_DEGRADED'
  | 'MIGRATION_FAILED'
  | 'IO_ERROR'
  | 'ABORTED';

export interface LibraryErrorOptions {
  readonly cause?: unknown;
  readonly context?: Readonly<Record<string, unknown>>;
}

const LIBRARY_ERROR_MARKER = Symbol.for('@yumeshelf/library.LibraryError');
const INSPECT_CUSTOM = Symbol.for('nodejs.util.inspect.custom');
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function redactValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (value instanceof Error) {
    const record: Record<string, unknown> = {
      name: value.name,
      message: value.message,
    };
    if (value.stack !== undefined) {
      record.stack = value.stack;
    }
    if (value.cause !== undefined) {
      record.cause = redactValue(value.cause, seen);
    }
    return record;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (DANGEROUS_KEYS.has(k)) continue;
    if (isSensitiveLogKey(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactValue(v, seen);
    }
  }
  return out;
}

export class LibraryError extends Error {
  readonly code: LibraryErrorCode;
  readonly context?: Readonly<Record<string, unknown>>;
  readonly [LIBRARY_ERROR_MARKER] = true;

  constructor(code: LibraryErrorCode, message: string, options?: LibraryErrorOptions) {
    super(
      message,
      options?.cause !== undefined ? { cause: options.cause } : undefined
    );
    this.name = 'LibraryError';
    this.code = code;
    if (options?.context !== undefined) {
      this.context = Object.freeze({ ...options.context });
    }
  }

  static [Symbol.hasInstance](instance: unknown): boolean {
    if (typeof instance !== 'object' || instance === null) {
      return false;
    }
    return (
      LIBRARY_ERROR_MARKER in instance &&
      (instance as Record<symbol, unknown>)[LIBRARY_ERROR_MARKER] === true
    );
  }

  toJSON(): Record<string, unknown> {
    const json: Record<string, unknown> = {
      name: this.name,
      code: this.code,
      message: this.message,
    };
    if (this.context !== undefined) {
      json.context = redactValue(this.context);
    }
    if (this.cause !== undefined) {
      json.cause = redactValue(this.cause);
    }
    return json;
  }

  [INSPECT_CUSTOM](): Record<string, unknown> {
    return this.toJSON();
  }
}
