# YumeShelf Specifications & Architecture Roadmap

This directory contains the authoritative Product Requirements Documents (PRDs) and modular implementation tickets for YumeShelf epics.

---

## Authoritative Epic Execution Roadmap

```mermaid
flowchart TD
    DONE["Epics 01-02, 04.1-04.3, 06-29, 30.1, 30.2, 31, 32, 33.1, 33.2, 34, 37-41<br/><b>IMPLEMENTED (v3.8.0 shipped)</b>"]

    DONE --> E351["Epic 35.1<br/>Typed IPC Membrane & Update Modes<br/>-> minor/patch release"]
    E351 --> E352["Epic 35.2 (HORIZON)<br/>Controller Decomposition & Window Lifecycle<br/>-> minor/patch release"]

    DONE --> E36["Epic 36 (HORIZON)<br/>Renderer State & UI Decomposition<br/>-> minor/patch release"]
    E352 --> E36

    E36 --> E03["Epic 03 (Long-term, deferred)<br/>Virtual Nested Folders & Workspaces"]
    DONE --> E05["Epic 05 (Long-term, deferred)<br/>macOS Implementation"]
    E352 --> E05

    classDef implemented fill:#1e3a1e,stroke:#4caf50,color:#fff;
    classDef concrete fill:#1a3048,stroke:#64b5f6,color:#fff;
    classDef horizon fill:#2c2c2c,stroke:#888,color:#ddd;

    class DONE implemented;
    class E351 concrete;
    class E352,E36,E03,E05 horizon;
```

> **Release Cadence & Ordering:** Epic `40` shipped in **`v3.5.0`** (with `addon-rpgm-pretranslator` `v2.1.0` and `addon-registry` PR `#10`). Epic `32` shipped in **`v3.5.1`** ([PR #537](https://github.com/yumeshelf/YumeShelf/pull/537)). Epic `34` shipped in **`v3.5.2`** ([PR #544](https://github.com/yumeshelf/YumeShelf/pull/544), [PR #545](https://github.com/yumeshelf/YumeShelf/pull/545)). Epic `30.1` shipped in **`v3.5.3`** ([PR #552](https://github.com/yumeshelf/YumeShelf/pull/552)). Epic `30.2` shipped in **`v3.6.0`** ([PR #556](https://github.com/yumeshelf/YumeShelf/pull/556)). Epic `31` shipped in **`v3.6.1`** ([PR #562](https://github.com/yumeshelf/YumeShelf/pull/562), follow-up [PR #563](https://github.com/yumeshelf/YumeShelf/pull/563)). Epic `33.1` shipped in **`v3.6.2`** ([PR #571](https://github.com/yumeshelf/YumeShelf/pull/571)). Epic `41` shipped in **`v3.7.0`** ([PR #572](https://github.com/yumeshelf/YumeShelf/pull/572)). Epic `33.2` shipped in **`v3.8.0`** ([PR #576](https://github.com/yumeshelf/YumeShelf/pull/576)). Remaining `35.1`–`36` epics contain internal consolidation, hardening, and bugfixes: **execute `35.1` -> `35.2` -> `36`, cutting one minor/patch release after each epic lands.** Epic `35.1` is reconciled (`CONCRETE` at `cbdb78b4`) and ready for deep review; Epics `35.2` and `36` are `HORIZON` drafts that require `!REC` against `main` after their upstream epic lands. Epics `03` and `05` are deferred long-term (GitHub issues closed as `not planned` with label `deferred`).

---

## Active & Upcoming Epics

| Epic | Directory | Depth / Status | Upstream | Core Responsibility |
| :---: | :--- | :---: | :--- | :--- |
| **35.1** | [`35.1-typed-ipc-membrane-and-update-modes/`](35.1-typed-ipc-membrane-and-update-modes/) | `CONCRETE` / `TO_BE_REVIEWED` | Wave 1 (`30.1`–`34`, `41`) | Typed IPC DTOs & channel maps, 7 dead-channel pruning, `0` `any` composition root, centralized fail-closed `IpcRouter` sender/path guard & `IpcDomainError` wire hydration, and backend `LibraryConfig` startup update modes (`automatic` auto-download + one-time migration). |
| **35.2** | [`35.2-controller-decomposition-and-window-lifecycle/`](35.2-controller-decomposition-and-window-lifecycle/) | `HORIZON` / `TO_BE_REVIEWED` | `35.1` | Split `SaveEditorIpcController` into 3 modules, delete orphan `CircularRingBuffer`, streamline `AddonsIpcController` single envelopes + `dispose()`, and encapsulate instance-scoped `MainWindowController` with async config hydration & macOS `activate`. |
| **36** | [`36-renderer-state-normalization-and-ui-decomposition/`](36-renderer-state-normalization-and-ui-decomposition/) | `HORIZON` / `TO_BE_REVIEWED` | `30.1`, `31`–`33.1`, `35.1`, `35.2` | Normalized `UiRuntimeState`, `SaveEditorStore` structural sharing, `UiPreferencesStore` + mascot separation, root providers, and `SettingsModal`/`SaveEditorSearchBar`/`LibraryGrid` decomposition. |
| **03** | [`03-virtual-nested-folders-and-workspaces/`](03-virtual-nested-folders-and-workspaces/) | Long-term (deferred) | `33.1`, `36` | Virtual nested folders and Favorite Desk / Library dual workspaces. |
| **05** | [`05-macos-implementation/`](05-macos-implementation/) | Long-term (deferred) | `33.2`, `34`, `35.2` | Native macOS runtime capabilities, signed `.app`/DMG updater flow, and Whisky/CrossOver integration. |

---

## Implemented Epics

| Epics | Scope |
| :---: | :--- |
| **01–02, 06–18** | Core `@yumeshelf/engine` & `@yumeshelf/translator`, MultiOS seams, React 19 UI, Folder DnD/FLIP, Mascot Hide-and-Seek, ES3/GVAS/SOL/RGSS/Utage codecs, metadata durability, BYOK & Bergamot offline NMT. |
| **04.1–04.3, 19–22** | Add-on platform (`@yumeshelf/addons`), Electron host & unified UI, Task Runner & Credential Vault, Chromium & Win32 background add-ons, `@yumeshelf/playtime`, `XUnity.AutoTranslator` add-on migration. |
| **23–29, 30.1, 30.2, 31, 32, 33.1, 33.2, 34, 37–41** | Heavy tools & registry ops, headless addon-host extraction, JSON schema dialects & Fungus, Unity AES discovery, Node task runtime, `addon-rpgm-pretranslator` v1/v2/v2.1, dead-code & host hygiene, save-editor headless consolidation & `@yumeshelf/engine/save-patch` (`v3.5.3`), pure-TS `MS-NRBF` & Hikari Sky `finfo` codec + `.NET` blob removal (`v3.6.0`), `@yumeshelf/translator/file-cache`, orchestrator/config consolidation, stranded Bergamot test relocation & browser-safe `@yumeshelf/translator/bergamot-manifest` (`v3.6.1`), `@yumeshelf/library` (`./identity`, `./node`), engine scanner/title resolvers, stat-cached `CategoryStore`/`LibraryStore`, V0–V5 migrations, COW domain actions & deterministic duplicate primary targeting (`v3.6.2`), MultiOS `GameRunnerService` extraction into `@yumeshelf/library`, macOS `.app`/Mach-O & Wine discovery, Linux XDG compliance, Rust/TS playtime parity & `launch-yume` hardening (`v3.8.0`), `@yumeshelf/i18n` & language-pack hardening (`v3.5.1`), app updater unification, MultiOS hardening, progress bar polish & `app-update-cache` cleanup (`v3.5.2`), managed items & persistent lifecycle, `addon-xunity-autotranslator` v2, Ollama & Bergamot pre-translation with conditional manifest UI (`v3.5.0`), silent minimized-on-taskbar post-update relaunch (`--updated`), Windows `AppUserModelId` & `SystemNotificationService` with Action Center activation, headless `@yumeshelf/i18n` locale lookup, and unified unpackaged dev updater feed seam (`v3.7.0`). |
