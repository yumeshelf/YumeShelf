---
bump: minor
---
- Save Editor now splits large multi-slot generic JSON saves into per-slot tabs loaded on demand, with a bounded main-process decoded session cache and progressive loading for All, global Search, Translate, and Export/Copy JSON actions.
- Generic JSON and Fungus schema traversal now enforce the 100,000 node-visit cap per tab by default, raise it to 1,000,000 when large saves are allowed, surface a recoverable `SAVE_VISIT_LIMIT_EXCEEDED` prompt, and omit oversized opaque base64/data-URI blobs from editable fields while preserving them verbatim on save.
