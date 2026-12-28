# 02 — Extract Shared Versioned-List Storage Helper, Migrate Standalone `save-editor.tsx`, and Split Mascot Audio

## Epic
PRD: Renderer State Cleanup, Client Storage Consolidation, and Focused UI Decomposition

## Status
planned

## Blocked by
None — can start immediately

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **Shared Versioned String-List Helper & Quarantine Reuse**:
  - **Files:**
    - **[NEW]** [`src/renderer/state/versioned-string-list.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/state/versioned-string-list.ts)
    - **[MODIFY]** [`src/renderer/state/ui-storage-migrations.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/state/ui-storage-migrations.ts)
    - **[MODIFY]** [`src/renderer/library-order.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/library-order.ts)
    - **[MODIFY]** [`src/renderer/components/FolderAccordion.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/FolderAccordion.tsx)
  - Extract duplicated `schemaVersion` envelope validation, future-version write protection, and monotonic `*_corrupt_*` quarantine logic currently copy-pasted across `ui-storage-migrations.ts`, `library-order.ts` (`yumeshelf_custom_order`), and `FolderAccordion.tsx` (`yumeshelf_collapsed_folders`) into one shared module exporting an explicit discriminated result type so `ui-storage-migrations.ts` distinguishes every read outcome without duplicating JSON parsing:
    ```ts
    export type VersionedStringListReadResult =
      | { readonly status: 'missing' | 'legacy' | 'quarantined' | 'error'; readonly items: string[] }
      | { readonly status: 'valid'; readonly items: string[]; readonly schemaVersion: 1 }
      | { readonly status: 'future'; readonly items: string[]; readonly schemaVersion: number };

    export function readVersionedStringListWithStatus(
      storage: UiStorageAdapter,
      key: string,
      options: VersionedStringListOptions,
      nowProvider?: () => number
    ): VersionedStringListReadResult;

    export function readVersionedStringList(
      storage: UiStorageAdapter,
      key: string,
      options: VersionedStringListOptions,
      nowProvider?: () => number
    ): string[]; // thin wrapper returning .items for library-order.ts / FolderAccordion.tsx

    export function writeVersionedStringList(
      storage: UiStorageAdapter,
      key: string,
      items: readonly string[],
      options: VersionedStringListWriteOptions
    ): boolean; // returns true on write success, false on caught write error or future-schema abort
    ```
  - Enforce a shared internal `isFutureSchemaVersion(value: unknown): value is number` predicate (`typeof value === 'number' && Number.isInteger(value) && value > 1`) in both `readVersionedStringListWithStatus` and `writeVersionedStringList` so malformed non-integer or non-finite values (`1.5`, `Infinity`) are quarantined instead of triggering permanent write lockouts.
  - Status and error-handling contract:
    - `raw === null || raw === ''` returns `{ status: 'missing', items: [] }` (matching `library-order.ts:36` and `FolderAccordion.tsx:36`).
    - `storage.getItem(key)` throwing emits a sanitized `console.warn` using the caller's exact read-failure message template (listed below) with `{ key, error: sanitizeUserPaths(err instanceof Error ? err.message : err), stack: err instanceof Error && err.stack ? sanitizeUserPaths(err.stack) : undefined }` before returning `{ status: 'error', items: [] }` without calling `setItem` or `removeItem`.
    - Corrupt payloads write quarantine backup key `` `${key}_corrupt_${nowProvider()}` `` and wrap `storage.removeItem(key)` in its own inner `try/catch` inside `finally`, logging a `sanitizeUserPaths(...)`-scrubbed warning. Quarantine `setItem`/`removeItem` failures still return `{ status: 'quarantined', items: [] }`.
    - Parameterize options `{ payloadField: 'order' | 'collapsed', allowLegacyArray?: boolean, warnOnNewerVersion?: boolean, logPrefix?: string }` (`allowLegacyArray` defaults to `false`; pass `true` for `library-order.ts` and `ui-storage-migrations.ts`, `false` for `FolderAccordion.tsx` where raw arrays are quarantined; `warnOnNewerVersion` defaults to `false`, passing `true` for `FolderAccordion.tsx` while keeping `library-order.ts` silent; pass `'[LIBRARY-ORDER]'`, `'[FolderAccordion]'`, and `'[UI-STORAGE-MIGRATIONS]'` as `logPrefix`).
    - Preserve exact `console.warn` diagnostic message templates expected by existing tests in `library-order.test.ts` (including `'[LIBRARY-ORDER] Failed to read custom order from storage:'`, `'[LIBRARY-ORDER] Failed to remove corrupt custom order key:'`, `'[LIBRARY-ORDER] Aborting write: custom order schema version is newer than supported version:'`), `FolderAccordion.test.tsx` (`'[FolderAccordion] Failed to read collapsed folders from storage:'`, `'[FolderAccordion] Ignoring collapsed folders with newer schemaVersion:'`, `'[FolderAccordion] Aborting write: collapsed folders schema version is newer than supported version:'`), and `ui-storage-migrations.ts` (`'[UI-STORAGE-MIGRATIONS] Failed to read custom order from storage:'`).
  - In `src/renderer/state/ui-storage-migrations.ts` step 5, forward `nowProvider` and gate both the upgrade write and `yumeshelf_storage_version` stamping so transient read or write failures retry on next boot:
    ```ts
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
    ```
  - Do NOT introduce a monolithic `UiPreferencesStore` class, and do NOT pull backend-owned `35.1` keys (`yumeshelf_app_updates_pref`, `yumeshelf_language_pack_updates_pref`) into client storage.
  - Keep `CURRENT_UI_STORAGE_VERSION = 1` in `src/renderer/state/ui-storage-migrations.ts:4`: this is a pure helper extraction preserving the existing `{ schemaVersion: 1, ... }` envelope format with zero on-disk schema change, leaving `App.test.tsx:91`, `entrypoint-cutover.test.tsx:138`, and `ui-storage-migrations.test.ts:154` untouched. Preserve `readStoredCustomOrder` behavior for direct callers/tests.
- [ ] 2. **Run `migrateUiPreferences` on Standalone Save Editor Boot & Remove Dead Option**:
  - **Files:**
    - **[MODIFY]** [`src/save-editor.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/save-editor.tsx)
  - Call `migrateUiPreferences(window.localStorage)` before `applyTheme(...)` during `mountStandaloneSaveEditor` (guarded when `window` / `localStorage` is defined), and remove dead `StandaloneMountOptions.controllerFactory`. Do NOT mount `MascotProvider` in `src/save-editor.tsx`.
- [ ] 3. **Split Static `.mp3` Imports & WebAudio Playback Out of `mascot-domain.ts` and Prevent `.mp3` Data-URI Inlining**:
  - **Files:**
    - **[NEW]** [`src/renderer/mascot/mascot-audio.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/mascot/mascot-audio.ts)
    - **[MODIFY]** [`src/renderer/mascot/mascot-domain.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/mascot/mascot-domain.ts)
    - **[MODIFY]** [`src/renderer/providers/MascotProvider.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/providers/MascotProvider.tsx)
    - **[MODIFY]** [`vite.config.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/vite.config.ts)
  - Move the 2 static `.mp3` asset imports and `createMascotAudioPlayer()` (`AudioContext` / `HTMLAudioElement` playback) from `mascot-domain.ts` into `mascot-audio.ts`, keeping pure state-machine helpers and `export interface MascotAudioPlayer` in `mascot-domain.ts` (use `import type { MascotAudioPlayer, MascotSoundKey } from './mascot-domain'` inside `mascot-audio.ts` so `src/renderer/providers/MascotProvider.test.tsx:13` remains intact without churn).
  - Update `src/renderer/providers/MascotProvider.tsx:22` to import `createMascotAudioPlayer` from `../mascot/mascot-audio`. Preserve existing standalone fallbacks in `MascotWidget.tsx` and `SettingsModal.tsx` for provider-less renders and tests.
  - In `vite.config.ts:85-95` under `build` (keeping the `ban-engine-runtime-in-renderer` plugin untouched), add an explicit `assetsInlineLimit` guard so `.mp3` assets always emit as same-origin `'self'` files rather than `data:` URIs (blocked by `default-src 'self'` / `connect-src 'self'` CSP in `src/index.html:7`, `src/save-editor.html:5`, and `src/main/window/main-window.ts:272`):
    ```ts
    assetsInlineLimit: (filePath: string) =>
      filePath.split('?', 1)[0].toLowerCase().endsWith('.mp3') ? false : undefined,
    ```
- [ ] 4. **Storage Helper, Vitest Discovery, Standalone Migration & Pure Mascot / Audio Tests**:
  - **Files:**
    - **[MODIFY]** [`vitest.config.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/vitest.config.ts)
    - **[NEW]** [`src/renderer/state/versioned-string-list.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/state/versioned-string-list.test.ts)
    - **[MODIFY]** [`src/renderer/state/ui-storage-migrations.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/state/ui-storage-migrations.test.ts)
    - **[MODIFY]** [`src/renderer/mascot/mascot-domain.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/mascot/mascot-domain.test.ts)
    - **[NEW]** [`src/renderer/mascot/mascot-audio.test.ts`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/renderer/mascot/mascot-audio.test.ts)
    - **[NEW]** [`src/save-editor.test.tsx`](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/save-editor.test.tsx)
  - Update `vitest.config.ts:16` in the `renderer` project (`happy-dom` + `vitest.setup.renderer.ts`) to add the single-level glob `'src/*.{test,spec}.{ts,tsx}'` (optionally excluding `['src/main.{test,spec}.{ts,tsx}', 'src/preload.{test,spec}.{ts,tsx}']`) so `[NEW] src/save-editor.test.tsx` is discovered and executed without pulling Node-only `main` tests into `happy-dom`.
  - In `src/renderer/state/versioned-string-list.test.ts`: use parameterized `it.each` tables covering all 6 statuses (`missing`, `valid`, `legacy`, `future`, `quarantined`, `error`), empty string `""` classified as `'missing'`, non-integer/non-finite `schemaVersion` (`1.5`, `Infinity`) quarantined on both read and write, `allowLegacyArray` (`true` vs `false`), `warnOnNewerVersion` (`true` vs `false`), storage side effects (`setItem`/`removeItem` untouched on `missing`, `valid`, `future`, `error`; quarantine key written and main key removed on `quarantined`), `status === 'error'` asserting `console.warn` is called with `expect.objectContaining({ key, error: expect.stringContaining('<USER_DIR>') })` (raw username absent, `stack` sanitized if present), inner `removeItem` throw resilience returning `'quarantined'` with `<USER_DIR>` redaction, and `writeVersionedStringList` `boolean` return.
  - In `src/renderer/state/ui-storage-migrations.test.ts`: verify step 5 upgrades only `status === 'legacy'`, leaves `missing`/`valid`/`future`/`quarantined` untouched (no empty `{ schemaVersion: 1, order: [] }` write and no spurious `FUTURE_SCHEMA_VERSION` warning), keeps `yumeshelf_storage_version` as `null` when `getItem('yumeshelf_custom_order')` throws (while `getItem('yumeshelf_storage_version')` returns `null`) or when legacy write-back fails, and verifies idempotent re-execution at `CURRENT_UI_STORAGE_VERSION = 1`.
  - In `src/save-editor.test.tsx`: assert `mountStandaloneSaveEditor` executes `migrateUiPreferences` before `applyTheme`.
  - Move all 6 `describe('createMascotAudioPlayer', ...)` test cases from `src/renderer/mascot/mascot-domain.test.ts:361-579` into `[NEW] src/renderer/mascot/mascot-audio.test.ts` (replacing the real `setTimeout(resolve, 0)` warmup flush at line 561 with `vi.waitFor(...)` or microtask flushing where clean), leaving `mascot-domain.test.ts` with zero test-local WebAudio/`Audio` mocks (note that `vitest.setup.renderer.ts:14-24` installs the global `window.Audio` stub across all `renderer` tests).

## Acceptance Criteria
- [ ] Envelope validation, integer `schemaVersion` future-version write protection, and `*_corrupt_*` quarantine share `src/renderer/state/versioned-string-list.ts` with discriminated `VersionedStringListReadResult`, sanitized `console.warn` on `storage.getItem` throw (preserving exact caller read-failure templates), `readVersionedStringList` wrapper, and `boolean`-returning `writeVersionedStringList`, preserving exact `console.warn` wording expected by existing tests.
- [ ] `ui-storage-migrations.ts` step 5 upgrades only `status === 'legacy'` and returns early without bumping `yumeshelf_storage_version` when `status === 'error'` or legacy write-back returns `false`.
- [ ] `CURRENT_UI_STORAGE_VERSION` remains `1` with zero schema drift and existing `'1'` assertions passing untouched.
- [ ] `src/save-editor.tsx` runs `migrateUiPreferences` before `applyTheme`, dead `controllerFactory` is removed, and `vitest.config.ts:16` discovers and executes `src/save-editor.test.tsx` under `renderer` (`happy-dom`).
- [ ] `mascot-domain.ts` retains `export interface MascotAudioPlayer` and contains zero static `.mp3` imports and zero `AudioContext` / `HTMLAudioElement` code (moved to `mascot-audio.ts`); `vite.config.ts` disables `.mp3` `data:` URI inlining via `build.assetsInlineLimit` so emitted `.mp3` files exist under `dist/renderer/assets/` with zero `data:audio/` URIs in built renderer JS chunks; all 6 audio tests run in `src/renderer/mascot/mascot-audio.test.ts`.
- [ ] Backend-owned `35.1` update-mode keys remain untouched in `LibraryConfig`.
- [ ] Execute automated verification command: `npm run typecheck && npm run build:vite && npm run test:vitest && npx vitest run --project renderer src/save-editor.test.tsx`.

## Verification Command
```bash
npm run typecheck && npm run build:vite && npm run test:vitest && npx vitest run --project renderer src/save-editor.test.tsx
```
