# YumeShelf Specifications & Architecture Roadmap

This directory contains the authoritative Product Requirements Documents (PRDs) and modular implementation tickets for YumeShelf epics.

---

## Authoritative Epic Execution Roadmap

```mermaid
flowchart TD
    DONE["Epics 01-02, 04.1-04.3, 06-29, 37-39<br/><b>IMPLEMENTED</b>"]

    subgraph PARALLEL["Parallel Track (Wave 1 — CONCRETE, TO_BE_REVIEWED)"]
        direction LR
        E40["Epic 40<br/>Ollama & Bergamot Pre-Translator<br/>(in review)"]
        E301["Epic 30.1<br/>Save Editor -> @yumeshelf/engine"]
        E31["Epic 31<br/>@yumeshelf/translator Cache & Manifest"]
        E32["Epic 32<br/>@yumeshelf/i18n Package"]
        E34["Epic 34<br/>App Updater & MultiOS Hardening"]
    end

    DONE --> E40
    E40 --> REL350["Release v3.5.0<br/>(YumeShelf Ticket 01 -> addon v2.1.0)"]
    DONE --> E301
    DONE --> E31
    DONE --> E32
    DONE --> E34

    E301 --> E302["Epic 30.2<br/>Pure-TS MS-NRBF & finfo Codec"]
    E31 --> E331["Epic 33.1<br/>@yumeshelf/library & CategoryStore"]
    E331 --> E332["Epic 33.2<br/>MultiOS GameRunnerManager"]

    E301 --> E35["Epic 35 (HORIZON)<br/>Typed IPC Membrane & Window Lifecycle"]
    E31 --> E35
    E32 --> E35
    E331 --> E35
    E332 --> E35
    E34 --> E35

    E301 --> E36["Epic 36 (HORIZON)<br/>Renderer State & UI Decomposition"]
    E31 --> E36
    E32 --> E36
    E331 --> E36
    E35 --> E36

    E36 --> E03["Epic 03 (Long-term)<br/>Virtual Nested Folders & Workspaces"]
    E332 --> E05["Epic 05 (Long-term)<br/>macOS Implementation"]
    E34 --> E05
    E35 --> E05

    classDef implemented fill:#1e3a1e,stroke:#4caf50,color:#fff;
    classDef active fill:#3d2f00,stroke:#ffb74d,color:#fff;
    classDef release fill:#4a235a,stroke:#ce93d8,color:#fff;
    classDef concrete fill:#1a3048,stroke:#64b5f6,color:#fff;
    classDef horizon fill:#2c2c2c,stroke:#888,color:#ddd;

    class DONE implemented;
    class E40 active;
    class REL350 release;
    class E301,E302,E31,E32,E331,E332,E34 concrete;
    class E35,E36,E03,E05 horizon;
```

> **Note:** Cut **`v3.5.0`** after Epic `40` Ticket `01` lands (keeping internal Wave 1 refactors `30.1`–`34` out of the feature release), then cut `addon-rpgm-pretranslator` `v2.1.0` + `addon-registry` (`minAppVersion: "3.5.0"`). Epic `40` only reads Bergamot's `model-manifest.ts` layout as a reference and does not modify `@yumeshelf/translator`, so it can finish independently alongside Wave 1. Epics `30.1`–`34` sit at baseline `ed07a80` and require `!REC` against `main` before deep review; Epics `35` and `36` are `HORIZON` drafts that require `!REC` after their upstream wave lands.

---

## Active & Upcoming Epics

| Epic | Directory | Depth / Status | Upstream | Core Responsibility |
| :---: | :--- | :---: | :--- | :--- |
| **40** | [`40-local-llm-and-bergamot-pretranslation/`](40-local-llm-and-bergamot-pretranslation/) | `CONCRETE` / `TO_BE_REVIEWED` | `38` | Conditional manifest UI (`visibleWhen`), `sharedModelsDir` seam, dedicated `ollama` and self-contained `bergamot` providers, legacy v1 backup auto-restore. |
| **30.1** | [`30.1-save-editor-headless-consolidation/`](30.1-save-editor-headless-consolidation/) | `CONCRETE` / `TO_BE_REVIEWED` | `29` | Consolidate `save-folder-resolver`, `isValidSaveUpdateKey`, metadata loaders, 15 `formats/*` wrappers, async `SaveMappingLoader` + `SaveWorkspaceEngine`, and `@yumeshelf/engine/save-patch`. |
| **30.2** | [`30.2-pure-ts-nrbf-binary-formatter-codec/`](30.2-pure-ts-nrbf-binary-formatter-codec/) | `CONCRETE` / `TO_BE_REVIEWED` | `30.1` | Pure-TS AST-preserving `MS-NRBF` BinaryFormatter + Hikari Sky `finfo` codec; delete `unity-mono-bin.ts`, `src/main/save-editor/bin/*`, and `scripts/save-converter/`. |
| **31** | [`31-translator-cache-and-manifest-subpath/`](31-translator-cache-and-manifest-subpath/) | `CONCRETE` / `TO_BE_REVIEWED` | `29` | Consolidate `FileTranslationCache`, `SaveEditorTranslationOrchestrator`, config normalizer, stranded Bergamot tests, and browser-safe `@yumeshelf/translator/bergamot-manifest`. |
| **32** | [`32-headless-i18n-package/`](32-headless-i18n-package/) | `CONCRETE` / `TO_BE_REVIEWED` | `29` | Extract `@yumeshelf/i18n` (`./node`), strict `parseLanguageCode` ingress, SHA-256 verification, atomic writes, `isDev`-gated overlay precedence, and startup timeout propagation. |
| **33.1** | [`33.1-headless-library-and-category-package/`](33.1-headless-library-and-category-package/) | `CONCRETE` / `TO_BE_REVIEWED` | `29`, `31` | Engine scanner/title resolvers -> `@yumeshelf/engine`; scaffold `@yumeshelf/library` (`./identity`, `./node`), cached `CategoryStore`/`LibraryStore`, migrations, actions, and thin host adapter. |
| **33.2** | [`33.2-multios-game-runner-package/`](33.2-multios-game-runner-package/) | `CONCRETE` / `TO_BE_REVIEWED` | `33.1` | Relocate and harden MultiOS `GameRunnerManager` (`windows`/`linux`/`macos`, `.app`/Mach-O, Wine/Whisky/CrossOver, XDG, `cachedRunners` invalidation, persisted `LibraryConfig.runnerSettings`). |
| **34** | [`34-app-updater-unification-and-macos-hardening/`](34-app-updater-unification-and-macos-hardening/) | `CONCRETE` / `TO_BE_REVIEWED` | `29` | Purge dead updater code, pure `installer-contract.ts`, unified semver, strict types, `VerifiedArtifactDownloader`, honest macOS/Linux strategy, case-preserving `install-handoff.ts`. |
| **35** | [`35-typed-ipc-membrane-and-window-lifecycle/`](35-typed-ipc-membrane-and-window-lifecycle/) | `HORIZON` / `TO_BE_REVIEWED` | Wave 1 (`30.1`, `31`–`34`) | Typed IPC DTOs, uniform `senderFrame` + error wire envelope, persisted startup update-mode policies, controller splits, and instance-scoped `MainWindowController`. |
| **36** | [`36-renderer-state-normalization-and-ui-decomposition/`](36-renderer-state-normalization-and-ui-decomposition/) | `HORIZON` / `TO_BE_REVIEWED` | `30.1`, `31`–`33.1`, `35` | Normalized `UiRuntimeState`, `SaveEditorStore` structural sharing, `UiPreferencesStore` + mascot separation, root providers, and `SettingsModal`/`SaveEditorSearchBar`/`LibraryGrid` decomposition. |
| **03** | [`03-virtual-nested-folders-and-workspaces/`](03-virtual-nested-folders-and-workspaces/) | Long-term | `33.1`, `36` | Virtual nested folders and Favorite Desk / Library dual workspaces. |
| **05** | [`05-macos-implementation/`](05-macos-implementation/) | Long-term | `33.2`, `34`, `35` | Native macOS runtime capabilities, signed `.app`/DMG updater flow, and Whisky/CrossOver integration. |

---

## Implemented Epics

| Epics | Scope |
| :---: | :--- |
| **01–02, 06–18** | Core `@yumeshelf/engine` & `@yumeshelf/translator`, MultiOS seams, React 19 UI, Folder DnD/FLIP, Mascot Hide-and-Seek, ES3/GVAS/SOL/RGSS/Utage codecs, metadata durability, BYOK & Bergamot offline NMT. |
| **04.1–04.3, 19–22** | Add-on platform (`@yumeshelf/addons`), Electron host & unified UI, Task Runner & Credential Vault, Chromium & Win32 background add-ons, `@yumeshelf/playtime`, `XUnity.AutoTranslator` add-on migration. |
| **23–29, 37–39** | Heavy tools & registry ops, headless addon-host extraction, JSON schema dialects & Fungus, Unity AES discovery, Node task runtime, `addon-rpgm-pretranslator` v1/v2, dead-code & host hygiene, managed items & persistent lifecycle, `addon-xunity-autotranslator` v2. |
