---
bump: minor
---
- [save-resolvers] Hardened path normalization, containment, and OS-root collection (`collectAppDataRoots`, package-private app-data denylist, single-pass `deepenSaveFolder`, empty-folder fallthrough).
- [save-resolvers] Unified `appDataFuzzyMatch` across Unity, Unreal, and flat OS Roaming directories with save-file evidence filtering, `scoreBonus` tie-breaking, and post-`realpath` denylist/containment checks.
- [save-resolvers] Added pure Godot metadata reader (`project.godot` and unencrypted standalone/embedded `GDPC` v1-v4 packs) and wired deterministic resolution, denylist, and `realpath` checks into `resolveGodotSave`.
