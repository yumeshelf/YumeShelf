# 04 — Extract Browser-Safe `@yumeshelf/engine/save-patch` Subpath and Wire Vite Guard Allowlist

## Epic
PRD: Save Editor & Folder Resolver Headless Consolidation into `@yumeshelf/engine`

## Status
planned

## Blocked by
- `02` — Export `isValidSaveUpdateKey`, Extract Metadata Loaders, Unify Metadata Cache, and Collapse `formats/*` Wrappers

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **Browser-Safe `@yumeshelf/engine/save-patch` Subpath (`save-patch-dsl`, Bounded Arithmetic Evaluator & Pure Field Classifiers) + Bundler Wiring**:
  - **Files:** **[NEW]** [packages/yume-engine/src/save-patch/save-patch-dsl.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-patch/save-patch-dsl.ts) (Replaces: [src/renderer/save-editor/domain/save-patch-dsl.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/domain/save-patch-dsl.ts)), **[NEW]** [packages/yume-engine/src/save-patch/arithmetic-expression.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-patch/arithmetic-expression.ts) (Replaces: `evaluateArithmeticExpression` in [src/renderer/save-editor/components/inputs/SaveFieldInputs.tsx](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/inputs/SaveFieldInputs.tsx)), **[NEW]** [packages/yume-engine/src/save-patch/field-classifiers.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-patch/field-classifiers.ts) (Replaces: `IMPORTANT_VARIABLE_IDS`, `isImportantField`, `isUnnamedField`, `isEmptyField` in [src/renderer/save-editor/domain/save-view-model.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/domain/save-view-model.ts)), **[NEW]** [packages/yume-engine/src/save-patch/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-patch/index.ts), **[MODIFY]** [packages/yume-engine/package.json](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/package.json), **[MODIFY]** [packages/yume-engine/tsup.config.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tsup.config.ts), **[MODIFY]** [tsconfig.json](file:///D:/Projects/YumeShelf-Org/YumeShelf/tsconfig.json), **[MODIFY]** [tsconfig.main.json](file:///D:/Projects/YumeShelf-Org/YumeShelf/tsconfig.main.json), **[MODIFY]** [vite.config.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/vite.config.ts), **[MODIFY]** [vitest.config.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/vitest.config.ts), **[MODIFY]** [packages/README.md](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/README.md)
  - Relocate `YUMESHELF_SAVE_PATCHER_SKILL`, `parseAndResolveSavePatchPayload`, and line-DSL / JSON-fallback delta evaluation logic (plus `SavePatchUpdate`, `SavePatchError`, `SavePatchParseResult` types) into `packages/yume-engine/src/save-patch/save-patch-dsl.ts`:
    - Rewrite `src/renderer/save-editor/domain/save-patch-dsl.ts:1`'s `import type { SaveFieldDto, SaveUpdatesPayload } from '@yumeshelf/engine';` to `import type { SaveFieldDto, SaveUpdatesPayload } from '../types.js';` (avoiding a circular self-import through the root package entrypoint; keep all imports in `packages/yume-engine/src/save-patch/` referencing `../types.js` strictly `import type` so `/// <reference types="node" />` in `types.ts:1` never pulls runtime Node code into Vite bundles).
    - Replace the local `DANGEROUS_KEYS` check (`save-patch-dsl.ts:52, 270, 462`) with the canonical browser-safe `parseSaveUpdateKey` from `../save-codecs/update-key.js` (introduced in Ticket `02`) so the DSL parser, `SaveEditorIpcController`, and `applySaveUpdates` enforce identical C0/DEL control-character (`/[\x00-\x1f\x7f]/`) and segment-level prototype-pollution (`/[.:/\\[\]]/`) rules.
    - In `parseJsonObjectPayload` (`save-patch-dsl.ts:245`), **keep `JSON.parse(jsonText)` directly** (do **NOT** use `safeJsonParse` / `sanitizeDeep`, which silently strips `__proto__`, `constructor`, and `prototype` via `continue` at `sanitize.ts:112-114`, breaking atomic rejection). Validate every own enumerable key via `parseSaveUpdateKey(id) === null` (rejecting atomically with `` `Disallowed field key "${id}".` ``), and emit only validated scalar `{ id, value }` entries into `updates: SavePatchUpdate[]` (never returning or merging the raw parsed object).
  - Extract the pure recursive-descent arithmetic evaluator (`evaluateArithmeticExpression`) out of `SaveFieldInputs.tsx` into `packages/yume-engine/src/save-patch/arithmetic-expression.ts`, explicitly exporting `export type ArithmeticEvalResult = { ok: true; value: number } | { ok: false; reason: 'empty' | 'divide_by_zero' | 'invalid' }` and `ArithmeticEvalOptions` (re-exporting both from `packages/yume-engine/src/save-patch/index.ts` for clean `.d.ts` emission). Enforce input-length (`1024`) and recursion-depth (`64`) ceilings — checking `raw.length > maxInputLength` **before** `raw.trim()` and **before** the numeric-literal fast path, normalizing non-positive/non-finite/fractional (`< 1`) overrides with `Math.floor(value) >= 1` back to defaults, and passing `depth: number` **by value** (`parseExpr(depth)`, `parseTerm(depth)`, `parseFactor(depth)` starting at `0`), rejecting when `depth + 1 > maxDepth` across **both** unary `+`/`-` and parenthesized `(` recursion in `parseFactor()` so non-nested sibling expressions succeed:
    ```ts
    const DEFAULT_MAX_INPUT_LENGTH = 1024;
    const DEFAULT_MAX_DEPTH = 64;

    export interface ArithmeticEvalOptions {
      readonly maxInputLength?: number;
      readonly maxDepth?: number;
    }

    function normalizePositiveInt(value: number | undefined, fallback: number): number {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return fallback;
      }
      const floored = Math.floor(value);
      return floored >= 1 ? floored : fallback;
    }

    export function evaluateArithmeticExpression(
      raw: string,
      options?: ArithmeticEvalOptions
    ): ArithmeticEvalResult {
      const maxInputLength = normalizePositiveInt(options?.maxInputLength, DEFAULT_MAX_INPUT_LENGTH);
      const maxDepth = normalizePositiveInt(options?.maxDepth, DEFAULT_MAX_DEPTH);
      if (raw.length > maxInputLength) {
        return { ok: false, reason: 'invalid' };
      }
      const trimmed = raw.trim();
      // ...numeric-literal fast path, then parseExpr(0) / parseTerm(depth) / parseFactor(depth);
      // on unary '+'/'-' or '(', check `if (depth + 1 > maxDepth) return null;` and pass `depth + 1`
    }
    ```
  - Extract pure save-field semantic classifiers (`IMPORTANT_VARIABLE_IDS`, `isImportantField`, `isUnnamedField`, `isEmptyField`) out of `save-view-model.ts` into `packages/yume-engine/src/save-patch/field-classifiers.ts`. Keep `buildSaveFieldsExportJson` in `save-view-model.ts` so UI filter state (`SaveEditorFilterState`) and `TranslationLookupFn` do not leak into `@yumeshelf/engine`.
  - Convert `packages/yume-engine/tsup.config.ts` from array entry to the monorepo's object entry-map convention (matching `packages/yume-translator/tsup.config.ts:4-9` so `tsup` emits `dist/save-patch.js` and `dist/save-patch.cjs` rather than `dist/save-patch/index.js`):
    ```ts
    export default defineConfig({
      entry: {
        index: 'src/index.ts',
        types: 'src/types.ts',
        'save-patch': 'src/save-patch/index.ts',
      },
      format: ['esm', 'cjs'],
      dts: false,
      clean: true,
      sourcemap: true,
      treeshake: true,
      splitting: false,
    });
    ```
  - Pin the exact declaration and runtime paths in `packages/yume-engine/package.json` `exports` (matching `packages/yume-translator/package.json:23-28`, because `tsc --emitDeclarationOnly` emits `./dist/save-patch/index.d.ts`, not `./dist/save-patch.d.ts`) with explicit named exports and **zero `node:*` imports**:
    ```json
    "./save-patch": {
      "types": "./dist/save-patch/index.d.ts",
      "import": "./dist/save-patch.js",
      "require": "./dist/save-patch.cjs",
      "default": "./dist/save-patch.js"
    }
    ```
  - Place `'@yumeshelf/engine/save-patch'` **above** bare `'@yumeshelf/engine'` in all four resolver configs (matching existing `'@yumeshelf/engine/types'` ordering so Vite/Rollup prefix matching resolves the subpath cleanly):
    - `vite.config.ts` `resolve.alias`: `resolve(__dirname, 'packages/yume-engine/src/save-patch/index.ts')`
    - `vitest.config.ts` `resolve.alias`: `path.resolve(__dirname, 'packages/yume-engine/src/save-patch/index.ts')`
    - `tsconfig.json` `paths`: `["./packages/yume-engine/src/save-patch/index.ts"]`
    - `tsconfig.main.json` `paths`: `["./packages/yume-engine/dist/save-patch/index.d.ts"]`
  - Update `ban-engine-runtime-in-renderer` in `vite.config.ts:25-39` to allowlist `packages/yume-engine/src/save-patch/` **plus exact normalized matches only** for the two transitive browser-safe files imported by `save-patch-dsl.ts` (`update-key.ts` and `sanitize.ts`), normalized for both POSIX `/` and Windows `\` and both relative and absolute IDs while continuing to block all other `packages/yume-engine/src/save-codecs/*` and `packages/yume-engine/src/` runtime modules:
    ```ts
    if (
      normalized.endsWith('/packages/yume-addons/src/capabilities.ts') ||
      normalized.includes('/packages/yume-engine/src/save-patch/') ||
      normalized.startsWith('packages/yume-engine/src/save-patch/') ||
      normalized === 'packages/yume-engine/src/save-codecs/update-key.ts' ||
      normalized.endsWith('/packages/yume-engine/src/save-codecs/update-key.ts') ||
      normalized === 'packages/yume-engine/src/save-codecs/sanitize.ts' ||
      normalized.endsWith('/packages/yume-engine/src/save-codecs/sanitize.ts')
    ) {
      return false;
    }
    ```
- [ ] 2. **Rewire All Renderer Save Editor Consumers**:
  - **Files:** **[DELETE]** [src/renderer/save-editor/domain/save-patch-dsl.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/domain/save-patch-dsl.ts), **[DELETE]** [src/renderer/save-editor/domain/save-patch-dsl.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/domain/save-patch-dsl.test.ts), **[MODIFY]** [src/renderer/save-editor/components/SaveEditorAiDialog.tsx](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorAiDialog.tsx), **[MODIFY]** [src/renderer/save-editor/components/SaveEditorSearchBar.tsx](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/SaveEditorSearchBar.tsx), **[MODIFY]** [src/renderer/save-editor/components/inputs/SaveFieldInputs.tsx](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/components/inputs/SaveFieldInputs.tsx), **[MODIFY]** [src/renderer/save-editor/domain/save-view-model.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/domain/save-view-model.ts), **[MODIFY]** [src/renderer/save-editor/domain/save-view-model.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/renderer/save-editor/domain/save-view-model.test.ts)
  - Update `SaveEditorAiDialog.tsx`, `SaveEditorSearchBar.tsx` (`type { SavePatchUpdate }`), `SaveFieldInputs.tsx`, and `save-view-model.ts` (keeping `buildSaveFieldsExportJson`, 2D virtual grid row layout, and UI filtering) to import from `@yumeshelf/engine/save-patch`. Remove the extracted `IMPORTANT_VARIABLE_IDS`, `isImportantField`, `isUnnamedField`, and `isEmptyField` exports from `save-view-model.ts` (no dead re-exports) and migrate `src/renderer/save-editor/domain/save-view-model.test.ts:9-11` to import them directly from `@yumeshelf/engine/save-patch`.
- [ ] 3. **Package Subpath Contract, Security Bounds, Browser-Safety & Vite Guard Tests**:
  - **Files:** **[NEW]** [packages/yume-engine/tests/save-patch.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/save-patch.test.ts), **[MODIFY]** [src/main/core/vite-renderer-guard.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/core/vite-renderer-guard.test.ts)
  - Port all `save-patch-dsl.test.ts` assertions plus arithmetic-expression and field-classifier unit tests into `packages/yume-engine/tests/save-patch.test.ts` (using `node:test` + `node:assert/strict` importing from `../dist/save-patch.js`), smoke-test **both** ESM (`../dist/save-patch.js`) and CJS (`createRequire(import.meta.url)('../dist/save-patch.cjs')`), confirm `dist/save-patch/index.d.ts` exists after `npm run build`, and scan **both** compiled `dist/save-patch.js` (ESM) and `dist/save-patch.cjs` (CJS) for zero `node:` specifiers and zero Node builtin `import`/`require` references (`fs`, `path`, `os`, `crypto`, `child_process`, `util`).
  - Add exact boundary tests for `evaluateArithmeticExpression` in `packages/yume-engine/tests/save-patch.test.ts`:
    - `raw.length === 1024` (valid) vs `raw.length === 1025` (`{ ok: false, reason: 'invalid' }`),
    - whitespace-padded input (`' '.repeat(1024) + '1'`) proving the length check runs **before** `raw.trim()`,
    - long numeric literal (`'0'.repeat(1025)` vs `'0'.repeat(1024)`) proving the length check runs **before** the numeric-literal fast path,
    - depth `64` (valid) vs `65` (`{ ok: false, reason: 'invalid' }`) for **both** nested parentheses and unary `+`/`-` chains,
    - 65 non-nested sibling `(1)` terms accepted (proving `depth` is passed by value, not mutated globally),
    - custom `ArithmeticEvalOptions` overrides including non-positive, non-finite, and fractional (`{ maxDepth: 0.5 }`) fallbacks to defaults, and
    - compile-time `satisfies ArithmeticEvalOptions` type check.
  - Add adversarial `parseSaveUpdateKey` tests in `packages/yume-engine/tests/save-patch.test.ts` covering **both** Line DSL and JSON fallback modes. For JSON fallback tests, pass **raw JSON string literals** (e.g., `'{"__proto__":{"polluted":true},"variables:1":999}'` — **NOT** `JSON.stringify({...})`, which silently omits `"__proto__"`), asserting `result.ok === false`, `'Disallowed field key'` error text compatibility, zero applied updates, and `({} as Record<string, unknown>).polluted === undefined`. Cover mixed valid + dangerous payloads, standalone dangerous keys (`{"__proto__": 1}`, `"constructor" = 1`, `"prototype" = 1`), nested dangerous segments (`data:a.__proto__.b`, `tab:a[constructor]`), and C0/DEL control-character keys (`'\0'`, `'\r'`, `'\n'`, `'\t'`, `'\x01'`, `'\x1f'`, `'\x7f'`).
  - Extend `src/main/core/vite-renderer-guard.test.ts` to assert (POSIX `/` and Windows `\`, absolute and relative IDs) that `packages/yume-engine/src/save-patch/*.ts`, `packages/yume-engine/src/save-codecs/update-key.ts`, and `packages/yume-engine/src/save-codecs/sanitize.ts` are **allowed**, while sibling `packages/yume-engine/src/save-codecs/index.ts`, `packages/yume-engine/src/index.ts`, `packages/yume-engine/src/fs/node-fs-provider.ts`, and near-miss lookalikes (`packages/yume-engine/src/save-codecs/update-key.ts.bak`, `packages/yume-engine/src/save-codecs/update-key-extra.ts`, `evil-packages/yume-engine/src/save-codecs/sanitize.ts`) remain **blocked**.

## Acceptance Criteria
- [ ] `@yumeshelf/engine/save-patch` uses the object `entry` map in `tsup.config.ts`, declares `"types": "./dist/save-patch/index.d.ts"` + `"import": "./dist/save-patch.js"` + `"require": "./dist/save-patch.cjs"` in `package.json`, is ordered above bare `@yumeshelf/engine` in `vite.config.ts`, `vitest.config.ts`, `tsconfig.json`, and `tsconfig.main.json`, imports `../types.js` strictly via `import type` (zero circular self-import), validates keys in `save-patch-dsl.ts` via canonical `parseSaveUpdateKey` from `../save-codecs/update-key.js` while keeping raw `JSON.parse` atomic rejection in `parseJsonObjectPayload`, enforces `ArithmeticEvalOptions` (`maxInputLength: 1024`, `maxDepth: 64`, `Math.floor >= 1` normalization, by-value `depth`) in `evaluateArithmeticExpression`, and exports `parseAndResolveSavePatchPayload`, `YUMESHELF_SAVE_PATCHER_SKILL`, `evaluateArithmeticExpression`, `ArithmeticEvalResult`, `ArithmeticEvalOptions`, `IMPORTANT_VARIABLE_IDS`, `isImportantField`, `isUnnamedField`, and `isEmptyField` with zero Node/React/DOM imports, while `buildSaveFieldsExportJson` remains in `save-view-model.ts`.
- [ ] `src/renderer/save-editor/domain/save-patch-dsl.ts` is deleted, `save-view-model.ts` removes the extracted classifier exports (with `save-view-model.test.ts` importing them from `@yumeshelf/engine/save-patch`), `SaveFieldInputs.tsx` no longer embeds parser logic, `SaveEditorSearchBar.tsx` imports `SavePatchUpdate` from `@yumeshelf/engine/save-patch`, `save-patch.test.ts` smoke-tests ESM, CJS, and `dist/save-patch/index.d.ts`, scans **both** `dist/save-patch.js` and `dist/save-patch.cjs` for zero `node:` / Node builtin imports, passes all `evaluateArithmeticExpression` ceiling/sibling/override/type tests and raw-JSON-literal `__proto__`/nested-segment/C0-DEL adversarial tests, `vite-renderer-guard.test.ts` verifies exact-file allowlist and lookalike negative cases for `update-key.ts` and `sanitize.ts`, and `npm run build:vite` succeeds without Node builtin externalization warnings or guard errors.
- [ ] Execute automated verification command: `pnpm --filter @yumeshelf/engine test && pnpm --filter @yumeshelf/engine typecheck && npm run compile:main && npm run typecheck && npm run build:vite && pnpm exec vitest run src/main/core/vite-renderer-guard.test.ts src/renderer/save-editor/`.

## Verification Command
```bash
pnpm --filter @yumeshelf/engine test && pnpm --filter @yumeshelf/engine typecheck && npm run compile:main && npm run typecheck && npm run build:vite && pnpm exec vitest run src/main/core/vite-renderer-guard.test.ts src/renderer/save-editor/
```
