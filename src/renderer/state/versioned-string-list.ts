import { sanitizeUserPaths } from '../../shared/path-sanitizer';
import type { UiStorageAdapter } from './ui-runtime-state';

const SUPPORTED_SCHEMA_VERSION = 1;
const DEFAULT_LOG_PREFIX = '[VERSIONED-STRING-LIST]';

export type VersionedStringListPayloadField = 'order' | 'collapsed';

export interface VersionedStringListWriteOptions {
  readonly payloadField: VersionedStringListPayloadField;
  readonly logPrefix?: string;
}

export interface VersionedStringListOptions extends VersionedStringListWriteOptions {
  readonly allowLegacyArray?: boolean;
  readonly warnOnNewerVersion?: boolean;
}

export type VersionedStringListReadResult =
  | { readonly status: 'missing' | 'legacy' | 'quarantined' | 'error'; readonly items: string[] }
  | { readonly status: 'valid'; readonly items: string[]; readonly schemaVersion: 1 }
  | { readonly status: 'future'; readonly items: string[]; readonly schemaVersion: number };

const formatSanitizedError = (err: unknown) => ({
  error: sanitizeUserPaths(err instanceof Error ? err.message : err),
  stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
});

function getPayloadLabel(payloadField: VersionedStringListPayloadField): string {
  return payloadField === 'order' ? 'custom order' : 'collapsed folders';
}

function isFutureSchemaVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > SUPPORTED_SCHEMA_VERSION;
}

function sanitizeStringList(items: readonly unknown[]): string[] {
  return items.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

export function readVersionedStringListWithStatus(
  storage: UiStorageAdapter,
  key: string,
  options: VersionedStringListOptions,
  nowProvider: () => number = Date.now
): VersionedStringListReadResult {
  const prefix = options.logPrefix ?? DEFAULT_LOG_PREFIX;
  const label = getPayloadLabel(options.payloadField);

  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch (err) {
    console.warn(`${prefix} Failed to read ${label} from storage:`, {
      key,
      ...formatSanitizedError(err),
    });
    return { status: 'error', items: [] };
  }

  if (raw === null || raw === '') {
    return { status: 'missing', items: [] };
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      if (options.allowLegacyArray) {
        return { status: 'legacy', items: sanitizeStringList(parsed) };
      }
      throw new SyntaxError(`Stored ${label} payload is malformed or invalid schema structure`);
    }

    if (parsed && typeof parsed === 'object') {
      const envelope = parsed as Record<string, unknown>;
      if (isFutureSchemaVersion(envelope.schemaVersion)) {
        if (options.warnOnNewerVersion) {
          console.warn(`${prefix} Ignoring ${label} with newer schemaVersion:`, {
            schemaVersion: envelope.schemaVersion,
          });
        }
        return { status: 'future', items: [], schemaVersion: envelope.schemaVersion };
      }
      if (
        envelope.schemaVersion === SUPPORTED_SCHEMA_VERSION &&
        Array.isArray(envelope[options.payloadField])
      ) {
        return {
          status: 'valid',
          items: sanitizeStringList(envelope[options.payloadField] as unknown[]),
          schemaVersion: 1,
        };
      }
    }

    throw new SyntaxError(`Stored ${label} payload is malformed or invalid schema structure`);
  } catch (err) {
    console.warn(
      `${prefix} Corrupt ${label} payload encountered; quarantining:`,
      formatSanitizedError(err)
    );
    const corruptKey = `${key}_corrupt_${nowProvider()}`;
    try {
      storage.setItem(corruptKey, raw);
    } catch (storageErr) {
      console.warn(
        `${prefix} Failed during corrupt ${label} recovery:`,
        formatSanitizedError(storageErr)
      );
    } finally {
      try {
        storage.removeItem(key);
      } catch (removeErr) {
        console.warn(
          `${prefix} Failed to remove corrupt ${label} key:`,
          formatSanitizedError(removeErr)
        );
      }
    }
    return { status: 'quarantined', items: [] };
  }
}

export function readVersionedStringList(
  storage: UiStorageAdapter,
  key: string,
  options: VersionedStringListOptions,
  nowProvider: () => number = Date.now
): string[] {
  return readVersionedStringListWithStatus(storage, key, options, nowProvider).items;
}

export function writeVersionedStringList(
  storage: UiStorageAdapter,
  key: string,
  items: readonly string[],
  options: VersionedStringListWriteOptions
): boolean {
  const prefix = options.logPrefix ?? DEFAULT_LOG_PREFIX;
  const label = getPayloadLabel(options.payloadField);

  try {
    const existingRaw = storage.getItem(key);
    if (existingRaw) {
      try {
        const existing: unknown = JSON.parse(existingRaw);
        if (
          existing &&
          typeof existing === 'object' &&
          !Array.isArray(existing) &&
          isFutureSchemaVersion((existing as Record<string, unknown>).schemaVersion)
        ) {
          const existingVersion = (existing as Record<string, unknown>).schemaVersion;
          console.warn(
            `${prefix} Aborting write: ${label} schema version is newer than supported version:`,
            {
              existingVersion,
              maxSupportedVersion: SUPPORTED_SCHEMA_VERSION,
              internal_outcome: 'ABORTED',
              abort_reason: 'FUTURE_SCHEMA_VERSION',
            }
          );
          return false;
        }
      } catch {
        // Ignore SyntaxError so corrupt non-JSON value in storage never aborts the write
      }
    }

    const sanitized = Array.isArray(items) ? sanitizeStringList(items) : [];
    storage.setItem(
      key,
      JSON.stringify({ schemaVersion: SUPPORTED_SCHEMA_VERSION, [options.payloadField]: sanitized })
    );
    return true;
  } catch (err) {
    console.warn(`${prefix} Failed to persist ${label}:`, formatSanitizedError(err));
    return false;
  }
}
