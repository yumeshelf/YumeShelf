# YumeShelf Specifications & Architecture Roadmap

This directory contains the authoritative Product Requirements Documents (PRDs) and modular implementation tickets for YumeShelf epics.

---

## Authoritative Epic Execution Roadmap

```mermaid
flowchart TD
    DONE["Epics 01-02, 04.1-04.3, 06-29, 30.1, 30.2, 31, 32, 34, 37-40<br/><b>IMPLEMENTED (v3.6.1 shipped)</b>"]

    DONE --> E331["Epic 33.1<br/>@yumeshelf/library & CategoryStore<br/>-> patch v3.6.x"]
    E331 --> E332["Epic 33.2<br/>MultiOS GameRunnerManager<br/>-> patch v3.6.x"]

    DONE --> E41["Epic 41<br/>Silent Post-Update Relaunch & OS Notifications<br/>-> standalone before 35"]

    DONE --> E35["Epic 35 (HORIZON)<br/>Typed IPC Membrane & Window Lifecycle<br/>-> patch v3.6.x"]
    E331 --> E35
    E332 --> E35
    E41 --> E35

    DONE --> E36["Epic 36 (HORIZON)<br/>Renderer State & UI Decomposition<br/>-> patch v3.6.x"]
    E331 --> E36
    E35 --> E36

    E36 --> E03["Epic 03 (Long-term, deferred)<br/>Virtual Nested Folders & Workspaces"]
    E332 --> E05["Epic 05 (Long-term, deferred)<br/>macOS Implementation"]
    E35 --> E05

    classDef implemented fill:#1e3a1e,stroke:#4caf50,color:#fff;
    classDef concrete fill:#1a3048,stroke:#64b5f6,color:#fff;
    classDef horizon fill:#2c2c2c,stroke:#888,color:#ddd;

    class DONE implemented;
    class E331,E332,E41 concrete;
    class E35,E36,E03,E05 horizon;
```

> **Release Cadence & Ordering:** Epic `40` shipped in **`v3.5.0`** (with `addon-rpgm-pretranslator` `v2.1.0` and `addon-registry` PR `#10`). Epic `32` shipped in **`v3.5.1`** ([PR #537](https://github.com/yumeshelf/YumeShelf/pull/537)). Epic `34` shipped in **`v3.5.2`** ([PR #544](https://github.com/yumeshelf/YumeShelf/pull/544), [PR #545](https://github.com/yumeshelf/YumeShelf/pull/545)). Epic `30.1` shipped in **`v3.5.3`** ([PR #552](https://github.com/yumeshelf/YumeShelf/pull/552)). Epic `30.2` shipped in **`v3.6.0`** ([PR #556](https://github.com/yumeshelf/YumeShelf/pull/556)). Epic `31` shipped in **`v3.6.1`** ([PR #562](https://github.com/yumeshelf/YumeShelf/pull/562), follow-up [PR #563](https://github.com/yumeshelf/YumeShelf/pull/563)). Remaining `33.1`–`36` epics contain internal consolidation, hardening, and bugfixes: **execute `33.1` -> `33.2` -> `35` -> `36`, cutting one patch release (`v3.6.x`) after each epic lands.** Epic `41` (silent post-update minimized relaunch & OS notifications) branches independently off shipped Epic `34` and sits upstream of `35` so it can be reviewed and shipped anytime independently before `35`. Epic `33.1` is reconciled and `REVIEWED` at `6a24351d`; Epic `33.2` sits at baseline `ed07a80` and requires `!REC` against `main` before deep review; Epics `35` and `36` are `HORIZON` drafts that require `!REC` after their upstream wave lands. Epics `03` and `05` are deferred long-term (GitHub issues closed as `not planned` with label `deferred`).

---

## Active & Upcoming Epics

| Epic | Directory | Depth / Status | Upstream | Core Responsibility |
| :---: | :--- | :---: | :--- | :--- |
| **33.1** | [`33.1-headless-library-and-category-package/`](33.1-headless-library-and-category-package/) | `CONCRETE` / `REVIEWED` | `29`, `31` | Engine scanner/title resolvers -> `@yumeshelf/engine`; scaffold `@yumeshelf/library` (`./identity`, `./node`), cached `CategoryStore`/`LibraryStore`, migrations, actions, and thin host adapter. |
| **33.2** | [`33.2-multios-game-runner-package/`](33.2-multios-game-runner-package/) | `CONCRETE` / `TO_BE_REVIEWED` | `33.1` | Relocate and harden MultiOS `GameRunnerManager` (`windows`/`linux`/`macos`, `.app`/Mach-O, Wine/Whisky/CrossOver, XDG, `cachedRunners` invalidation, persisted `LibraryConfig.runnerSettings`). |
| **41** | [`41-silent-post-update-relaunch-and-os-notifications/`](41-silent-post-update-relaunch-and-os-notifications/) | `CONCRETE` / `TO_BE_REVIEWED` | `34` | Reusable core Electron OS notification service (`com.loerei.yumeshelf` AUMID, GC-safe click-to-focus, focus suppression) and silent minimized-on-taskbar post-update relaunch (`--updated`, never hidden to tray). |
| **35** | [`35-typed-ipc-membrane-and-window-lifecycle/`](35-typed-ipc-membrane-and-window-lifecycle/) | `HORIZON` / `TO_BE_REVIEWED` | Wave 1 (`30.1`, `31`–`34`, `41`) | Typed IPC DTOs, uniform `senderFrame` + error wire envelope, persisted startup update-mode policies, controller splits, and instance-scoped `MainWindowController`. |
| **36** | [`36-renderer-state-normalization-and-ui-decomposition/`](36-renderer-state-normalization-and-ui-decomposition/) | `HORIZON` / `TO_BE_REVIEWED` | `30.1`, `31`–`33.1`, `35` | Normalized `UiRuntimeState`, `SaveEditorStore` structural sharing, `UiPreferencesStore` + mascot separation, root providers, and `SettingsModal`/`SaveEditorSearchBar`/`LibraryGrid` decomposition. |
| **03** | [`03-virtual-nested-folders-and-workspaces/`](03-virtual-nested-folders-and-workspaces/) | Long-term (deferred) | `33.1`, `36` | Virtual nested folders and Favorite Desk / Library dual workspaces. |
| **05** | [`05-macos-implementation/`](05-macos-implementation/) | Long-term (deferred) | `33.2`, `34`, `35` | Native macOS runtime capabilities, signed `.app`/DMG updater flow, and Whisky/CrossOver integration. |

---

## Implemented Epics

| Epics | Scope |
| :---: | :--- |
| **01–02, 06–18** | Core `@yumeshelf/engine` & `@yumeshelf/translator`, MultiOS seams, React 19 UI, Folder DnD/FLIP, Mascot Hide-and-Seek, ES3/GVAS/SOL/RGSS/Utage codecs, metadata durability, BYOK & Bergamot offline NMT. |
| **04.1–04.3, 19–22** | Add-on platform (`@yumeshelf/addons`), Electron host & unified UI, Task Runner & Credential Vault, Chromium & Win32 background add-ons, `@yumeshelf/playtime`, `XUnity.AutoTranslator` add-on migration. |
| **23–29, 30.1, 30.2, 31, 32, 34, 37–40** | Heavy tools & registry ops, headless addon-host extraction, JSON schema dialects & Fungus, Unity AES discovery, Node task runtime, `addon-rpgm-pretranslator` v1/v2/v2.1, dead-code & host hygiene, save-editor headless consolidation & `@yumeshelf/engine/save-patch` (`v3.5.3`), pure-TS `MS-NRBF` & Hikari Sky `finfo` codec + `.NET` blob removal (`v3.6.0`), `@yumeshelf/translator/file-cache`, orchestrator/config consolidation, stranded Bergamot test relocation & browser-safe `@yumeshelf/translator/bergamot-manifest` (`v3.6.1`), `@yumeshelf/i18n` & language-pack hardening (`v3.5.1`), app updater unification, MultiOS hardening, progress bar polish & `app-update-cache` cleanup (`v3.5.2`), managed items & persistent lifecycle, `addon-xunity-autotranslator` v2, Ollama & Bergamot pre-translation with conditional manifest UI (`v3.5.0`). |
