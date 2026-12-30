# YumeShelf Specifications & Architecture Roadmap

This directory contains the authoritative Product Requirements Documents (PRDs) and modular implementation tickets for YumeShelf epics.

---

## Authoritative Epic Execution Roadmap

```mermaid
flowchart TD
    DONE["Epics 01-02, 04.1-04.3, 06-29, 30.1, 30.2, 31, 32, 33.1, 33.2, 34, 35.1, 35.2, 36, 37-41<br/><b>IMPLEMENTED (v3.10.0 / v3.10.1 shipped; 36 on main)</b>"]

    DONE --> E42["Epic 42 (TO_BE_REVIEWED)<br/>Test Suite Hygiene & CI Parity"]
    DONE --> E03["Epic 03 (Long-term, deferred)<br/>Virtual Nested Folders & Workspaces"]
    DONE --> E05["Epic 05 (Long-term, deferred)<br/>macOS Implementation"]

    classDef implemented fill:#1e3a1e,stroke:#4caf50,color:#fff;
    classDef horizon fill:#2c2c2c,stroke:#888,color:#ddd;

    class DONE implemented;
    class E42,E03,E05 horizon;
```

> **Release Cadence & Ordering:** Epic `40` shipped in **`v3.5.0`** (with `addon-rpgm-pretranslator` `v2.1.0` and `addon-registry` PR `#10`). Epic `32` shipped in **`v3.5.1`** ([PR #537](https://github.com/yumeshelf/YumeShelf/pull/537)). Epic `34` shipped in **`v3.5.2`** ([PR #544](https://github.com/yumeshelf/YumeShelf/pull/544), [PR #545](https://github.com/yumeshelf/YumeShelf/pull/545)). Epic `30.1` shipped in **`v3.5.3`** ([PR #552](https://github.com/yumeshelf/YumeShelf/pull/552)). Epic `30.2` shipped in **`v3.6.0`** ([PR #556](https://github.com/yumeshelf/YumeShelf/pull/556)). Epic `31` shipped in **`v3.6.1`** ([PR #562](https://github.com/yumeshelf/YumeShelf/pull/562), follow-up [PR #563](https://github.com/yumeshelf/YumeShelf/pull/563)). Epic `33.1` shipped in **`v3.6.2`** ([PR #571](https://github.com/yumeshelf/YumeShelf/pull/571)). Epic `41` shipped in **`v3.7.0`** ([PR #572](https://github.com/yumeshelf/YumeShelf/pull/572)). Epic `33.2` shipped in **`v3.8.0`** ([PR #576](https://github.com/yumeshelf/YumeShelf/pull/576)). Epic `35.1` shipped in **`v3.9.0`** ([PR #582](https://github.com/yumeshelf/YumeShelf/pull/582), multi-size tray icon follow-up [PR #583](https://github.com/yumeshelf/YumeShelf/pull/583)). Epic `35.2` shipped in **`v3.10.0`** ([PR #587](https://github.com/yumeshelf/YumeShelf/pull/587), alongside Bergamot worker pool concurrency [PR #589](https://github.com/yumeshelf/YumeShelf/pull/589); followed by the Save Editor dirty-state guard in **`v3.10.1`**, [PR #597](https://github.com/yumeshelf/YumeShelf/pull/597)). Epic `36` is merged on `main` ([PR #596](https://github.com/yumeshelf/YumeShelf/pull/596), pending patch/minor release). Epic `42` is drafted as a `CONCRETE` spec (`TO_BE_REVIEWED`) for test-suite hygiene, CI parity, and disjoint suite decomposition. Epics `03` and `05` are deferred long-term (GitHub issues closed as `not planned` with label `deferred`).

---

## Active & Upcoming Epics

| Epic | Directory | Depth / Status | Upstream | Core Responsibility |
| :---: | :--- | :---: | :--- | :--- |
| **42** | [`42-test-suite-hygiene-and-ci-parity/`](42-test-suite-hygiene-and-ci-parity/) | `CONCRETE` (`TO_BE_REVIEWED`) | None | Dead-test subtraction, CI/local parity (`translator`/`addons` typecheck, duplicate `library` run), `ElectronAPI` mock drift fixes, disjoint `@yumeshelf/engine`/ES3 suite splits, and `yume-library` `createVirtualFs` extraction (zero prod changes). |
| **03** | [`03-virtual-nested-folders-and-workspaces/`](03-virtual-nested-folders-and-workspaces/) | Long-term (deferred) | `33.1`, `36` | Virtual nested folders and Favorite Desk / Library dual workspaces. |
| **05** | [`05-macos-implementation/`](05-macos-implementation/) | Long-term (deferred) | `33.2`, `34`, `35.2` | Native macOS runtime capabilities, signed `.app`/DMG updater flow, and Whisky/CrossOver integration. |

---

## Implemented Epics

| Epics | Scope |
| :---: | :--- |
| **01–02, 06–18** | Core `@yumeshelf/engine` & `@yumeshelf/translator`, MultiOS seams, React 19 UI, Folder DnD/FLIP, Mascot Hide-and-Seek, ES3/GVAS/SOL/RGSS/Utage codecs, metadata durability, BYOK & Bergamot offline NMT. |
| **04.1–04.3, 19–22** | Add-on platform (`@yumeshelf/addons`), Electron host & unified UI, Task Runner & Credential Vault, Chromium & Win32 background add-ons, `@yumeshelf/playtime`, `XUnity.AutoTranslator` add-on migration. |
| **23–29, 30.1, 30.2, 31, 32, 33.1, 33.2, 34, 35.1, 35.2, 36, 37–41** | Heavy tools & registry ops, headless addon-host extraction, JSON schema dialects & Fungus, Unity AES discovery, Node task runtime, `addon-rpgm-pretranslator` v1/v2/v2.1, dead-code & host hygiene, save-editor headless consolidation & `@yumeshelf/engine/save-patch` (`v3.5.3`), pure-TS `MS-NRBF` & Hikari Sky `finfo` codec + `.NET` blob removal (`v3.6.0`), `@yumeshelf/translator/file-cache`, orchestrator/config consolidation, stranded Bergamot test relocation & browser-safe `@yumeshelf/translator/bergamot-manifest` (`v3.6.1`), `@yumeshelf/library` (`./identity`, `./node`), engine scanner/title resolvers, stat-cached `CategoryStore`/`LibraryStore`, V0–V5 migrations, COW domain actions & deterministic duplicate primary targeting (`v3.6.2`), MultiOS `GameRunnerService` extraction into `@yumeshelf/library`, macOS `.app`/Mach-O & Wine discovery, Linux XDG compliance, Rust/TS playtime parity & `launch-yume` hardening (`v3.8.0`), `@yumeshelf/i18n` & language-pack hardening (`v3.5.1`), app updater unification, MultiOS hardening, progress bar polish & `app-update-cache` cleanup (`v3.5.2`), typed IPC DTOs/channel maps, fail-closed `IpcRouter` & `IpcDomainError` wire hydration, persisted startup update modes (`v3.9.0`), SaveEditor 3-way controller split, orphan `CircularRingBuffer` removal, `AddonsIpcController` single envelopes + `dispose()`, and instance-scoped `MainWindowController` with async config hydration & macOS `activate` (`v3.10.0`), `UiRuntimeState.getGameByKey`, `SaveEditorStore` structural sharing, shared Node-free `compareSemver`, `versioned-string-list` helper, standalone `save-editor.tsx` boot migration, `mascot-audio.ts` split without `.mp3` data-URI inlining, `GameIcon` LRU cache, optional leaf `electronAPI` props, `useSettingsLibraryController` / `useSaveTranslationJob` / `executeOptimisticFavoriteToggle` extraction, and discriminated unions across settings, save editor, and `AppErrorBoundary` (merged on `main`, pending release), managed items & persistent lifecycle, `addon-xunity-autotranslator` v2, Ollama & Bergamot pre-translation with conditional manifest UI (`v3.5.0`), silent minimized-on-taskbar post-update relaunch (`--updated`), Windows `AppUserModelId` & `SystemNotificationService` with Action Center activation, headless `@yumeshelf/i18n` locale lookup, and unified unpackaged dev updater feed seam (`v3.7.0`). |
