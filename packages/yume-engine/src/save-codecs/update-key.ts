import { isDangerousKey } from './sanitize.js';

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const DANGEROUS_SEGMENT_SPLIT_RE = /[.:/\\[\]]/;

export interface ParsedSaveUpdateKey {
  readonly tabId: string;
  readonly fieldKey: string;
}

/**
 * Parses and validates a qualified save update key (`<tabId>:<fieldKey>`).
 * Rejects non-strings, missing/empty segments, C0/DEL control characters in either segment,
 * and prototype-pollution tokens in `tabId`, `fieldKey`, or any nested `fieldKey` segment.
 *
 * Note: schema extraction (`VALID_TAB_ID_REGEX = /^[a-zA-Z0-9_-]+$/` in
 * `generic-json.ts` / `unity-es3.ts`) remains intentionally stricter than update-key parsing.
 */
export function parseSaveUpdateKey(qualifiedKey: unknown): ParsedSaveUpdateKey | null {
  if (typeof qualifiedKey !== 'string') return null;
  const colonIdx = qualifiedKey.indexOf(':');
  if (colonIdx <= 0 || colonIdx === qualifiedKey.length - 1) return null;
  const tabId = qualifiedKey.slice(0, colonIdx);
  const fieldKey = qualifiedKey.slice(colonIdx + 1);
  if (CONTROL_CHAR_RE.test(tabId) || CONTROL_CHAR_RE.test(fieldKey)) return null;
  if (
    isDangerousKey(tabId) ||
    isDangerousKey(fieldKey) ||
    fieldKey.split(DANGEROUS_SEGMENT_SPLIT_RE).some((seg) => isDangerousKey(seg))
  ) {
    return null;
  }
  return { tabId, fieldKey };
}

/**
 * Type guard verifying a value is a valid qualified save update key (`<tabId>:<fieldKey>`).
 */
export function isValidSaveUpdateKey(qualifiedKey: unknown): qualifiedKey is string {
  return parseSaveUpdateKey(qualifiedKey) !== null;
}
