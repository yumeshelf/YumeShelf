---
bump: minor
---
- [addons] Added declarative `visibleWhen` conditional field visibility and `optionLabels` support to `AddonConfigField` and `AddonActionInputField`, exported browser-safe transitive `isAddonFieldVisible` from `@yumeshelf/addons/capabilities`, wired conditional rendering and hidden-field pruning/preservation across `task-parser.ts`, `AddonSettingsForm`, and `AddonTaskInputModal`, added `activeCategory.description` display in `AddonItemsTab`, added optional `{{sharedModelsDir}}` built-in placeholder wired from `AddonHostService`, added shared `addonDataDir` delete guard (`hasTaskForAddon`) in `ManagedItemsService`, and tightened `.addons-task-input-form` modal scroll containment.
