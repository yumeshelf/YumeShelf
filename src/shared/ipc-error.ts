import type { AddonErrorCode } from '@yumeshelf/addons';
import type { SaveCodecErrorCode } from '@yumeshelf/engine/types';
import type { I18nErrorCode } from '@yumeshelf/i18n';
import type { LibraryErrorCode } from '@yumeshelf/library';
import type { TranslationErrorCode } from '@yumeshelf/translator/types';

export type IpcErrorDomain = 'engine' | 'translator' | 'addons' | 'i18n' | 'library' | 'ipc';

export type IpcTransportErrorCode =
  | 'IPC_DISALLOWED_SENDER_FRAME'
  | 'IPC_INVALID_PAYLOAD'
  | 'IPC_UNAUTHORIZED_PATH'
  | 'IPC_SERVICE_UNAVAILABLE'
  | 'IPC_ABORTED'
  | 'IPC_INTERNAL_ERROR';

export type IpcErrorCode =
  | SaveCodecErrorCode
  | 'SAVE_TOO_LARGE'
  | TranslationErrorCode
  | AddonErrorCode
  | I18nErrorCode
  | LibraryErrorCode
  | IpcTransportErrorCode;

export interface IpcErrorMeta {
  readonly actualBytes?: number | null;
  readonly limitBytes?: number;
  readonly actualVisits?: number | null;
  readonly limitVisits?: number;
  readonly missingPairs?: readonly string[];
  readonly collisionPaths?: readonly string[];
}

export interface SerializedIpcError {
  readonly code: IpcErrorCode;
  readonly domain: IpcErrorDomain;
  readonly message: string;
  readonly name: string;
  readonly meta?: IpcErrorMeta;
}

export type IpcWireResponse<T> =
  | { readonly __yumeshelfIpc: 'ok'; readonly data: T }
  | { readonly __yumeshelfIpc: 'err'; readonly error: SerializedIpcError };

export const VALID_TRANSLATION_ERROR_CODES: ReadonlySet<TranslationErrorCode> =
  new Set<TranslationErrorCode>([
    'AUTH_FAILED',
    'RATE_LIMITED',
    'QUOTA_EXCEEDED',
    'INVALID_ENDPOINT',
    'INVALID_RESPONSE',
    'TIMEOUT',
    'NETWORK_ERROR',
    'UPSTREAM_ERROR',
    'ABORTED',
    'MODEL_MISSING',
    'WORKER_CRASHED',
  ]);

export class IpcDomainError extends Error {
  readonly code: IpcErrorCode;
  readonly domain: IpcErrorDomain;
  readonly meta?: IpcErrorMeta;

  constructor(serialized: SerializedIpcError) {
    super(serialized.message);
    this.name =
      serialized.code === 'IPC_ABORTED' || serialized.name === 'AbortError'
        ? 'AbortError'
        : 'IpcDomainError';
    this.code = serialized.code;
    this.domain = serialized.domain;
    this.meta = serialized.meta;
    Object.setPrototypeOf(this, IpcDomainError.prototype);
  }
}

export function isIpcDomainError(err: unknown): err is IpcDomainError {
  return err instanceof IpcDomainError;
}
