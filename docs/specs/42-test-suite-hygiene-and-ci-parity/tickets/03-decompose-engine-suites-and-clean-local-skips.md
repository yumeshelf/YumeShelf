# 03 — Decompose Disjoint `@yumeshelf/engine` Test Suites & Clean Machine-Local Save Tests

## Epic
PRD: Test Suite Hygiene, CI Parity, and Disjoint Suite Decomposition

## Status
planned

## Blocked by
- `01` — Dead-Test Subtraction, CI Parity & Config Hygiene

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

Split the two genuinely disjoint `@yumeshelf/engine` test files (`json-schema-dialects.test.ts` and `headless-save-codecs.test.ts`) into flat `packages/yume-engine/tests/*.test.ts` siblings aligned with contract axes, and remove hardcoded local-Windows silent-skip tests while preserving synthetic round-trip coverage.

- [ ] 1. **Split Fungus suites & export smoke checks out of `json-schema-dialects.test.ts` (3,806 lines)**:
  - **Files:**
    - **[MODIFY]** [json-schema-dialects.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/json-schema-dialects.test.ts)
    - **[NEW]** [fungus-typed-variables-dialect.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/fungus-typed-variables-dialect.test.ts)
    - **[MODIFY]** [exports-smoke.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/exports-smoke.test.ts)
  - Keep `JsonSchemaDialect` pipeline, brownfield parity, scoping seam, DI/guards/cancellation, and non-finite numeric projection tests (currently lines 304-2144, excluding the ESM/CJS/subpath export check block) in `json-schema-dialects.test.ts`.
  - Move `Pure Bijective Fungus Key & Flowchart Tab-ID Codecs` and `FungusTypedVariablesDialect Matcher, Extraction & Batch applyDeltas` (currently lines 2145-3806) verbatim into flat sibling `fungus-typed-variables-dialect.test.ts` with only the imports and local helper builders it uses.
  - Move the ESM/CJS/subpath dialect export smoke checks (currently `json-schema-dialects.test.ts` around lines 305-360 plus `_assertDialectContracts` type-level contract verification) into `exports-smoke.test.ts` (keep compile-time checks covered by `tsconfig.test.json`).
  - Keep `json-schema-dialects.test.ts` and `fungus-typed-variables-dialect.test.ts` flat under `packages/yume-engine/tests/` (no subdirectories) and import zero helpers from other `.test.ts` files.
- [ ] 2. **Split `StalenessTracker`, `renpy-pickle`, and `tinc-double-aes-json` out of `headless-save-codecs.test.ts` (2,289 lines)**:
  - **Files:**
    - **[MODIFY]** [headless-save-codecs.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/headless-save-codecs.test.ts)
    - **[NEW]** [staleness-tracker.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/staleness-tracker.test.ts)
    - **[NEW]** [renpy-pickle-codec.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/renpy-pickle-codec.test.ts)
    - **[NEW]** [tinc-double-aes-json.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/tinc-double-aes-json.test.ts)
  - Move `StalenessTracker Reusable Utility (@yumeshelf/engine)` (currently lines 2106-2289) into `staleness-tracker.test.ts`.
  - Move `Ren'Py Pure TypeScript Sandboxed Pickle Parser (renpy-pickle)` (currently lines 1023-1931, minus the 3 machine-local tests in Deliverable 3) into `renpy-pickle-codec.test.ts`.
  - Move `Tinc Double AES JSON Codec (tinc-double-aes-json)` (currently lines 224-724, minus the 1 machine-local test in Deliverable 3) into `tinc-double-aes-json.test.ts`.
  - Keep `SaveCodecError`, prototype pollution defense, `pure-json`, `keyed-json`, RPG Maker MV, RPG Maker MZ, Wolf RPG, Bakin, and `YumeEngine` strategy matching in `headless-save-codecs.test.ts`.
  - Keep only minimal imports needed per split file (e.g. drop `node:child_process` once machine-local `python.exe` shell-outs are removed).
- [ ] 3. **Remove 4 machine-local hardcoded-path silent-skip tests**:
  - **Files:**
    - **[MODIFY]** [tinc-double-aes-json.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/tinc-double-aes-json.test.ts)
    - **[MODIFY]** [renpy-pickle-codec.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/renpy-pickle-codec.test.ts)
  - Remove the 4 tests that reference local Windows machine paths and return early silently when absent:
    1. `guards host physical save file inspection if file exists` (`C:\Users\sayus\AppData\LocalLow\314g-on\Chrono Ecstasy\saves\saveSlot1.json`, previously `headless-save-codecs.test.ts:712-722`).
    2. `loads, surgically modifies, and verifies real Sukidara save files without corruption` (`D:\Games\H Games\Sukidara-v1.70-pc\...`, previously lines `1275-1362`).
    3. `loads, surgically modifies, and verifies multi-frame real Sukidara save files (_tracesave-1-LT1.save)` (`D:\Games\H Games\Sukidara-v1.70-pc\...`, previously lines `1364-1473`).
    4. `decodes large Electric Sheep save (1-3-LT1.save, 5MB log, 1M+ opcodes) with early exit and surgically modifies without corruption` (`D:\Games\H Games\ElectricSheep-0.8.10-pc\...`, previously lines `1475-1563`).
  - Before finalizing, inspect the remaining synthetic `tinc-double-aes-json` and `renpy-pickle` tests: verify synthetic round-trip decode/encode, multi-frame pickle handling, and large/early-exit pickle parsing remain covered. If any of those 3 behaviors (basic round-trip, multi-frame pickle, or early-exit large pickle) lacks a synthetic test, add a deterministic synthetic unit test covering it without external binaries or disk paths.

## Acceptance Criteria
- [ ] All 4 new files exist flat in `packages/yume-engine/tests/` (`fungus-typed-variables-dialect.test.ts`, `staleness-tracker.test.ts`, `renpy-pickle-codec.test.ts`, `tinc-double-aes-json.test.ts`), with zero cross-`.test.ts` imports.
- [ ] Zero references to `C:\Users\sayus\`, `D:\Games\`, `Sukidara`, or `ElectricSheep` remain in `packages/yume-engine/tests/`.
- [ ] Synthetic `tinc-double-aes-json` and `renpy-pickle` tests cover round-trip decode/encode, multi-frame pickle streams, and early-exit/large log handling deterministically with zero skipped/early-return tests.
- [ ] Total `@yumeshelf/engine` passing test count equals pre-ticket count minus the 4 removed machine-local silent-skip tests (plus any added synthetic tests replacing uncovered behaviors); report exact before/after counts per file.
- [ ] `pnpm --filter @yumeshelf/engine typecheck:tests && pnpm --filter @yumeshelf/engine run test:run` passes with zero errors.

## Verification Command
```bash
pnpm --filter @yumeshelf/engine typecheck:tests && pnpm --filter @yumeshelf/engine run test:run
```
