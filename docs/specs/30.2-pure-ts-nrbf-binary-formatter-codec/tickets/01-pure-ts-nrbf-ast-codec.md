# 01 — Implement Pure-TypeScript `MS-NRBF` BinaryFormatter AST Codec and Hikari Sky `finfo` Support

## Epic
PRD: Pure-TypeScript `MS-NRBF` BinaryFormatter & Hikari Sky `finfo` Codec

## Status
planned

## Blocked by
None — can start immediately

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **Pure-TypeScript AST-Preserving `MS-NRBF` (`.NET BinaryFormatter`) & Hikari Sky `finfo` Codec in `@yumeshelf/engine`**:
  - **Files:** **[NEW]** [packages/yume-engine/src/save-codecs/nrbf-ast.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-codecs/nrbf-ast.ts), **[MODIFY]** [packages/yume-engine/src/save-codecs/unity-binary-formatter.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-codecs/unity-binary-formatter.ts), **[MODIFY]** [packages/yume-engine/src/save-codecs/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-codecs/index.ts), **[MODIFY]** [packages/yume-engine/src/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/index.ts)
  - Implement a zero-dependency, in-memory `MS-NRBF` binary stream reader/writer (`nrbf-ast.ts`) supporting `SerializedStreamHeader` (`0x00`), `ClassWithId` (`0x01`), `SystemClassWithMembers` (`0x02`), `ClassWithMembers` (`0x03`), `SystemClassWithMembersAndTypes` (`0x04`), `ClassWithMembersAndTypes` (`0x05`), `BinaryObjectString` (`0x06`), `BinaryArray` (`0x07`), `MemberPrimitiveTyped` (`0x08`), `MemberReference` (`0x09`), `ObjectNull` (`0x0A`), `MessageEnd` (`0x0B`), `BinaryLibrary` (`0x0C`), `ObjectNullMultiple256` (`0x0D`), `ObjectNullMultiple` (`0x0E`), `ArraySinglePrimitive` (`0x0F`), `ArraySingleObject` (`0x10`), and `ArraySingleString` (`0x11`), enforcing `maxDecompressedBytes` / recursion depth ceilings and throwing `SaveCodecError('PARSE_FAILED' | 'SAVE_TOO_LARGE')` on malformed or cyclic mutation inputs.
  - Support clean JSON projection of auto-property backing fields (`<Prop>k__BackingField`), `System.Collections.Generic.List` (`_items`/`_size`), `System.Collections.Generic.Dictionary` (`entries`/`count`/`Comparer` including Mono `InternalStringComparer`), and Unity `Hashtable`/primitive arrays, while preserving the original NRBF AST (or reconstructing from `originalBuffer`) on `encode()` and `applySaveUpdates()` so unmodified binary metadata, library IDs, and object references round-trip losslessly with zero `Assembly-CSharp.dll` loading, zero `os.tmpdir()` temp files, and zero subprocess calls.
  - Include deterministic sniffing and round-trip support for Hikari Sky XOR-LCG `finfo.bin` flag-table files (`uint32LE(0) ^ -746806706 === rawBuffer.length`, LCG seed `2369738012u`).
- [ ] 2. **Pure-TS NRBF & `finfo` Round-Trip Contract Tests**:
  - **Files:** **[NEW]** [packages/yume-engine/tests/nrbf-binary-formatter.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/nrbf-binary-formatter.test.ts)
  - Test byte-accurate NRBF decode -> surgical delta update -> re-encode -> re-decode round-trips across custom Unity `[Serializable]` classes, `ClassWithId` shared metadata records, `Dictionary<string, int>` / `List<string>`, `ArraySinglePrimitive` (`Int32`, `Boolean`, `Double`, `Single`), shared `MemberReference` strings, Hikari Sky `finfo.bin` XOR payloads, and fail-fast `SaveCodecError` rejection on truncated/corrupt streams across Windows, Linux, and macOS without `dotnet`.

## Acceptance Criteria
- [ ] `UnityBinaryFormatterSaveCodec` decodes, surgically updates, and encodes `.NET` NRBF and Hikari Sky `finfo` saves 100% in-memory in pure TypeScript with zero `node:child_process`, `node:fs`, `os.tmpdir()`, `dotnet`, or `Assembly-CSharp.dll` dependencies.
- [ ] Execute automated verification command: `pnpm --filter @yumeshelf/engine test && pnpm --filter @yumeshelf/engine typecheck`.

## Verification Command
```bash
pnpm --filter @yumeshelf/engine test && pnpm --filter @yumeshelf/engine typecheck
```
