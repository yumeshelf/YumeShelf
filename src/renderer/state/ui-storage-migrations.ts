import { sanitizeUserPaths } from '../../shared/path-sanitizer';
import type { UiStorageAdapter } from './ui-runtime-state';
import {
  readVersionedStringListWithStatus,
  writeVersionedStringList,
} from './versioned-string-list';

export const CURRENT_UI_STORAGE_VERSION = 1;

export function migrateUiPreferences(
  storage: UiStorageAdapter,
  nowProvider: () => number = Date.now
): void {
  try {
    const rawVersion = storage.getItem('yumeshelf_storage_version');
    let version = rawVersion ? parseInt(rawVersion, 10) : 0;
    if (isNaN(version)) version = 0;

    if (version < 1) {
      // 1. Sort preference canonicalization
      const sortPref = storage.getItem('yumeshelf_sort_pref');
      if (sortPref === 'rj') {
        storage.setItem('yumeshelf_sort_pref', 'date');
      } else if (sortPref === 'title') {
        storage.setItem('yumeshelf_sort_pref', 'az');
      } else if (sortPref === 'playtime') {
        storage.setItem('yumeshelf_sort_pref', 'played');
      }

      // 2. Language synonym migration and dirty key pruning
      const rawCanonical = storage.getItem('yumeshelf_lang');
      const trimmedCanonical = rawCanonical?.trim() || '';
      const rawLegacy = storage.getItem('yumeshelf_language');
      const trimmedLegacy = rawLegacy?.trim() || '';

      if (!trimmedCanonical && trimmedLegacy) {
        storage.setItem('yumeshelf_lang', trimmedLegacy);
      } else if (!trimmedCanonical && rawCanonical !== null) {
        storage.removeItem('yumeshelf_lang');
      }
      if (rawLegacy !== null) {
        storage.removeItem('yumeshelf_language');
      }

      // 3. Category ID dirty key pruning
      const activeCat = storage.getItem('yumeshelf_active_category_id');
      if (activeCat !== null && activeCat.trim() === '') {
        storage.removeItem('yumeshelf_active_category_id');
      }

      // 4. Prune orphaned legacy keys authoritatively owned by LibraryDatabase (library.json)
      storage.removeItem('yumeshelf_title_display_mode');
      storage.removeItem('yumeshelf_display_product_codes');
      storage.removeItem('yumeshelf_translation_cache');

      // 5. Migrate yumeshelf_custom_order to versioned envelope
      const customOrderResult = readVersionedStringListWithStatus(
        storage,
        'yumeshelf_custom_order',
        { payloadField: 'order', allowLegacyArray: true, logPrefix: '[UI-STORAGE-MIGRATIONS]' },
        nowProvider
      );
      if (customOrderResult.status === 'error') {
        return;
      }
      if (customOrderResult.status === 'legacy') {
        const upgraded = writeVersionedStringList(
          storage,
          'yumeshelf_custom_order',
          customOrderResult.items,
          { payloadField: 'order', logPrefix: '[UI-STORAGE-MIGRATIONS]' }
        );
        if (!upgraded) {
          return;
        }
      }

      storage.setItem('yumeshelf_storage_version', String(CURRENT_UI_STORAGE_VERSION));
    }
  } catch (err) {
    console.warn('[UI-STORAGE-MIGRATIONS] Failed to migrate UI preferences from localStorage:', {
      error: sanitizeUserPaths(err instanceof Error ? err.message : err),
      stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined,
    });
  }
}
