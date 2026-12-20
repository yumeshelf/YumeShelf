---
bump: patch
---
- [addons] Prevented `prepareGameLaunch` from rejecting the launching game's own active `gameKey` or `logicalGameId` while still blocking other active aliased records sharing the same folder.
- [addons] Automatically unlinked legacy YumeShelf translator symlinks/junctions (pointing strictly inside `<userData>/translators` or `<appData>/YumeShelf/translators`) before shim deployment without recursing into target directories.
