import type { SaveFieldDto } from '../types.js';

export const IMPORTANT_VARIABLE_IDS = new Set<number>([
  12, 15, 16, 17, 18, 19, 20, 21, 25, 26, 61, 62, 63, 64, 65, 66,
]);

/**
 * Identifies pre-310 important RPG variables surfaced even when unnamed/empty
 * if the "Always show important" filter is enabled.
 */
export function isImportantField(field: SaveFieldDto): boolean {
  if (field.tabId !== 'variables' || field.key === '') return false;
  return IMPORTANT_VARIABLE_IDS.has(Number(field.key));
}

/**
 * Detects whether a schema field carries only an engine-generated fallback name
 * rather than game metadata or user-mapped naming.
 */
export function isUnnamedField(field: SaveFieldDto): boolean {
  const trimmed = (field.label || '').trim();
  if (!trimmed) return true;
  return (
    trimmed === `Variable ${field.key}` ||
    trimmed === `Switch ${field.key}` ||
    trimmed === `Variable #${field.key}` ||
    trimmed === `ID #${field.key}`
  );
}

/**
 * Evaluates empty-entry visibility using pre-310 semantics:
 * inventory <= 0 is always treated as empty, whereas 0/false variables & switches
 * are only treated as empty when unnamed (blank string '' is always empty).
 */
export function isEmptyField(field: SaveFieldDto): boolean {
  if (field.tabId === 'items' || field.tabId === 'weapons' || field.tabId === 'armors') {
    const numeric = typeof field.value === 'number' ? field.value : Number(field.value);
    return Number.isNaN(numeric) ? true : numeric <= 0;
  }
  if (field.tabId === 'variables') {
    return field.value === '' || (field.value === 0 && isUnnamedField(field));
  }
  if (field.tabId === 'switches') {
    return field.value === false && isUnnamedField(field);
  }
  return field.value === '';
}
