---
bump: minor
---
- `@yumeshelf/engine` now detects and re-signs verified top-level unsalted JSON integrity-hash envelopes (`md5`, `sha1`, `sha256`, and key-hinted `crc32`, across sibling payload and self-omit root targets) on save for `pure-json`, `keyed-json`, and `unity-aes-json` codecs while leaving unverified hash-like fields untouched.
- Generic JSON schema extraction now marks verified integrity-hash fields `readOnly: true` in both eager and lazy tab paths.
