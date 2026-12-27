import {
  DANGEROUS_RECORD_KEYS,
  isPlainObject,
  isSafeRecordKey,
} from '../../shared/object-guards';

export { DANGEROUS_RECORD_KEYS, isPlainObject, isSafeRecordKey };

const SAFE_FILENAME_REGEX =
  /^(?!(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\..*)?$)[^\\/:*?"<>|\x00-\x1f]+(?<![. ])$/i;

/**
 * Checks whether `value` is a non-null, non-array object whose prototype is
 * either `Object.prototype` or `null`. Rejects class instances, Dates, Maps,
 * RegExps, and other exotic objects that pass the looser `isPlainObject` check.
 */
export function isStrictPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Validates that `raw` is a non-empty string (after trimming) and that neither
 * its raw value nor its trimmed value is a dangerous prototype-pollution key
 * (`__proto__`, `constructor`, `prototype`).
 *
 * Intentional strictness gap vs. {@link isValidGameKey}:
 * `isValidSafeNonEmptyKey` does NOT reject backslashes, control characters,
 * leading/trailing slashes, empty slash segments, or `.` / `..` traversal
 * segments. It is used by `AddonsIpcController` for opaque identifiers
 * (`addonId`, request IDs, credential keys, action IDs, task IDs) and existing
 * add-on game-key lookups that validate paths downstream inside
 * `AddonHostService`.
 */
export function isValidSafeNonEmptyKey(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    isSafeRecordKey(raw) &&
    raw.trim().length > 0 &&
    isSafeRecordKey(raw.trim())
  );
}

/**
 * Validates a save-editor `gameKey`.
 *
 * Intentional strictness gap vs. {@link isValidSafeNonEmptyKey}:
 * In addition to rejecting empty/whitespace-only strings and prototype keys,
 * `isValidGameKey` splits on `/` and rejects backslashes, C0 control
 * characters (`\x00-\x1f`), leading or trailing `/`, empty segments, `.` / `..`
 * traversal segments (raw or trimmed), and dangerous prototype-pollution keys
 * in any segment. Nested `/` segments (e.g. `series/game-1`) are permitted.
 */
export function isValidGameKey(gameKey: unknown): gameKey is string {
  if (typeof gameKey !== 'string') return false;
  if (!gameKey.trim()) return false;
  if (/[\\\x00-\x1f]/.test(gameKey)) return false;
  if (gameKey.startsWith('/') || gameKey.endsWith('/')) return false;
  const segments = gameKey.split('/');
  for (const seg of segments) {
    const segTrimmed = seg.trim();
    if (
      !segTrimmed ||
      seg === '.' ||
      seg === '..' ||
      segTrimmed === '.' ||
      segTrimmed === '..' ||
      DANGEROUS_RECORD_KEYS.has(segTrimmed)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Validates a single save-file basename against Windows reserved device names
 * (`CON`, `PRN`, `AUX`, `NUL`, `COM0-9`, `LPT0-9`, with or without extension),
 * path separators and reserved characters, C0 control characters, trailing dots
 * or spaces, and dangerous prototype-pollution keys.
 */
export function isValidFileName(fileName: unknown): fileName is string {
  if (typeof fileName !== 'string' || !fileName) return false;
  if (DANGEROUS_RECORD_KEYS.has(fileName)) return false;
  return SAFE_FILENAME_REGEX.test(fileName);
}
