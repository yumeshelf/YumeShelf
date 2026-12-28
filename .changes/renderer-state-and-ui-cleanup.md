---
bump: patch
---

- [renderer] Added LRU eviction (`250` entries) and refresh invalidation for the `GameIcon` data-URL cache, and validated `http:`/`https:` schemes on the `UpdatesReviewModal` fallback `window.open` branch.
- [addons] Replaced numeric-only `compareSemverLite` in `useAddonsManager` with shared Node-free prerelease-aware `compareSemver` in `src/shared/version-utils.ts`.
- [save-editor] Enabled `migrateUiPreferences` on standalone Save Editor startup, preserved `dirtyKeys`/`modifiedFields` reference stability on non-edit store updates, unified searchbar reload through `handleRetryLoad` (honoring unsaved-changes confirmation and password handoff), and extracted `useSaveTranslationJob`.
- [refactor] Exposed `UiRuntimeStore.getGameByKey`, extracted `versioned-string-list`, split mascot audio assets into `mascot-audio.ts` (disabling `.mp3` data-URI inlining under CSP), removed dead code (`DefaultLibraryPathsList`, `controllerFactory`, unused `GameCard` seams), extracted `useSettingsLibraryController`, shared `executeOptimisticFavoriteToggle`, and replaced remaining async multi-boolean states with discriminated unions across settings, save editor, and `AppErrorBoundary`.
