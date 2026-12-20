---
bump: minor
---
- [addons] Added capability-based manifests (`strategy` optional/deprecated), `itemsSchema` categories, `directorySwap` (`O(1)` rename with 4-state recovery), `pinnedActions`, and 3-tier `cleanOnExit` policy with `.yumeshelf-session.json` `schemaVersion: 2`.
- [addons] Added `ManagedItemsService`, fail-closed `addons:list-items` / `addons:delete-item` / `addons:clean-deployed` IPC, Renderer `Actions` & `Items` tabs, dynamic `selectableAs` settings, and 5-locale i18n strings.
- [addons] Emitted zero-dependency `dist/manifest-validator.mjs` bundle from `@yumeshelf/addons` for single-source validation in `addon-registry`.
