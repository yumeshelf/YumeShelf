---
bump: patch
---
- [updates] Wired auto-update installs to write `install-handoff.ini` (`deleteSetupFile: true`) before launching NSIS and added startup `pruneUpdateCacheDir()` cleanup to remove unreferenced old installers and orphan `.download.*`/`.tmp.*` files from `app-update-cache`.
