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
  - Keep the outer `describe('JsonSchemaDialect Pipeline & Scoping Contracts (Ticket 01.1.1)', ...)` wrapper (line 304) intact around the retained `JsonSchemaDialect` pipeline, brownfield parity, scoping seam, DI/guards/cancellation, and non-finite numeric projection tests (currently lines 361–2144, excluding the lines 305–359 ESM/CJS/subpath export check block) in `json-schema-dialects.test.ts`. Drop the now-unused `createRequire`, `esmEngine`, and `cjsEngine` bindings from `json-schema-dialects.test.ts`.
  - Move `Pure Bijective Fungus Key & Flowchart Tab-ID Codecs` and `FungusTypedVariablesDialect Matcher, Extraction & Batch applyDeltas` (currently lines 2145–3806) verbatim into flat sibling `fungus-typed-variables-dialect.test.ts`:
    - Move `_assertFungusKeyContracts` (lines 209–248) into `fungus-typed-variables-dialect.test.ts`.
    - Duplicate `interface LogCall` (lines 250–254), `createSpyLogger` (lines 256–295), and `assertNoSecretLeak` (lines 297–302) locally in both `json-schema-dialects.test.ts` and `fungus-typed-variables-dialect.test.ts` (preserving flat layout and zero cross-`.test.ts` imports).
    - Include a local `import * as esmEngine from '../dist/index.js';` plus `const require = createRequire(import.meta.url); const cjsEngine = require('../dist/index.cjs') as typeof esmEngine;` binding in `fungus-typed-variables-dialect.test.ts`, and retain **both** `cjsEngine`-referencing checks inside lines 2145–3806 (lines 2356–2390 `exports Fungus codecs identically across ESM and CJS with ordered JSON_SCHEMA_DIALECTS` and lines 3788–3804 inside the final Fungus scale/parity test) inside `fungus-typed-variables-dialect.test.ts`.
  - Move `Subpath*` type imports from `../dist/types.js` (lines 36–46), `_assertDialectContracts` (lines 52–206) plus its required value/type imports from `../dist/index.js`, and `describe('ESM / CJS / Subpath & Type Contracts', ...)` (lines 305–359) into `exports-smoke.test.ts` (keeping compile-time checks covered by `tsconfig.test.json`). Type `cjsExports` as `typeof esmExports` (or bind typed `esmEngine`/`cjsEngine` aliases) in `exports-smoke.test.ts` so lines 305–359 compile cleanly under `tsc --noEmit -p tsconfig.test.json`.
  - Keep `json-schema-dialects.test.ts` and `fungus-typed-variables-dialect.test.ts` flat under `packages/yume-engine/tests/` (no subdirectories) and import zero helpers from other `.test.ts` files.
- [ ] 2. **Split `StalenessTracker`, `renpy-pickle`, and `tinc-double-aes-json` out of `headless-save-codecs.test.ts` (2,289 lines)**:
  - **Files:**
    - **[MODIFY]** [headless-save-codecs.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/headless-save-codecs.test.ts)
    - **[NEW]** [staleness-tracker.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/staleness-tracker.test.ts)
    - **[NEW]** [renpy-pickle-codec.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/renpy-pickle-codec.test.ts)
    - **[NEW]** [tinc-double-aes-json.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/tinc-double-aes-json.test.ts)
  - Move `StalenessTracker Reusable Utility (@yumeshelf/engine)` (currently lines 2106–2289) into `staleness-tracker.test.ts`.
  - Move `Ren'Py Pure TypeScript Sandboxed Pickle Parser (renpy-pickle)` (currently lines 1023–1931, minus the 3 machine-local tests in Deliverable 3, explicitly preserving `it('enforces memory and recursion limit protections', ...)` at lines `1453–1472`) into `renpy-pickle-codec.test.ts`.
  - Move `Tinc Double AES JSON Codec (tinc-double-aes-json)` (currently lines 224–724, minus the 1 machine-local test in Deliverable 3) into `tinc-double-aes-json.test.ts`.
  - Keep `SaveCodecError`, prototype pollution defense, `pure-json`, `keyed-json`, RPG Maker MV, RPG Maker MZ, Wolf RPG, Bakin, and `YumeEngine` strategy matching in `headless-save-codecs.test.ts`.
  - Keep only minimal imports needed per split file (e.g. drop `node:child_process` once machine-local `python.exe` shell-outs are removed).
- [ ] 3. **Remove 4 machine-local hardcoded-path silent-skip tests & add mandatory synthetic multi-frame `renpy-pickle` round-trip test**:
  - **Files:**
    - **[MODIFY]** [tinc-double-aes-json.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/tinc-double-aes-json.test.ts)
    - **[MODIFY]** [renpy-pickle-codec.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/renpy-pickle-codec.test.ts)
  - Remove the 4 tests that reference local Windows machine paths and return early silently when absent:
    1. `guards host physical save file inspection if file exists` (`C:\Users\sayus\AppData\LocalLow\314g-on\Chrono Ecstasy\saves\saveSlot1.json`, previously `headless-save-codecs.test.ts:711-722`).
    2. `loads, surgically modifies, and verifies real Sukidara save files without corruption` (`D:\Games\H Games\Sukidara-v1.70-pc\...`, previously lines `1275-1362`).
    3. `loads, surgically modifies, and verifies multi-frame real Sukidara save files (_tracesave-1-LT1.save)` (`D:\Games\H Games\Sukidara-v1.70-pc\...`, previously lines `1364-1451` — explicitly preserve `it('enforces memory and recursion limit protections', ...)` at lines `1453-1472`).
    4. `decodes large Electric Sheep save (1-3-LT1.save, 5MB log, 1M+ opcodes) with early exit and surgically modifies without corruption` (`D:\Games\H Games\ElectricSheep-0.8.10-pc\...`, previously lines `1474-1563`).
  - **Mandatory synthetic multi-frame `renpy-pickle` mutation round-trip test:** Because `headless-save-codecs.test.ts` currently has **zero** synthetic tests covering valid multi-frame Ren'Py pickle streams (`0x95` `FRAME` opcode across multiple frames — lines `1863` and `1876` only test truncated `0x95` headers throwing `SaveCodecError('PARSE_FAILED')`, leaving the removed Sukidara test at `1364–1451` as the sole multi-frame decode/modify/re-encode test), add a mandatory deterministic synthetic test in `renpy-pickle-codec.test.ts` (zero disk fixtures or `python.exe`):
    ```ts
    // Mandatory synthetic assertions in renpy-pickle-codec.test.ts:
    // 1. Construct a valid multi-frame Protocol 4/5 pickle stream (two 0x95 FRAME chunks:
    //    frame 0 holding root store dict entries, frame 1 continuing with additional entries + SETITEMS + STOP
    //    strictly inside frame 1's payload >= frame1.payloadStart, never at exact frame0.payloadEnd)
    //    wrapped in a synthetic ZIP buffer via `ZipContainer.buildZip(...)` as `log`.
    // 2. Decode via renpy-pickle codec; assert initial frame-0 and frame-1 store values.
    // 3. Mutate an existing variable in frame 0 to a DIFFERENT encoded byte length
    //    (so `frame0.delta !== 0` and `currentShift !== 0` in renpy-pickle.ts:2631-2646)
    //    AND insert a new variable targeting frame 1.
    // 4. Surgically re-encode via `encodeSaveFile('renpy-pickle', decoded, { fileName, options: { originalBuffer: zipBuf } })`.
    // 5. Inspect the re-encoded unzipped `log` buffer directly: assert each `0x95` header's
    //    `readBigUInt64LE(headerPos + 1)` matches its actual post-mutation payload length
    //    (frame 0 ends immediately before frame 1's `0x95` opcode; frame 1 ends cleanly at `STOP`/EOF),
    //    since `SandboxedPickleParser` skips the 8-byte length during decode (renpy-pickle.ts:209-212).
    // 6. Re-decode; assert both the modified value and inserted variable persist alongside
    //    untouched entries and valid frame structure.
    ```
  - Also confirm the existing synthetic tests cover the other two behaviors (currently `headless-save-codecs.test.ts` lines `303`, `312`, `609` for `tinc-double-aes-json` round-trips and lines `1626`, `1659` for `renpy-pickle` early-exit), adding a deterministic synthetic unit test (no external binaries or disk paths) ONLY if any gap remains:
    - [ ] `tinc-double-aes-json` round-trip decode/encode.
    - [ ] `renpy-pickle` early-exit / large log handling.

## Acceptance Criteria
- [ ] All 4 new files exist flat in `packages/yume-engine/tests/` (`fungus-typed-variables-dialect.test.ts`, `staleness-tracker.test.ts`, `renpy-pickle-codec.test.ts`, `tinc-double-aes-json.test.ts`), with zero cross-`.test.ts` imports.
- [ ] `json-schema-dialects.test.ts` retains its outer `describe` wrapper (line 304) around lines 361–2144 and drops unused `createRequire`/`esmEngine`/`cjsEngine` bindings; `json-schema-dialects.test.ts` and `fungus-typed-variables-dialect.test.ts` each define local `LogCall`, `createSpyLogger`, and `assertNoSecretLeak`; `fungus-typed-variables-dialect.test.ts` retains `_assertFungusKeyContracts` and both Fungus `cjsEngine` checks (lines 2356–2390 and 3788–3804); and `exports-smoke.test.ts` receives `Subpath*` imports, `_assertDialectContracts`, and lines 305–359 with typed `cjsExports`/`esmExports`.
- [ ] Zero references to `C:\Users\sayus\`, `D:\Games\`, `Sukidara`, or `ElectricSheep` remain in `packages/yume-engine/tests/`, and `it('enforces memory and recursion limit protections', ...)` (previously `headless-save-codecs.test.ts:1453-1472`) is preserved in `renpy-pickle-codec.test.ts`.
- [ ] `renpy-pickle-codec.test.ts` includes the mandatory synthetic multi-frame `0x95` `FRAME` test verifying `read/parse -> mutate -> write/serialize -> re-read` parity across both frames with a byte-length-changing frame-0 mutation (`options: { originalBuffer: zipBuf }`) and direct post-mutation `readBigUInt64LE(headerPos + 1)` frame-length assertions on the unzipped `log` buffer; synthetic `tinc-double-aes-json` round-trip and `renpy-pickle` early-exit/large log handling are verified with zero skipped/early-return tests.
- [ ] Total `@yumeshelf/engine` passing test count equals pre-ticket count minus the 4 removed machine-local silent-skip tests plus the mandatory synthetic multi-frame test (and any additional synthetic test added if early-exit/tinc round-trip was uncovered), with per-file reconciliation reflecting lines 2356–2390 and 3788–3804 retained in `fungus-typed-variables-dialect.test.ts`; report exact before/after counts per file.
- [ ] `pnpm --filter @yumeshelf/engine typecheck:tests && pnpm --filter @yumeshelf/engine run test:run` passes with zero errors (run `pnpm --filter @yumeshelf/engine build` first on a fresh checkout where `packages/yume-engine/dist/` is absent).

## Verification Command
```bash
pnpm --filter @yumeshelf/engine build && pnpm --filter @yumeshelf/engine typecheck:tests && pnpm --filter @yumeshelf/engine run test:run
```
