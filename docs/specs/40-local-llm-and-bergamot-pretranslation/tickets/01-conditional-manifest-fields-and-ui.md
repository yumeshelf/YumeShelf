# 01 — Conditional Manifest Fields (`visibleWhen` & Option Labels), `sharedModelsDir` Seam & Registry Validator Parity

## Epic
PRD: Local LLM (Ollama) & Offline NMT (Bergamot) Pre-Translation with Provider-Scoped Manifest UI

## Status
implemented

## Blocked by
- None — can start immediately

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [x] 1. **Preparatory Structural Refactor ($S$): Extract `parseFieldSchemaBase` in `manifest-parser.ts`**:
  - **Files:**
    - **[MODIFY]** [`packages/yume-addons/src/manifest-parser.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/src/manifest-parser.ts)
  - Consolidate duplicated field-schema parsing between `parseConfigSchema` (`:529`) and `parseActionInputSchema` (`:608`) into a shared internal `parseFieldSchemaBase` helper as a strictly behavior-preserving structural refactor (passing `allowDynamicSelect: selectableAsKeys?.has(key) === true` explicitly — always `false` for `actionInputSchema` — so the shared helper preserves existing `parseConfigSchema` vs. `parseActionInputSchema` validation behavior with zero behavioral delta).
  - Verify existing `@yumeshelf/addons` tests remain green before proceeding to Step 2.

- [x] 2. **Conditional Visibility & Labeled Select Schema ($B$) in `@yumeshelf/addons`**:
  - **Files:**
    - **[MODIFY]** [`packages/yume-addons/src/types.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/src/types.ts)
    - **[MODIFY]** [`packages/yume-addons/src/manifest-parser.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/src/manifest-parser.ts)
  - Extend `AddonActionInputField` and `AddonConfigField` with optional declarative visibility and display labels (preserving backward compatibility with existing string-array `options`):
    ```ts
    export interface AddonFieldVisibilityRule {
      readonly field: string;
      readonly equals?: string | number | boolean;
      readonly oneOf?: readonly (string | number | boolean)[];
    }
    // Optional fields on AddonActionInputField & AddonConfigField:
    // readonly visibleWhen?: AddonFieldVisibilityRule;
    // readonly optionLabels?: Readonly<Record<string, string>>;
    ```
  - Enforce fail-fast schema validation in `parseConfigSchema` and `parseActionInputSchema` (including tightening `actionInputSchema` to enforce `Number.isFinite` and null-byte rejection uniformly via `parseFieldSchemaBase`): reject unknown target keys, self-referential predicates, dependency cycles, forbidden prototype keys (`FORBIDDEN_KEYS`), predicates declaring both or neither of `equals`/`oneOf`, empty `oneOf`, invalid primitive types (non-finite numbers, null bytes), non-plain-object `optionLabels` (`assertPlainObject`), any `optionLabels` own entry whose value fails `assertNonEmptyString(val, ...)` (rejecting empty/whitespace-only strings, non-strings, and strings containing `\0`, mirroring `label` and `description` at `manifest-parser.ts:549,599,625,661`), or `optionLabels` entries referencing values not in `options` (when static `options` exist).
  - Keep the contract strictly domain-agnostic (zero provider-specific or translation-specific knowledge).

- [x] 3. **Browser-Safe Transitive Visibility Evaluator & Task Arg Pruning**:
  - **Files:**
    - **[MODIFY]** [`packages/yume-addons/src/capabilities.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/src/capabilities.ts)
    - **[MODIFY]** [`packages/yume-addons/src/task-parser.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/src/task-parser.ts)
    - **[MODIFY]** [`packages/yume-addons/src/index.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/src/index.ts)
  - Implement a single browser-safe, cycle-safe, memoized recursive visibility evaluator in `packages/yume-addons/src/capabilities.ts` (zero runtime imports — no Node built-ins, no `Buffer`, no `manifest-parser.ts`, and **do NOT import `'./validation-utils.js'`** so `YumeShelf/vite.config.ts:26` single-file renderer bundle allowlist remains intact; define a local `FORBIDDEN_RECORD_KEYS` set and `isSafeRecordKey` helper directly inside `capabilities.ts`) and re-export it from `packages/yume-addons/src/index.ts`:
    ```ts
    const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

    function isSafeRecordKey(key: unknown): key is string {
      return typeof key === 'string' && key.length > 0 && !FORBIDDEN_RECORD_KEYS.has(key);
    }
    ```
    ```ts
    export type AddonVisibilityField = {
      readonly key: string;
      readonly visibleWhen?: AddonFieldVisibilityRule;
    };

    export function isAddonFieldVisible(
      field: AddonVisibilityField,
      values: Readonly<Record<string, unknown>>,
      fieldsByKey?: ReadonlyMap<string, AddonVisibilityField>,
      visiting?: Set<string>,
      memo?: Map<string, boolean>
    ): boolean
    ```
    - A field `C` whose `visibleWhen` references `B` MUST evaluate as **hidden** whenever `B` itself is hidden (even if `B`'s declared `default` matches `C.visibleWhen`).
    - Guard `field.key` and `rule.field` with `isSafeRecordKey` and `Object.hasOwn(values, rule.field)`.
    - Track active recursion in `visiting`, unconditionally unwind `visiting.delete(field.key)` in a `finally` block (avoiding false cycle hits on diamond DAGs), and scope any `memo` `Map<string, boolean>` strictly per top-level evaluation pass (never module-global, never memoizing cycle-truncated `false`).
  - Inside `packages/yume-addons/src/task-parser.ts`, import `isAddonFieldVisible` using the relative ESM specifier `import { isAddonFieldVisible } from './capabilities.js';` (NOT the self-package specifier `'@yumeshelf/addons/capabilities'`) and import `isSafeRecordKey` from `'./validation-utils.js'`.
  - Update `validateTaskActionInputs` (`task-parser.ts:98-198`) to resolve declared defaults into the values snapshot, pass `fieldsByKey` into `isAddonFieldVisible` for full transitive evaluation, skip `field.required` enforcement for hidden fields, and omit/ignore hidden field values from the validated output.
  - Update `interpolateTaskArgs` (`task-parser.ts:292-347`), `buildOptionalKeySet`, and `resolvePlaceholderValue` to assemble `fieldsByKey` preserving `inputSchema > configSchema` precedence (insert `inputSchema` entries first, add `configSchema` only when `!fieldsByKey.has(field.key)`) and build the visibility `values` snapshot with exact precedence (noting `configSchema` and `inputSchema` are arrays of field objects inspected via `Object.hasOwn(field, 'default')`, and having `resolvePlaceholderValue` return `{ found: false, value: undefined }` when `hiddenKeys.has(key)` while leaving its existing interpolation contract unchanged):
    ```ts
    // Visibility evaluation snapshot precedence in interpolateTaskArgs:
    // 1. configSchema field.default (lowest, when Object.hasOwn(field, 'default'))
    // 2. addonSettings[key]
    // 3. inputSchema field.default (when Object.hasOwn(field, 'default'))
    // 4. actionInputs[key] (highest)
    // Populate each entry strictly when:
    // isSafeRecordKey(key) && isFinitePrimitive(candidateValue)
    // (guarded by Object.hasOwn(source, key) for addonSettings/actionInputs)
    ```
    Pass `fieldsByKey` and `values` into `isAddonFieldVisible`, always add hidden fields to `hiddenKeys` and the optional/pruned set regardless of `field.required`, and suppress hidden values even if passed directly in `actionInputs` (or via defaults / previously persisted settings).

- [x] 4. **Narrowly Scoped `sharedModelsDir` Built-In, Cross-Game Shared-Path Delete Guard & Host-Platform Seam**:
  - **Files:**
    - **[MODIFY]** [`packages/yume-addons/src/task-parser.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/src/task-parser.ts)
    - **[MODIFY]** [`packages/yume-addons/src/managed-items.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/src/managed-items.ts)
    - **[MODIFY]** [`packages/yume-addons/src/session-coordinator.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/src/session-coordinator.ts)
    - **[MODIFY]** [`src/main/addons/addon-host-service.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/addons/addon-host-service.ts)
    - **[MODIFY]** [`src/main.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main.ts)
  - Add narrowly scoped optional `'sharedModelsDir'` to `ALLOWED_BUILTINS`, `TaskInterpolationBuiltIns.sharedModelsDir?: string`, and `buildOptionalKeySet` in `task-parser.ts` so `["--shared-models-dir", "{{sharedModelsDir}}"]` interpolates when configured and prunes cleanly when unset.
  - Thread optional `sharedModelsDir?: string` through `AddonSessionCoordinatorOptions` (`session-coordinator.ts`) and `AddonHostServiceOptions` (`addon-host-service.ts`), and populate it in `src/main.ts` strictly as `path.join(paths.userDataDir, 'translation-models', 'bergamot')` (matching `BergamotModelManager` directly without coupling to `addonsDir`'s parent directory).
  - In `packages/yume-addons/src/managed-items.ts`, extend `ManagedItemsServiceOptions` (near line `89`) with optional `readonly hasTaskForAddon?: (addonId: string) => boolean;`. Inside `deleteItem` (`:1307-1351`), when `category.kind === 'path' && category.root === 'addonDataDir'`, match the raw `category.paths` entry directly using `computeGameDirHash(gameDir, this.targetPlatform)` (`category.paths.some((rawPath) => rawPath.replaceAll('{{gameHash}}', gameHash) === targetRelPath && !rawPath.includes('{{gameHash}}'))` — fail-closed against colliding entries and never inspecting `targetRelPath` alone). If shared and `this.hasTaskForAddon?.(addonId)` returns `true`, throw `new AddonError('TASK_GAME_ACTIVE_CONFLICT', 'Cannot delete shared add-on data while a task for this add-on is running or queued', { operation: 'managedItems.deleteItem', gameKey, addonId, categoryId, itemId })`. Re-check `this.hasTaskForAddon?.(addonId)` synchronously immediately before `await this.fs.rm(targetReal, { recursive: true, force: true })` (`:1415`) with zero intervening `await`s to close the intra-`deleteItem` async TOCTOU window (note: `hasTaskForAddon` matches all active/queued tasks for `addonId` regardless of `mutatesGameFiles`).
  - In `src/main/addons/addon-host-service.ts` (`:492-503`), wire the existing `TaskRunnerService.hasTaskForAddon` helper into `new ManagedItemsService({ ... })` as `hasTaskForAddon: (id) => this.taskRunner.hasTaskForAddon(id)`.

- [x] 5. **Conditional Form Rendering, Modal Scroll Containment & Category Descriptions in YumeShelf Add-on UI**:
  - **Files:**
    - **[MODIFY]** [`src/renderer/components/modals/AddonSettingsForm.tsx`](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/AddonSettingsForm.tsx)
    - **[MODIFY]** [`src/renderer/components/modals/AddonTaskInputModal.tsx`](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/AddonTaskInputModal.tsx)
    - **[MODIFY]** [`src/renderer/components/modals/AddonItemsTab.tsx`](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/AddonItemsTab.tsx)
    - **[MODIFY]** [`src/styles/addons.css`](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/styles/addons.css)
  - Import runtime `isAddonFieldVisible` strictly from `'@yumeshelf/addons/capabilities'` in both `AddonSettingsForm.tsx` and `AddonTaskInputModal.tsx`, keeping `'@yumeshelf/addons'` strictly `import type`.
  - Construct `fieldsByKey` via `useMemo` in both components (declaring it **above** the early `if (!gameKey)` return in `AddonSettingsForm.tsx:279-285`, alongside `initialValues` / `dynamicOptionsByKey` at `:213-247`, to preserve React Rules of Hooks) and pass `fieldsByKey` into every `isAddonFieldVisible` call so transitive chains (`A -> B -> C`) hide dependent fields in the same render pass.
  - In `AddonSettingsForm.tsx`, preserve hidden persisted settings on save (so toggling a controlling selector temporarily does not wipe previously saved values).
  - In `AddonTaskInputModal.tsx`, scope numeric-string normalization strictly to fields whose schema `type === 'number'` so `string` and `select` values containing digit-only text (e.g., `"0"`, `"1"`, `"2024"`) remain strings during `isAddonFieldVisible` evaluation:
    ```ts
    const normalizedValues = useMemo(() => {
      const out: Record<string, string | number | boolean | undefined> = {};
      for (const field of schema) {
        const raw = values[field.key];
        if (field.type === 'number') {
          if (typeof raw === 'string') {
            const trimmed = raw.trim();
            const num = Number(trimmed);
            out[field.key] = trimmed !== '' && Number.isFinite(num) ? num : undefined;
          } else {
            out[field.key] = undefined;
          }
        } else {
          out[field.key] = raw;
        }
      }
      return out;
    }, [schema, values]);
    ```
    Pass both `normalizedValues` and `fieldsByKey` symmetrically into both the render loop (`:346`) and `handleSubmit` (`:184`). Also remove the redundant `e.stopPropagation()` in `AddonTaskInputModal.tsx:162` (`Modal.tsx:175-178` already checks `e.defaultPrevented`, `e.nativeEvent.isComposing`, and `e.keyCode === 229`, matching `AddonSettingsForm.tsx:273-277`).
  - In `src/styles/addons.css:1238-1242`, add flex scroll containment on `.addons-task-input-form` so `<Modal.Body>` scrolls vertically with its existing `scrollbar-gutter: stable` and `<Modal.Footer>` (Cancel / Run buttons) remains pinned and clickable inside `.modal-panel` across all provider states (including when `missingCredentials` and `submitError` banners are simultaneously visible):
    ```css
    .addons-task-input-form {
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      min-width: 0;
      min-height: 0;
      overflow: hidden;
    }
    ```
  - In `src/renderer/components/modals/AddonItemsTab.tsx` (strictly domain-agnostic — zero Bergamot-specific UI logic), render `activeCategory.description` when present both above the active category's item list and inside the `item-delete` confirmation modal using existing `.addons-row-notice` styling (rendering nothing when omitted):
    ```tsx
    {/* Inside the activeCategory fragment, above empty/list branch */}
    {activeCategory?.description && (
      <p
        className="addons-row-notice"
        data-testid={`addon-items-category-description-${activeCategory.categoryId}`}
      >
        {activeCategory.description}
      </p>
    )}

    {/* Inside confirmDialog Modal.Body when confirmDialog.kind === 'item-delete' */}
    {confirmDialog.kind === 'item-delete' && activeCategory?.description && (
      <p className="addons-row-notice">{activeCategory.description}</p>
    )}
    ```
  - Render `field.optionLabels && Object.hasOwn(field.optionLabels, value) ? field.optionLabels[value] : value` in `<option>` text while keeping the canonical option value as `value` (preventing inherited `Object.prototype` keys such as `toString`/`valueOf` from rendering function strings).
  - In `AddonTaskInputModal.tsx`, skip `field.required` validation on submit for hidden fields (including transitively hidden fields) and omit hidden fields from submitted action inputs so stale values never pass into task execution.

- [x] 6. **Single-Source Registry Validator Parity & Minor Release Changelog**:
  - **Files:**
    - **[MODIFY]** [`packages/yume-addons/src/manifest-validator-entry.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/src/manifest-validator-entry.ts) *(only if new helper exports are needed)*
    - **[MODIFY]** [`addon-registry/scripts/vendor/manifest-validator.mjs`](file:///D:/Projects/YumeShelf-Org/addon-registry/scripts/vendor/manifest-validator.mjs)
    - **[NEW]** [`YumeShelf/.changes/conditional-manifest-fields-and-shared-models-dir.md`](file:///D:/Projects/YumeShelf-Org/YumeShelf/.changes/conditional-manifest-fields-and-shared-models-dir.md)
  - Rebuild `@yumeshelf/addons` (`dist/manifest-validator.mjs`) and sync the single-source validator bundle into `yumeshelf/addon-registry` so `scripts/build-registry.mjs --check` accepts valid `visibleWhen` / `optionLabels` manifests and rejects malformed ones identically to YumeShelf core.
  - Add `.changes/conditional-manifest-fields-and-shared-models-dir.md` with `bump: minor` (targeting YumeShelf `3.5.0` per `YumeShelf/AGENTS.md`).

- [x] 7. **Automated Tests**:
  - **Files:**
    - **[MODIFY]** [`packages/yume-addons/tests/manifest-parser.test.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/tests/manifest-parser.test.ts)
    - **[MODIFY]** [`packages/yume-addons/tests/manifest-validator-bundle.test.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/tests/manifest-validator-bundle.test.ts)
    - **[MODIFY]** [`packages/yume-addons/tests/task-parser.test.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/tests/task-parser.test.ts)
    - **[MODIFY]** [`packages/yume-addons/tests/managed-items.test.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/tests/managed-items.test.ts)
    - **[MODIFY]** [`packages/yume-addons/tests/exports-smoke.test.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-addons/tests/exports-smoke.test.ts)
    - **[MODIFY]** [`src/main/addons/addon-host-service.test.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/addons/addon-host-service.test.ts)
    - **[MODIFY]** [`src/renderer/components/modals/AddonSettingsForm.test.tsx`](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/AddonSettingsForm.test.tsx)
    - **[MODIFY]** [`src/renderer/components/modals/AddonTaskInputModal.test.tsx`](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/AddonTaskInputModal.test.tsx)
    - **[MODIFY]** [`src/renderer/components/modals/AddonItemsTab.test.tsx`](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/components/modals/AddonItemsTab.test.tsx)
    - **[MODIFY]** [`addon-registry/scripts/verify-hashes.test.mjs`](file:///D:/Projects/YumeShelf-Org/addon-registry/scripts/verify-hashes.test.mjs)
  - Add `'isAddonFieldVisible'` to both `requiredExports` (`:17-59`) and `capExports` (`:98-103`) in `packages/yume-addons/tests/exports-smoke.test.ts`, place compile-time `@ts-expect-error` assertions in `packages/yume-addons/tests/task-parser.test.ts` (or `manifest-parser.test.ts`) inside an uncalled type-check helper (safe under `node --experimental-strip-types --test`) verifying `readonly` immutability on `AddonFieldVisibilityRule`/`optionLabels` and strict parameter typing on `isAddonFieldVisible`, and assert in `manifest-validator-bundle.test.ts` that `parseAddonManifest` from `dist/manifest-validator.mjs` retains `visibleWhen` and `optionLabels`.
  - In `packages/yume-addons/tests/managed-items.test.ts` (using `InMemoryAddonFileSystem` and checking `await fs.exists(...)` state before/after), cover: (a) deleting a shared `addonDataDir` path (e.g. `bergamot-models`, no `{{gameHash}}`) from Game B while `hasTaskForAddon(addonId)` is `true` (active and queued cases) rejects with `TASK_GAME_ACTIVE_CONFLICT` and leaves the directory intact; (b) deleting it when `hasTaskForAddon(addonId)` is `false` returns `{ deleted: true }` and removes it; (c) deleting per-game `cache/{{gameHash}}` from Game B while `hasTaskForAddon(addonId)` is `true` (and `hasBlockingTaskForGame(gameB)` is `false`) succeeds and leaves Game A's cache and `bergamot-models` intact; (d) deleting a `root: 'gameDir'` path with no `{{gameHash}}` remains allowed; (e) **intra-`deleteItem` async TOCTOU re-check:** start deleting a shared `addonDataDir` path (e.g., `bergamot-models`) when `hasTaskForAddon(addonId)` initially returns `false`, flip the stubbed `hasTaskForAddon(addonId)` return value to `true` inside an instrumented `fs.realpath` (or `fs.lstat`) hook immediately prior to `fs.rm`, and assert `deleteItem` rejects with `TASK_GAME_ACTIVE_CONFLICT` while `await fs.exists(sharedPath)` remains `true`; and (f) **colliding raw `category.paths` entry:** configure a `kind: 'path', root: 'addonDataDir'` category containing both a per-game entry and an identical static shared entry (e.g., `paths: ['cache/{{gameHash}}', 'cache/<exactGameHash>']`), invoke `deleteItem` while `hasTaskForAddon(addonId)` is `true`, and assert the raw-path match fails closed with `TASK_GAME_ACTIVE_CONFLICT` and leaves the directory intact. In `src/main/addons/addon-host-service.test.ts`, add an integration test verifying `AddonHostService` wires `hasTaskForAddon` into `ManagedItemsService` (rejecting Game B's delete of `bergamot-models` with `TASK_GAME_ACTIVE_CONFLICT` while Game A has an active/queued task in `taskRunner` and leaving `memFs` intact).
  - Cover: backward compatibility with legacy manifests; valid/invalid `visibleWhen` and `optionLabels` schemas (unknown key, self-reference, cycle, malformed predicate, `FORBIDDEN_KEYS`, `Number.isFinite`, null bytes, unknown `optionLabels` key, plus `optionLabels: { ollama: '' }`, `optionLabels: { ollama: '   ' }`, `optionLabels: { ollama: 'a\0b' }`, and non-string label values rejecting with `MANIFEST_INVALID`); `isAddonFieldVisible` transitive chains (`A -> B -> C` where `B` has a matching default and `A` hides `B`), self-reference, 2-node cycle, diamond DAG, and prototype/inherited keys (`__proto__`, `constructor`, `prototype`, `toString`); `validateTaskActionInputs` transitive required-field bypass and hidden-value omission (including invalid-typed hidden field values such as a `number` for a `string` field or `""` for a `required: true` hidden field being omitted cleanly rather than throwing `TASK_INVALID_INPUT`); direct `interpolateTaskArgs` invocation (without pre-running `validateTaskActionInputs`) where the controlling field relies on `inputSchema.default`, asserting with `assert.deepEqual` on the exact returned argv array for both hidden stale dependent field suppression (even when `required: true` and a conflicting `configSchema.default` exists) and the matching visible control case, plus prototype-pollution key safety (`__proto__`, `constructor`, `prototype`, inherited `toString`) and `undefined`/`NaN` fall-through consistency between `isAddonFieldVisible` and `resolvePlaceholderValue`; present vs. absent `sharedModelsDir` interpolation and `AddonHostService` forwarding; interactive UI visibility toggling, numeric-string coercion scoping (a `string`/`select` field with value `"0"` matching `visibleWhen: { field: "mode", equals: "0" }` stays visible while a blank `number` field `""` yields `undefined` and hides `equals: 0`), hidden-setting preservation in `AddonSettingsForm`, transitive hidden required-field submit/omission in `AddonTaskInputModal`, `AddonItemsTab.test.tsx` rendering `activeCategory.description` both above the item list and inside the `item-delete` confirmation modal (and rendering nothing when omitted), and `optionLabels` rendering in both `AddonSettingsForm.test.tsx` and `AddonTaskInputModal.test.tsx` (asserting a `select` field with `optionLabels: { ollama: 'Ollama (Local LLM)' }` renders the friendly label in `<option>` text while preserving `'ollama'` as the canonical submitted/saved value, and an option matching an inherited `Object.prototype` key such as `'toString'` or `'valueOf'` with no own entry in `optionLabels` renders the literal option string rather than `function toString() { [native code] }`); and registry validator + hash verifier parity — specifically inside `addon-registry/scripts/verify-hashes.test.mjs` (`validateManifest enforces @yumeshelf/addons schema parity on previously unvalidated bugs`, `:782`), add atomic assertions exercising `validateManifest` (backed by `scripts/vendor/manifest-validator.mjs`) for: (i) valid preservation of `visibleWhen` (`equals` and `oneOf`) and `optionLabels` on both `configSchema` and `actions[0].inputSchema` with zero errors, and (ii) fail-fast rejection of unknown `visibleWhen.field`, self-reference, dependency cycle, predicate with both or neither of `equals`/`oneOf`, empty `oneOf`, forbidden prototype keys (`__proto__`, `constructor`, `prototype`), empty/whitespace/`\0` `optionLabels` values, and `optionLabels` keys missing from static `options`.

## Acceptance Criteria
- [x] Existing add-on manifests without `visibleWhen` or `optionLabels` parse and render identically to pre-change behavior.
- [x] `parseFieldSchemaBase` extraction ($S$) preserves existing parsing behavior before Step 2 ($B$) adds `visibleWhen`, `optionLabels` (plain-object check via `assertPlainObject` plus `assertNonEmptyString` value validation rejecting empty/whitespace-only/null-byte/non-string labels), and uniform `Number.isFinite`/null-byte rejection across both `parseConfigSchema` and `parseActionInputSchema` (and `addon-registry`).
- [x] `isAddonFieldVisible` lives in browser-safe `packages/yume-addons/src/capabilities.ts` (zero runtime imports — no Node built-ins, no `Buffer`, no `manifest-parser.ts`, and no `./validation-utils.js`, preserving the single-file `vite.config.ts` renderer allowlist intact), is imported via `./capabilities.js` inside `task-parser.ts`, via `@yumeshelf/addons/capabilities` in renderer components (keeping `@yumeshelf/addons` strictly `import type`), and is verified in `exports-smoke.test.ts` (`requiredExports` & `capExports`).
- [x] `isAddonFieldVisible` resolves transitive chains (`A -> B -> C`) with cycle-safe `visiting` unwind and per-pass memoization; `validateTaskActionInputs` skips `field.required` and omits hidden values; `interpolateTaskArgs` builds `fieldsByKey` (`inputSchema > configSchema`) and `values` (`configSchema[k].default < addonSettings[k] < inputSchema[k].default < actionInputs[k]`, guarded by `isSafeRecordKey`, `Object.hasOwn`, and `isFinitePrimitive`), prunes hidden flags regardless of `field.required`, and suppresses stale hidden values.
- [x] `{{sharedModelsDir}}` interpolates cleanly when configured via `AddonHostService` (`path.join(userDataDir, 'translation-models', 'bergamot')`) and prunes `["--shared-models-dir", "{{sharedModelsDir}}"]` cleanly when unset.
- [x] `ManagedItemsService.deleteItem` accepts optional `hasTaskForAddon` (wired in `AddonHostService` to `this.taskRunner.hasTaskForAddon`), matches raw `category.paths` via `computeGameDirHash`, re-checks `hasTaskForAddon` synchronously immediately before `this.fs.rm`, and rejects shared `addonDataDir` path deletions (e.g. `bergamot-models`) from Game B with `TASK_GAME_ACTIVE_CONFLICT` while Game A has an active or queued task (regardless of `mutatesGameFiles`), leaving per-game `cache/{{gameHash}}` and `root: 'gameDir'` deletions allowed (verified with `fs.exists` assertions across cases `(a)`–`(f)` in `managed-items.test.ts`, including intra-`deleteItem` TOCTOU re-check and colliding raw `category.paths` guard, and in `addon-host-service.test.ts`).
- [x] Changing a controlling `select`, `number`, or `boolean` field in `AddonSettingsForm` and `AddonTaskInputModal` immediately shows/hides dependent fields (including transitive chains) via `useMemo`-ized `fieldsByKey`; `AddonSettingsForm` preserves hidden persisted settings on save; `AddonTaskInputModal` scopes numeric-string normalization strictly to `field.type === 'number'` (preserving `string`/`select` values like `"0"` as strings and treating blank numbers as `undefined`), skips required validation on hidden fields in `handleSubmit`, omits hidden values on submit, and drops the redundant `e.stopPropagation()` in `handleInputKeyDown`.
- [x] `.addons-task-input-form` in `src/styles/addons.css` sets `flex: 1 1 auto; min-width: 0; min-height: 0; overflow: hidden;` so `.modal-body` scrolls vertically with `scrollbar-gutter: stable` and `<Modal.Footer>` (Cancel / Run) stays visible and clickable inside `.modal-panel` on short desktop viewports across all provider states *(note: `happy-dom` Vitest tests do not compute CSS flex shrinking or overflow clipping; real-runtime short-viewport verification is closed by Ticket `04.1`'s Electron smoke check)*.
- [x] `AddonItemsTab.tsx` renders `activeCategory.description` when present (domain-agnostically, zero empty placeholder when omitted) both above the item list and inside the `item-delete` confirmation modal (verified in `AddonItemsTab.test.tsx`).
- [x] Select fields with `optionLabels` display the friendly label in the UI and pass the canonical option value to task execution/settings persistence.
- [x] `addon-registry/scripts/verify-hashes.test.mjs` (`validateManifest enforces @yumeshelf/addons schema parity on previously unvalidated bugs`, `:782`) explicitly verifies both valid `visibleWhen` (`equals`/`oneOf`) + `optionLabels` preservation and fail-fast rejection of malformed `visibleWhen` / `optionLabels` / `FORBIDDEN_KEYS` payloads through `scripts/vendor/manifest-validator.mjs`.
- [x] Execute automated verification commands: `pnpm test:addons && pnpm --filter @yumeshelf/addons typecheck && pnpm test:vitest && pnpm typecheck && pnpm build:vite && pnpm changes:check` (in `YumeShelf`) and `node scripts/build-registry.mjs --check && node --test scripts/verify-hashes.test.mjs` (in `addon-registry`).

## Verification Command
```bash
pnpm --dir D:/Projects/YumeShelf-Org/YumeShelf test:addons && pnpm --dir D:/Projects/YumeShelf-Org/YumeShelf --filter @yumeshelf/addons typecheck && pnpm --dir D:/Projects/YumeShelf-Org/YumeShelf test:vitest && pnpm --dir D:/Projects/YumeShelf-Org/YumeShelf typecheck && pnpm --dir D:/Projects/YumeShelf-Org/YumeShelf build:vite && pnpm --dir D:/Projects/YumeShelf-Org/YumeShelf changes:check && node D:/Projects/YumeShelf-Org/addon-registry/scripts/build-registry.mjs --check && node --test D:/Projects/YumeShelf-Org/addon-registry/scripts/verify-hashes.test.mjs
```
