export type I18nErrorCode =
  | 'INVALID_LANGUAGE_CODE'
  | 'PACK_NOT_FOUND'
  | 'INVALID_MANIFEST'
  | 'INVALID_PACK_PAYLOAD'
  | 'CHECKSUM_MISMATCH'
  | 'MIN_APP_VERSION_UNMET'
  | 'NETWORK_ERROR';

export interface I18nErrorOptions {
  readonly cause?: unknown;
  readonly offline?: boolean; // populated only for NETWORK_ERROR
}

const I18N_ERROR_BRAND = Symbol.for('@yumeshelf/i18n/I18nError');
const INSPECT_CUSTOM = Symbol.for('nodejs.util.inspect.custom');

export class I18nError extends Error {
  readonly [I18N_ERROR_BRAND] = true;
  readonly code: I18nErrorCode;
  readonly offline?: boolean;

  constructor(code: I18nErrorCode, message: string, options?: I18nErrorOptions) {
    super(message, options);
    this.name = 'I18nError';
    this.code = code;
    if (options?.offline !== undefined) {
      this.offline = options.offline;
    }
  }

  static [Symbol.hasInstance](instance: unknown): boolean {
    return (
      typeof instance === 'object' &&
      instance !== null &&
      I18N_ERROR_BRAND in instance
    );
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      ...(this.offline !== undefined ? { offline: this.offline } : {}),
    };
  }

  [INSPECT_CUSTOM](): Record<string, unknown> {
    return this.toJSON();
  }
}
