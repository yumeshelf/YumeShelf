---
bump: patch
---
- [save-resolvers] Migrated `resolveRenPySave`, `resolveUnitySave`, and `resolveUnrealSave` to `collectAppDataRoots`, replacing substring Wine/macOS detection with `OsRootEntry.source`/`kind` and boundary-safe containment while preserving Ren'Py-specific roots and Unity macOS predicted-path order.
