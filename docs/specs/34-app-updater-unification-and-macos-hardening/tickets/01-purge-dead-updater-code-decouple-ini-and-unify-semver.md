# 01 — Purge Dead Updater Code, Decouple Pure INI Contract, and Unify Semver Comparison

## Epic
PRD: App Updater Unification, Strict Typing, and MultiOS Strategy Hardening

## Status
planned

## Blocked by
None — can start immediately

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [x] 1. **Delete Dead Differential-Cache Module, Unused `NsisUpdater` Download Listeners & Unused Updater Helpers**:
  - **Files:** **[DELETE]** [src/main/nsis-updater/cache-inputs.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/nsis-updater/cache-inputs.ts), **[MODIFY]** [src/main/nsis-updater.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/nsis-updater.ts), **[MODIFY]** [src/main/nsis-updater/updater-events.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/nsis-updater/updater-events.ts), **[MODIFY]** [src/main/app-updates/release-utils.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/app-updates/release-utils.ts), **[MODIFY]** [src/main/app-updates/runtime-strategy.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/app-updates/runtime-strategy.ts)
  - Delete `src/main/nsis-updater/cache-inputs.ts` (`buildGitHubReleaseManifestUrl`, `resolveCurrentReleaseCacheInputs`, `ensureCurrentInstallerCacheState`, `configureDifferentialDownload`) and remove unused `download-progress` / `update-downloaded` `NsisUpdater` listeners from `updater-events.ts` (`nsis-updater/download.ts` downloads directly).
  - Remove dead unreferenced exports from `release-utils.ts` (`firstHexDigest`, `isPortableExeAsset`, `isNsisInstallerAsset`, `isChecksumAsset`, `inferExecutableArtifactKind`, plus the newly unused `import * as path from 'node:path'` at `L1`) and `runtime-strategy.ts` (`probeWritableDir`, `resolvePortableExecutablePath`).
- [x] 2a. **Decouple Pure `src/shared/installer-contract.ts` From `node:fs/promises` & Reuse Atomic `writeAtomicString`**:
  - **Files:** **[MODIFY]** [src/main/core/shared-io.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/core/shared-io.ts), **[MODIFY]** [src/shared/installer-contract.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/installer-contract.ts), **[NEW]** [src/main/core/installer-contract-io.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/core/installer-contract-io.ts), **[MODIFY]** [src/main/install-handoff.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/install-handoff.ts), **[MODIFY]** [src/installer-shell/main.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/installer-shell/main.ts), **[MODIFY]** [src/installer-shell/main.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/installer-shell/main.test.ts)
  - Export `writeAtomicString(filePath: string, content: string, options?: AtomicWriteOptions)` in `src/main/core/shared-io.ts` (currently module-private, renaming its second parameter from `json` to `content`) so INI persistence reuses the existing temp-file/`fsync`/`resilientRename`/rollback pipeline without duplicating it.
  - Preserve the Epic 29 (Ticket `05.1`) hardened pure functions (`escapeIniValue`, `parseInstallerContract`, `serializeInstallerContract`, `object-guards.ts` checks, already `0` `any`) in `src/shared/installer-contract.ts`, export `export type InstallerContractPayload = Record<string, Record<string, unknown>>;` (shared by `serializeInstallerContract(sections: InstallerContractPayload)`), and remove `node:fs/promises`, `readInstallerContract`, and `writeInstallerContract`.
  - Move `readInstallerContract` and `writeInstallerContract` into `src/main/core/installer-contract-io.ts` with injectable FS seams:
    - `readInstallerContract(filePath: string, options?: { fs?: Pick<AtomicFsAdapter, 'readFile'> })`
    - `writeInstallerContract(filePath: string, data: InstallerContractPayload, options?: AtomicWriteOptions)` delegating directly to `writeAtomicString` from `src/main/core/shared-io.ts`.
  - Update imports in `src/main/install-handoff.ts`, `src/installer-shell/main.ts`, and `src/installer-shell/main.test.ts`. No edit to `build/installer-shell-builder.js` is needed because `scripts/build-installer-shell.js` bundles `dist/installer-shell/**/*` via esbuild; verify via `src/installer-shell/packaging.test.ts` that the esbuild bundle succeeds cleanly without pulling unrelated main-app modules.
- [x] 2b. **Unify Prerelease-Safe Semver Comparison in `src/main.ts`**:
  - **Files:** **[MODIFY]** [src/main.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main.ts)
  - Replace `compareNumericVersions` passed into `createAppUpdateServices` in `src/main.ts` with `compareAppReleaseVersions` (from `src/main/app-updates/release-utils.ts`) so `post-update.ts` and `app-updates.ts` evaluate prerelease tags (`3.0.0-beta.1 < 3.0.0`) identically without adding external dependencies. Do **not** delete `src/shared/version-utils.ts` (`compareNumericVersions` remains actively used by `src/main/language-packs/service.ts`).
- [x] 3. **Unit Tests for Pure INI Contract, Atomic INI IO & Prerelease Post-Update Comparison**:
  - **Files:** **[NEW]** [src/shared/installer-contract.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/shared/installer-contract.test.ts), **[NEW]** [src/main/core/installer-contract-io.test.ts](file:///d:/Projects/YumeShelf-Org/YumeShelf/src/main/core/installer-contract-io.test.ts), **[MODIFY]** [tests/app-updates.test.js](file:///d:/Projects/YumeShelf-Org/YumeShelf/tests/app-updates.test.js)
  - Verify `parseInstallerContract` / `serializeInstallerContract` round-trips, CRLF/LF normalization, and an explicit mutation round-trip case (parse -> mutate field -> serialize -> re-parse asserting mutated value persists while untouched keys/sections remain intact) in `src/shared/installer-contract.test.ts`.
  - Verify `readInstallerContract` / `writeInstallerContract` in `src/main/core/installer-contract-io.test.ts` using a fake `AtomicFsAdapter` that supplies `open`, `rename`, and `unlink` (avoiding the non-atomic `writeFile` fallback when `rename` is omitted) and passing `{ fs: fakeFs, retryCount: 0, retryDelayMs: 0 }` in the rename-failure test case (avoiding default `resilientRename` backoff delays), asserting writes land in a `.tmp` file before renaming onto the target, that a rename failure unlinks the temp file while preserving the prior target, and that `readInstallerContract` propagates `ENOENT` on a missing file.
  - Verify prerelease comparison atomically across two cases:
    1. `compareAppReleaseVersions` / feed resolution verifies the full prerelease ordering chain `2.9.0 < 3.0.0-beta.1 < 3.0.0-beta.2 < 3.0.0` (e.g., `compareAppReleaseVersions('3.0.0-beta.1', '3.0.0') < 0`).
    2. `setupPostUpdateMarker(...).consumePostUpdateMarker()` (wired with `compareAppReleaseVersions`) verifies equality matching and mismatch rejection: returns the notice when `currentVersion: '3.0.0-beta.1'` matches `marker.toVersion: '3.0.0-beta.1'`, and returns `null` when `currentVersion: '3.0.0'` vs. `marker.toVersion: '3.0.0-beta.1'` or `currentVersion: '3.0.0.1'` vs. `marker.toVersion: '3.0.0-beta.1'` (the exact case legacy `compareNumericVersions` misparsed as equal).

## Acceptance Criteria
- [x] `src/main/nsis-updater/cache-inputs.ts` and the 7 dead helpers in `release-utils.ts` / `runtime-strategy.ts` are deleted.
- [x] `writeAtomicString` is exported from `src/main/core/shared-io.ts` and reused by `src/main/core/installer-contract-io.ts` with optional `options.fs` / `AtomicWriteOptions` seams.
- [x] `src/shared/installer-contract.ts` has zero `node:*` imports and zero `any` types; `src/installer-shell/main.ts`, `src/installer-shell/main.test.ts`, and `src/main/install-handoff.ts` import IO helpers from `src/main/core/installer-contract-io.ts`, and `src/installer-shell/packaging.test.ts` passes cleanly.
- [x] `createAppUpdateServices` in `src/main.ts` uses `compareAppReleaseVersions` across feed resolution and post-update markers.
- [x] Execute automated verification command: `npm run compile:main && npm run typecheck && pnpm exec vitest run src/shared/installer-contract.test.ts src/main/core/installer-contract-io.test.ts src/installer-shell/main.test.ts src/installer-shell/packaging.test.ts && node --test tests/app-updates.test.js tests/nsis-updater.test.js`.

## Verification Command
```bash
npm run compile:main && npm run typecheck && pnpm exec vitest run src/shared/installer-contract.test.ts src/main/core/installer-contract-io.test.ts src/installer-shell/main.test.ts src/installer-shell/packaging.test.ts && node --test tests/app-updates.test.js tests/nsis-updater.test.js
```
