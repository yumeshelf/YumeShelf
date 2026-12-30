import { isAddonError, ShimFileCollisionError } from '@yumeshelf/addons';
import { parseSaveVisitLimitError, SaveCodecError } from '@yumeshelf/engine/types';
import { I18nError } from '@yumeshelf/i18n';
import { LibraryError } from '@yumeshelf/library';
import { redactSecrets, TranslationError } from '@yumeshelf/translator';
import type { IpcErrorMeta, SerializedIpcError } from '../../shared/ipc-error';
import {
  extractSanitizedCauseChain,
  sanitizeUserPaths,
  type SanitizedErrorRecord,
} from '../../shared/path-sanitizer';
import { parseSaveTooLargeError } from '../../shared/save-size-limit';
import { IpcIngressError } from './sender-guard';

const MAX_ERROR_CAUSE_DEPTH = 5;

export function sanitizeAndRedactText(value: unknown, secrets?: readonly string[]): string {
  const text = typeof value === 'string' ? value : sanitizeUserPaths(value);
  return sanitizeUserPaths(redactSecrets(text, secrets));
}

export function extractRedactedSanitizedCauseChain(
  err: unknown,
  secrets?: readonly string[],
  maxDepth = 5
): SanitizedErrorRecord[] {
  return extractSanitizedCauseChain(err, maxDepth).map((entry) => ({
    ...(entry.name !== undefined ? { name: sanitizeUserPaths(redactSecrets(entry.name, secrets)) } : {}),
    message: sanitizeUserPaths(redactSecrets(entry.message, secrets)),
    ...(entry.stack ? { stack: sanitizeUserPaths(redactSecrets(entry.stack, secrets)) } : {}),
  }));
}

export function serializeIpcError(
  err: unknown,
  _channel?: string,
  secrets?: readonly string[]
): SerializedIpcError {
  const rawOuterMessage =
    err instanceof Error
      ? err.message || err.name || 'Internal IPC error'
      : String(err ?? 'Internal IPC error');
  const safeMessage = sanitizeAndRedactText(rawOuterMessage, secrets) || 'Internal IPC error';
  const outerName = err instanceof Error && err.name ? err.name : 'Error';

  const seen = new Set<unknown>();
  let current: unknown = err;
  let depth = 0;

  while (current !== null && current !== undefined && depth <= MAX_ERROR_CAUSE_DEPTH) {
    if (typeof current === 'object') {
      if (seen.has(current)) {
        break;
      }
      seen.add(current);
    }

    if (current instanceof IpcIngressError) {
      return {
        code: current.code,
        domain: 'ipc',
        name: current.name,
        message: safeMessage,
      };
    }

    if (current instanceof Error && current.name === 'AbortError') {
      return {
        code: 'IPC_ABORTED',
        domain: 'ipc',
        name: 'AbortError',
        message: safeMessage,
      };
    }

    if (current instanceof SaveCodecError) {
      if (current.code === 'SAVE_VISIT_LIMIT_EXCEEDED') {
        const rawMeta = current.meta;
        const hasValidMetaLimit =
          rawMeta !== undefined &&
          typeof rawMeta.limitVisits === 'number' &&
          Number.isFinite(rawMeta.limitVisits) &&
          Math.trunc(rawMeta.limitVisits) > 0;
        const parsedVisitLimit = hasValidMetaLimit
          ? {
              actualVisits:
                typeof rawMeta.actualVisits === 'number' &&
                Number.isFinite(rawMeta.actualVisits) &&
                Math.trunc(rawMeta.actualVisits) >= 0
                  ? Math.trunc(rawMeta.actualVisits)
                  : null,
              limitVisits: Math.trunc(rawMeta.limitVisits),
            }
          : parseSaveVisitLimitError(current.message);
        return {
          code: 'SAVE_VISIT_LIMIT_EXCEEDED',
          domain: 'engine',
          name: current.name,
          message: safeMessage,
          ...(parsedVisitLimit
            ? {
                meta: {
                  actualVisits: parsedVisitLimit.actualVisits,
                  limitVisits: parsedVisitLimit.limitVisits,
                },
              }
            : {}),
        };
      }
      const parsedLarge = parseSaveTooLargeError(current.message);
      if (parsedLarge) {
        return {
          code: 'SAVE_TOO_LARGE',
          domain: 'engine',
          name: current.name,
          message: safeMessage,
          meta: {
            actualBytes: parsedLarge.actualBytes,
            limitBytes: parsedLarge.limitBytes,
          },
        };
      }
      return {
        code: current.code,
        domain: 'engine',
        name: current.name,
        message: safeMessage,
      };
    }

    if (current instanceof TranslationError) {
      const meta: IpcErrorMeta | undefined =
        current.missingPairs !== undefined
          ? { missingPairs: [...current.missingPairs] }
          : undefined;
      return {
        code: current.code,
        domain: 'translator',
        name: current.name,
        message: safeMessage,
        ...(meta ? { meta } : {}),
      };
    }

    if (isAddonError(current)) {
      let meta: IpcErrorMeta | undefined;
      if (current instanceof ShimFileCollisionError) {
        meta = { collisionPaths: [sanitizeAndRedactText(current.collidingPath, secrets)] };
      } else {
        const maybeCollidingPath = (current as { collidingPath?: unknown }).collidingPath;
        if (typeof maybeCollidingPath === 'string') {
          meta = { collisionPaths: [sanitizeAndRedactText(maybeCollidingPath, secrets)] };
        }
      }
      return {
        code: current.code,
        domain: 'addons',
        name: current.name,
        message: safeMessage,
        ...(meta ? { meta } : {}),
      };
    }

    if (current instanceof I18nError) {
      return {
        code: current.code,
        domain: 'i18n',
        name: current.name,
        message: safeMessage,
      };
    }

    if (current instanceof LibraryError) {
      return {
        code: current.code,
        domain: 'library',
        name: current.name,
        message: safeMessage,
      };
    }

    if (current instanceof Error && 'cause' in current) {
      current = (current as { cause?: unknown }).cause;
      depth += 1;
    } else {
      break;
    }
  }

  return {
    code: 'IPC_INTERNAL_ERROR',
    domain: 'ipc',
    name: outerName,
    message: safeMessage,
  };
}
