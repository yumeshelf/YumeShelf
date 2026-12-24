---
bump: patch
---
- [save-editor] Cut over `src/main/save-editor/index.ts` to a thin zero-`electron` host adapter over `@yumeshelf/engine`'s `SaveWorkspaceEngine` and `createNodeWritableFileSystem`, wired `customMappingDir` and `translationsDir` from `src/main.ts`, hardened `www/language_config.json` path containment and `manualPassword` log redaction, switched `translation-cache.ts` to `../core/resilient-rename`, migrated host and `resilientRename` tests, and removed legacy `src/main/save-editor/{engine,es3-recovery,fs-utils,mapping-manager}.ts` modules.
