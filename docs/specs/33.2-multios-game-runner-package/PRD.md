# PRD: MultiOS `GameRunnerManager` Extraction & Hardening (`@yumeshelf/library`)

- **Change Mode:** `BROWNFIELD`
- **Spec Depth:** `CONCRETE`
- **Review Status:** `TO_BE_REVIEWED`
- **Reviewed-At-Commit:** `ed07a80cd0f4619c91b1c072e4bed843ec94e326` *(split from Epic `33` at `6927a14b`; run `!REC` against `main` before deep review)*
- **Upstream Prerequisite:** `docs/specs/33.1-headless-library-and-category-package`

## Problem Statement
[src/main/game-runner/](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/game-runner/) (`types.ts`, `detector.ts`, `resolver.ts`, `index.ts`) contains zero `electron` imports yet remains outside `packages/yume-library/` with active MultiOS breakages and volatile state that block `PRD 05` (macOS Implementation):
- Omits `'macos'` from `targetPlatform`.
- Scans Linux `/usr/bin/wine` and Flatpak paths on `darwin`.
- Misclassifies `.app` bundles on `darwin` as Windows executables requiring `'wine'`.
- Builds `.local/share` directly from `HOME` (ignoring `XDG_DATA_HOME` / `XDG_CONFIG_HOME`).
- Wraps synchronous `fsSync` inside async methods.
- Fails to invalidate `cachedRunners` on `updateSettings`.
- Stores runner settings only in volatile RAM (`new GameRunnerService()` in `library.controller.ts`).

## Solution
Relocate and harden `game-runner` inside `@yumeshelf/library` (`packages/yume-library/src/runner/`), adding `'macos'` / `.app` / Mach-O native and Wine/Whisky/CrossOver support, `IEnvironmentPaths` XDG compliance over async `ILibraryFileSystem`, `cachedRunners` invalidation on `updateSettings`, and durable `runnerSettings` persistence inside `LibraryConfig`.

## User Stories
1. As a macOS or Linux player configuring game runners, I want `.app` and Mach-O games launched natively on `darwin`, XDG directories respected on Linux, and custom runner configurations persisted across app restarts.

## Implementation Decisions
- **MultiOS Support:** Extend `ResolvedLaunchParameters.targetPlatform` to `'windows' | 'linux' | 'macos'`. Register native macOS `.app` bundle (via `AppBundleInspector`) and Mach-O execution on `darwin`, plus optional macOS Wine/CrossOver/Whisky runner discovery paths.
- **XDG & Async VFS:** Route Linux runner discovery (`Proton`, `Lutris`, `Heroic`) through injected `IEnvironmentPaths` / `XDG_DATA_HOME` & `XDG_CONFIG_HOME` over async `ILibraryFileSystem` (zero `fsSync.*` calls, sanitized `LibraryLogger`).
- **Cache & Persistence:** Invalidate `cachedRunners` inside `updateSettings` whenever `customRunners` changes, and persist normalized `runnerSettings?: GlobalRunnerSettings` in `LibraryConfig`.

## Intentional Deltas
> **Default Preserve (`BROWNFIELD`):** All existing observable behavior, contracts, and `initial intended UXUI` default to **PRESERVE**; only deltas explicitly listed below may change.
- **`INTENTIONALLY_CHANGED`**:
  - Move `src/main/game-runner/` into `packages/yume-library/src/runner/` and delete `src/main/game-runner/`.
  - Add `'macos'` to `ResolvedLaunchParameters.targetPlatform` and persist `GlobalRunnerSettings` under `LibraryConfig.runnerSettings`.

## Testing Decisions
- **In-Memory MultiOS Runner Tests (`packages/yume-library/tests/game-runner.test.ts`):** Test native Windows `.exe`, Linux ELF/`AppImage`/`.sh` + custom `XDG_DATA_HOME` Proton/Wine resolution, macOS `.app` bundle & Mach-O native resolution + macOS Windows-`.exe`-via-Wine resolution, and `updateSettings({ customRunners })` immediate cache invalidation.
- **Regression Parity:** Keep `tests/game-runner.test.js` green.

## Out of Scope
- Library catalog, category tree, identity, migrations, and domain actions (covered by `docs/specs/33.1-headless-library-and-category-package`).
- Implementing macOS Whisky/CrossOver bottle auto-discovery UI (`PRD 05` Ticket 02).

## Tickets
- `01` — Extract and Harden MultiOS `GameRunnerManager` Into `@yumeshelf/library` (`tickets/01-extract-multios-game-runner-into-yume-library.md`)
