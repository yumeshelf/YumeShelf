---
bump: patch
---
- [library] Extracted headless library catalog, schema migrations (`V0 -> V5`), continuity identity, and category tree management into `@yumeshelf/library` (`@yumeshelf/library`, `@yumeshelf/library/identity`, `@yumeshelf/library/node`) and reduced `src/main/library-state/` and `src/main/category-state/` to thin Electron host adapters.
- [engine] Extracted platform-aware executable/bundle scanning (`collectGameCandidates`, `collectGameCandidatesDetailed`, `dedupeCandidates`, `resolveEffectiveEngineExePath`) and engine title resolvers into `@yumeshelf/engine`.
- [library] Preserved Linux case-sensitive path comparisons across scanning and display annotations, aligned `VJ`/`BJ`/`RE` and bare numeric DLSite product codes in continuity and duplicate signatures, and fixed duplicate-group primary-instance targeting across metadata, override, password, hide, and session-finalization actions.
