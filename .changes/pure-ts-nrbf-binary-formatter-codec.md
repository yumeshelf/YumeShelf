---
bump: minor
---
- [save-codecs] Replaced external `.NET` `ModernSaveConverter.dll` subprocess execution with a pure-TypeScript AST-preserving `MS-NRBF` BinaryFormatter codec (`nrbf-ast.ts`) and isolated Hikari Sky XOR-LCG `finfo` sub-codec (`hikari-sky-finfo.ts`) in `@yumeshelf/engine`.
- [save-editor] Removed `src/main/save-editor/formats/unity-mono-bin.ts`, all `.NET` binary blobs in `src/main/save-editor/bin/`, `scripts/save-converter/`, stale `.gitignore` entry, `DEFAULT_STRATEGY_OVERRIDES`, and `.dll` copy/unpack packaging globs in `package.json` (preserving legacy strategy aliases in `STRATEGY_CANONICAL_MAP`).
- [save-workspace] Added bounded two-step strategy resolution and `originalBuffer` disk fallback for non-surgical `SaveWorkspaceEngine.writeSave` full writes when `NRBF_WIRE_META` is stripped, with a 4,096-byte prefix probe to avoid full-file reads on unsupported or `unity-aes-json` files.
