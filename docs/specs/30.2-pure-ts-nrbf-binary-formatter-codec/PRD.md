# PRD: Pure-TypeScript `MS-NRBF` BinaryFormatter & Hikari Sky `finfo` Codec

- **Change Mode:** `BROWNFIELD`
- **Spec Depth:** `CONCRETE`
- **Review Status:** `TO_BE_REVIEWED`
- **Reviewed-At-Commit:** `ed07a80cd0f4619c91b1c072e4bed843ec94e326` *(split from Epic `30` at `6927a14b`; run `!REC` against `main` before deep review)*
- **Upstream Prerequisite:** `docs/specs/30.1-save-editor-headless-consolidation`

## Problem Statement
`src/main/save-editor/bin/*` ships 3.4 MB of unpacked `.NET 8.0` binary blobs (`ModernSaveConverter.dll`, `ICSharpCode.Decompiler.dll`, etc.), yet `unity-mono-bin.ts` never passes `converterPath` or `dotnet` arguments, reads `%APPDATA%/yumeshelf/library_db.json` with lowercase `'yumeshelf'` (failing on Linux/macOS), falls back to deserializing a game's `.bin` save using **another unrelated game's `Assembly-CSharp.dll`** via `BinaryFormatter.Deserialize` (`SYSLIB0011` arbitrary-code-execution sink), and omits `assemblyPath` on surgical writes.

## Solution
Replace external `.NET` `ModernSaveConverter.dll` subprocess execution with a **pure-TypeScript AST-preserving `MS-NRBF` (`.NET Remoting Binary Format`) + Hikari Sky `finfo` save codec** inside `@yumeshelf/engine` (mirroring the pure-TS Ruby Marshal, Unreal GVAS, and Flash SOL codecs), deleting all 3.4 MB of binary `.dll` blobs in `src/main/save-editor/bin/`, removing `scripts/save-converter/` and `unity-mono-bin.ts`, and eliminating `dotnet` / `Assembly-CSharp.dll` runtime dependencies across Windows, Linux, and macOS.

## User Stories
1. As a player on Windows, Linux, or macOS editing Unity `.NET BinaryFormatter` (`.bin`) saves, I want instant in-memory save decoding and surgical round-trip encoding with zero external `.NET` runtime installation, zero cross-game `Assembly-CSharp.dll` corruption, and zero untrusted CLR code execution.

## Implementation Decisions
- **Pure-TS `MS-NRBF` BinaryFormatter AST Codec:** Parse self-describing NRBF records (`SerializedStreamHeader`, `ClassWithMembersAndTypes`, `SystemClassWithMembersAndTypes`, `ClassWithId`, `BinaryObjectString`, `ArraySinglePrimitive`, `ArraySingleString`, `ArraySingleObject`, `BinaryArray`, `MemberReference`, `ObjectNull*`, `BinaryLibrary`, `MessageEnd`) into a lossless AST + projected JSON view so `encode()` and `applySaveUpdates()` mutate primitive/string/array leaves while preserving exact class names, library IDs, member types, and object-reference graph topology without loading `Assembly-CSharp.dll`. Retain a dedicated magic/header sub-codec for Hikari Sky XOR-LCG `finfo.bin` files (`header ^ -746806706`).
- **Decommission Legacy `.NET` Artifacts:** Delete `src/main/save-editor/formats/unity-mono-bin.ts` (completing removal of `src/main/save-editor/formats/`), all 6 `.NET` blobs in `src/main/save-editor/bin/`, and `scripts/save-converter/`, and remove their `package.json` `copy:assets` / `build.asarUnpack` entries.

## Intentional Deltas
> **Default Preserve (`BROWNFIELD`):** All existing observable behavior, contracts, and `initial intended UXUI` default to **PRESERVE**; only deltas explicitly listed below may change.
- **`INTENTIONALLY_CHANGED`**:
  - Replace external `dotnet` / `ModernSaveConverter` subprocess execution in `UnityBinaryFormatterSaveCodec` with in-memory pure-TypeScript NRBF + `finfo` decoding/encoding, deleting `src/main/save-editor/formats/unity-mono-bin.ts`, `src/main/save-editor/bin/*`, `scripts/save-converter/*`, and their `package.json` `copy:assets` / `asarUnpack` entries.

## Testing Decisions
- **Headless `@yumeshelf/engine` Tests (`packages/yume-engine/tests/nrbf-binary-formatter.test.ts`):** Pure-TS NRBF round-trip fidelity (primitive structs, nested `Dictionary`/`List` backing fields, shared string/object references, `InternalStringComparer`, and Hikari Sky `finfo.bin`) and fail-fast `SaveCodecError` rejection on truncated/corrupt streams across Windows, Linux, and macOS without `dotnet`.
- **Host Contract Parity:** Keep `tests/save-editor-contracts.test.js` and `tests/save-data-engine.test.js` green.

## Out of Scope
- Save folder discovery, wrapper collapse, `SaveWorkspaceEngine`, and `@yumeshelf/engine/save-patch` (covered by `docs/specs/30.1-save-editor-headless-consolidation`).
- Fungus JSON schema dialect projection (`PRD 25`) and Unity AES CBC key discovery (`PRD 26`).

## Tickets
- `01` — Implement Pure-TypeScript `MS-NRBF` BinaryFormatter AST Codec and Hikari Sky `finfo` Support (`tickets/01-pure-ts-nrbf-ast-codec.md`)
- `02` — Decommission `unity-mono-bin.ts`, `.NET` Binary Blobs, and Wire `originalBuffer` Round-Trip (`tickets/02-decommission-dotnet-blobs-and-wire-roundtrip.md`)
