---
bump: patch
---

- [save-editor] Stripped a single leading UTF-8 BOM (`0xFEFF`) in `safeJsonParse` so UTF-8 BOM-prefixed JSON saves (including Unity IL2CPP `PureJsonSaveCodec` saves) decode without throwing `PARSE_FAILED`.
