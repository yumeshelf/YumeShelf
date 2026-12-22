# 02 — Decommission `unity-mono-bin.ts`, `.NET` Binary Blobs, and Wire `originalBuffer` Round-Trip

## Epic
PRD: Pure-TypeScript `MS-NRBF` BinaryFormatter & Hikari Sky `finfo` Codec

## Status
planned

## Blocked by
- `01` — Implement Pure-TypeScript `MS-NRBF` BinaryFormatter AST Codec and Hikari Sky `finfo` Support

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **Decommission `unity-mono-bin.ts`, `src/main/save-editor/bin/*` Blobs, and `scripts/save-converter/`**:
  - **Files:** **[DELETE]** [src/main/save-editor/formats/unity-mono-bin.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/unity-mono-bin.ts), **[DELETE]** [src/main/save-editor/bin/ModernSaveConverter.dll](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/bin/ModernSaveConverter.dll), **[DELETE]** [src/main/save-editor/bin/ModernSaveConverter.deps.json](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/bin/ModernSaveConverter.deps.json), **[DELETE]** [src/main/save-editor/bin/ModernSaveConverter.runtimeconfig.json](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/bin/ModernSaveConverter.runtimeconfig.json), **[DELETE]** [src/main/save-editor/bin/ICSharpCode.Decompiler.dll](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/bin/ICSharpCode.Decompiler.dll), **[DELETE]** [src/main/save-editor/bin/System.Collections.Immutable.dll](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/bin/System.Collections.Immutable.dll), **[DELETE]** [src/main/save-editor/bin/System.Reflection.Metadata.dll](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/bin/System.Reflection.Metadata.dll), **[DELETE]** [scripts/save-converter/build.js](file:///D:/Projects/YumeShelf-Org/YumeShelf/scripts/save-converter/build.js), **[DELETE]** [scripts/save-converter/test_save_conversion.js](file:///D:/Projects/YumeShelf-Org/YumeShelf/scripts/save-converter/test_save_conversion.js), **[DELETE]** [scripts/save-converter/verify_roundtrip.js](file:///D:/Projects/YumeShelf-Org/YumeShelf/scripts/save-converter/verify_roundtrip.js), **[DELETE]** [scripts/save-converter/ModernSaveConverter/ModernSaveConverter.csproj](file:///D:/Projects/YumeShelf-Org/YumeShelf/scripts/save-converter/ModernSaveConverter/ModernSaveConverter.csproj), **[DELETE]** [scripts/save-converter/ModernSaveConverter/Program.cs](file:///D:/Projects/YumeShelf-Org/YumeShelf/scripts/save-converter/ModernSaveConverter/Program.cs), **[MODIFY]** [packages/yume-engine/src/save-workspace/workspace-engine.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-workspace/workspace-engine.ts) *(post-`30.1`)*, **[MODIFY]** [src/main/save-editor/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/index.ts), **[MODIFY]** [package.json](file:///D:/Projects/YumeShelf-Org/YumeShelf/package.json)
  - Delete `src/main/save-editor/formats/unity-mono-bin.ts` (completing removal of `src/main/save-editor/formats/`), delete all 6 `.NET` blobs in `src/main/save-editor/bin/` and `scripts/save-converter/`, and remove `"src/main/save-editor/bin/**/*"` and `"dist/main/save-editor/bin/**/*"` from `copy:assets` and `build.asarUnpack` in `package.json`.
  - Pass `originalBuffer` into `YumeEngine.encodeSaveFile` / `YumeEngine.applySaveUpdates` for `'unity-binary-formatter'` inside `SaveWorkspaceEngine` so full writes and surgical updates both round-trip in-memory.
- [ ] 2. **Update Host Contract Tests**:
  - **Files:** **[MODIFY]** [tests/save-editor-contracts.test.js](file:///D:/Projects/YumeShelf-Org/YumeShelf/tests/save-editor-contracts.test.js)
  - Verify `unity-binary-formatter` contract routing passes `originalBuffer` and works with zero `.NET` artifacts present.

## Acceptance Criteria
- [ ] `src/main/save-editor/formats/`, `src/main/save-editor/bin/`, and `scripts/save-converter/` no longer exist on disk, and `package.json` no longer copies or unpacks `.dll` blobs.
- [ ] Execute automated verification command: `pnpm --filter @yumeshelf/engine test && pnpm --filter @yumeshelf/engine typecheck && npm run compile:main && npm run typecheck && node --test tests/save-editor-contracts.test.js tests/save-data-engine.test.js`.

## Verification Command
```bash
pnpm --filter @yumeshelf/engine test && pnpm --filter @yumeshelf/engine typecheck && npm run compile:main && npm run typecheck && node --test tests/save-editor-contracts.test.js tests/save-data-engine.test.js
```
