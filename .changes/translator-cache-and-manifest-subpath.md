---
bump: patch
---
- [translator] Exposed browser-safe `@yumeshelf/translator/bergamot-manifest` subpath (manifest, route planning, 10-language search catalog, CJK preset helper, and bounded concurrency queue) with strict bundler guard allowlisting, and deduplicated `BergamotModelPanel` and `BergamotLanguageCombobox` onto it.
- [translator] Extracted `FileTranslationCache` behind `@yumeshelf/translator/file-cache` and consolidated translation config normalization and `SaveEditorTranslationOrchestrator` into `@yumeshelf/translator`.
