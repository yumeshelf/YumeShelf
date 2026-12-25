# 02 — Decommission `unity-mono-bin.ts`, `.NET` Binary Blobs, and Wire Full-Write `originalBuffer` Round-Trip

## Epic
PRD: Pure-TypeScript `MS-NRBF` BinaryFormatter & Hikari Sky `finfo` Codec

## Status
planned

## Blocked by
- `01` — Pure-TypeScript `MS-NRBF` AST codec & Hikari Sky `finfo` codec must land first so `UnityBinaryFormatterSaveCodec` works without `.NET` blobs.

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

- [ ] 1. **Delete `.NET` Blobs, Legacy Shim & C# Project, Update Packaging, and Wire Non-Surgical `originalBuffer` Fallback**:
  - **Files:** **[DELETE]** [src/main/save-editor/formats/unity-mono-bin.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/formats/unity-mono-bin.ts), **[DELETE]** [src/main/save-editor/bin/ModernSaveConverter.dll](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/bin/ModernSaveConverter.dll), **[DELETE]** [src/main/save-editor/bin/ICSharpCode.Decompiler.dll](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/bin/ICSharpCode.Decompiler.dll), **[DELETE]** [src/main/save-editor/bin/System.Collections.Immutable.dll](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/bin/System.Collections.Immutable.dll), **[DELETE]** [src/main/save-editor/bin/System.Reflection.Metadata.dll](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/bin/System.Reflection.Metadata.dll), **[DELETE]** [src/main/save-editor/bin/ModernSaveConverter.deps.json](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/bin/ModernSaveConverter.deps.json), **[DELETE]** [src/main/save-editor/bin/ModernSaveConverter.runtimeconfig.json](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/bin/ModernSaveConverter.runtimeconfig.json), **[DELETE]** [scripts/save-converter/build.js](file:///D:/Projects/YumeShelf-Org/YumeShelf/scripts/save-converter/build.js), **[DELETE]** [scripts/save-converter/test_save_conversion.js](file:///D:/Projects/YumeShelf-Org/YumeShelf/scripts/save-converter/test_save_conversion.js), **[DELETE]** [scripts/save-converter/verify_roundtrip.js](file:///D:/Projects/YumeShelf-Org/YumeShelf/scripts/save-converter/verify_roundtrip.js), **[DELETE]** [scripts/save-converter/ModernSaveConverter/ModernSaveConverter.csproj](file:///D:/Projects/YumeShelf-Org/YumeShelf/scripts/save-converter/ModernSaveConverter/ModernSaveConverter.csproj), **[DELETE]** [scripts/save-converter/ModernSaveConverter/Program.cs](file:///D:/Projects/YumeShelf-Org/YumeShelf/scripts/save-converter/ModernSaveConverter/Program.cs), **[MODIFY]** [.gitignore](file:///D:/Projects/YumeShelf-Org/YumeShelf/.gitignore), **[MODIFY]** [package.json](file:///D:/Projects/YumeShelf-Org/YumeShelf/package.json), **[MODIFY]** [src/main/save-editor/index.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/src/main/save-editor/index.ts), **[MODIFY]** [packages/yume-engine/src/save-workspace/workspace-engine.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-workspace/workspace-engine.ts), **[NEW]** [.changes/pure-ts-nrbf-binary-formatter-codec.md](file:///D:/Projects/YumeShelf-Org/YumeShelf/.changes/pure-ts-nrbf-binary-formatter-codec.md)
  - Remove any local/untracked build artifacts inside `scripts/save-converter/ModernSaveConverter/obj/` (if present), remove the empty `src/main/save-editor/formats/`, `src/main/save-editor/bin/`, and `scripts/save-converter/` directories after deleting their files, and remove the stale `scripts/save-converter/` entry at `.gitignore:37`.
  - In `package.json`:
    - Update `scripts["copy:assets"]` (line 19) to remove `"src/main/save-editor/bin/**/*"` while preserving `"src/locales/builtins/**/*"` (`copyfiles -u 1 "src/locales/builtins/**/*" dist`) so `.github/workflows/release.yml` and `scripts/release.js` continue to work.
    - Remove `"dist/main/save-editor/bin/**/*"` from `build.asarUnpack` (line 74).
  - In `src/main/save-editor/index.ts`: remove unused `type CanonicalSaveStrategy` import (`line 13`), `import unityMonoBin from './formats/unity-mono-bin'` (`line 24`), `DEFAULT_STRATEGY_OVERRIDES` (`lines 100-102`), and `strategyOverrides: DEFAULT_STRATEGY_OVERRIDES,` (`line 322`), leaving `SaveWorkspaceEngine`'s optional `strategyOverrides` seam intact for tests.
  - In `packages/yume-engine/src/save-workspace/workspace-engine.ts`: import `NRBF_WIRE_META`, `UNITY_AES_JSON_WIRE_META`, and `isHikariSkyFinfoMagic` from `../save-codecs/index.js` and `isDotNetBinaryFormatterMagic` from `../save-codecs/binary-magic.js`. In the non-surgical full-write branch (`lines 984–1011`), replace the unconditional `this.findFormatWithStrategy(fileName, undefined, updatesOrData, encodeContext)` with bounded two-step resolution that short-circuits disk reads when `NRBF_WIRE_META` is present and uses a bounded 4,096-byte prefix probe (matching `assertUnitySniffedCandidate` at `workspace-engine.ts:1250-1261`) before ever calling `readFile` on unknown/non-`.bin` files:
    ```ts
    const hasNrbfWireMeta =
      updatesOrData !== null &&
      typeof updatesOrData === 'object' &&
      Boolean((updatesOrData as Record<PropertyKey, unknown>)[NRBF_WIRE_META]);
    const hasUnityAesJsonWireMeta =
      updatesOrData !== null &&
      typeof updatesOrData === 'object' &&
      Boolean((updatesOrData as Record<PropertyKey, unknown>)[UNITY_AES_JSON_WIRE_META]);
    const hasOriginalBuffer =
      Buffer.isBuffer(encodeContext.originalBuffer) && encodeContext.originalBuffer.length > 0;
    let strategy = detectSaveStrategy(fileName, undefined, updatesOrData, encodeContext);
    const isBufferlessAesFallback =
      strategy === 'unity-aes-json' && !hasUnityAesJsonWireMeta && Boolean(encodeContext.unityAesKey);
    let existingStat:
      | { size: number; isDirectory(): boolean; isFile(): boolean; mtimeMs?: number }
      | undefined;

    if (
      hasOriginalBuffer &&
      (strategy === null || isBufferlessAesFallback) &&
      (isDotNetBinaryFormatterMagic(encodeContext.originalBuffer!) ||
        isHikariSkyFinfoMagic(encodeContext.originalBuffer!))
    ) {
      strategy = 'unity-binary-formatter';
    } else if (
      (strategy === null || (!hasNrbfWireMeta && !hasOriginalBuffer && isBufferlessAesFallback)) &&
      (await this.fileSystem.exists(savePath))
    ) {
      existingStat = await this.fileSystem.stat(savePath);
      if (!existingStat.isFile()) {
        throw new Error(`Target save path is not a regular file: ${fileName}`);
      }
      if (existingStat.size >= 8) {
        const toRead = Math.min(existingStat.size, 4096);
        let handle: IFileHandle | null = null;
        let headerSlice: Buffer = Buffer.alloc(0);
        try {
          handle = await this.fileSystem.open(savePath);
          headerSlice = await handle.read(0, toRead);
        } finally {
          await handle?.close().catch(() => {});
        }
        if (
          isDotNetBinaryFormatterMagic(headerSlice) ||
          isHikariSkyFinfoMagic(headerSlice, existingStat.size)
        ) {
          strategy = 'unity-binary-formatter';
        }
      }
    }

    if (
      strategy === 'unity-binary-formatter' &&
      !hasNrbfWireMeta &&
      !hasOriginalBuffer &&
      (existingStat !== undefined || (await this.fileSystem.exists(savePath)))
    ) {
      const stat = existingStat ?? (await this.fileSystem.stat(savePath));
      if (!stat.isFile()) {
        throw new Error(`Target save path is not a regular file: ${fileName}`);
      }
      const maxBytes = resolveMaxBufferSizeBytes(
        safeWriteOptions.maxBufferSizeBytes,
        safeWriteOptions.allowLargeSaves
      );
      if (maxBytes !== undefined && stat.size > maxBytes) {
        throw new Error(formatSaveTooLargeCodecMessage(stat.size, maxBytes, 'Save file'));
      }
      const rawBufferForFallback = toBuffer(await this.fileSystem.readFile(savePath));
      if (maxBytes !== undefined && rawBufferForFallback.length > maxBytes) {
        throw new Error(
          formatSaveTooLargeCodecMessage(rawBufferForFallback.length, maxBytes, 'Save file')
        );
      }
      if (rawBufferForFallback.length > 0) {
        encodeContext.originalBuffer = rawBufferForFallback;
      }
    }

    if (!strategy) {
      throw new Error(`Unsupported save file format for file: ${fileName}`);
    }
    const override = this.strategyOverrides[strategy];
    ```
    *(Surgical updates populate `originalBuffer: Buffer.isBuffer(options?.originalBuffer) && options.originalBuffer.length > 0 ? options.originalBuffer : rawBuffer` inside `applySaveUpdates` at `packages/yume-engine/src/save-codecs/index.ts:955`, updated in Ticket `01`.)*
  - Keep legacy strategy alias strings (`'unity-mono'`, `'unity-mono-bin'`, `'binary-formatter'`, `'modern-save-converter'`) in `STRATEGY_CANONICAL_MAP` and `packages/yume-engine/tests/save-schema-extraction.test.ts:149-152` for backward compatibility.
  - Add `.changes/pure-ts-nrbf-binary-formatter-codec.md` with `bump: minor` frontmatter and concise technical notes per `AGENTS.md:9`.
- [ ] 2. **Migrate Host Contract Tests & Add Full-Write `originalBuffer` Workspace Tests**:
  - **Files:** **[MODIFY]** [tests/save-editor-contracts.test.js](file:///D:/Projects/YumeShelf-Org/YumeShelf/tests/save-editor-contracts.test.js), **[MODIFY]** [tests/save-folder-resolver-cross-platform.test.js](file:///D:/Projects/YumeShelf-Org/YumeShelf/tests/save-folder-resolver-cross-platform.test.js), **[MODIFY]** [packages/yume-engine/tests/save-workspace-engine.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/save-workspace-engine.test.ts)
  - In `tests/save-editor-contracts.test.js`, remove the `unityMonoBin` import (`line 8`) and stale comment (`line 10`), replace `'unity-mono-bin': unityMonoBin` (`line 24`) with `'unity-binary-formatter': makeEngineFormat('unity-binary-formatter')`, and update `lines 151–152` to `formats['unity-binary-formatter'].match(...)` (preserving contract matrix coverage); in `tests/save-folder-resolver-cross-platform.test.js:440,443-444`, remove `unityMonoBin` and assert `YumeEngine.detectSaveStrategy('save.bin') === 'unity-binary-formatter'` and `YumeEngine.detectSaveStrategy('save.rpgsave') !== 'unity-binary-formatter'`.
  - Instrument `readFileCalls`, `statCalls`, and opened handle read length / `close()` calls in `createMemoryWritableFs` (or a spy wrapper) in `packages/yume-engine/tests/save-workspace-engine.test.ts`, and add non-surgical `SaveWorkspaceEngine.writeSave` full-write tests covering:
    1. A synthetic NRBF `.bin` save (with `NRBF_WIRE_META` stripped) verifying `originalBuffer` is read from `savePath` both when `options.originalBuffer` is omitted and when `options.originalBuffer` is `Buffer.alloc(0)` (0 bytes), with `maxBytes` enforcement, and round-trips cleanly with zero `.NET` artifacts present.
    2. A non-`.bin` Hikari Sky `finfo` save (e.g., `finfo.dat`, with `NRBF_WIRE_META` stripped) mutating at least one flag value before calling `writeSave`, re-reading and decoding `finfo.dat` to assert both the mutated flag and unchanged sibling flags survive, and asserting `writeSave` rejects with `SAVE_TOO_LARGE` (`formatSaveTooLargeCodecMessage`) when `maxBufferSizeBytes` is smaller than the on-disk file size.
    3. An unsupported large `.dat` file (e.g., `> 4096` bytes with non-NRBF / non-`finfo` magic) asserting `writeSave` rejects with `/Unsupported save file format/i` (not `SAVE_TOO_LARGE`), `openCalls` includes `savePath` with read length `<= 4096`, the opened handle's `close()` ran, and `readFileCalls` excludes `savePath` (`length === 0`).
    4. A `writeSave` call carrying live `NRBF_WIRE_META` with `options.originalBuffer` omitted (and `createBackup: false`, or asserting `openCalls`, `statCalls`, and `readFileCalls` exclude `savePath`) succeeding without reading `savePath` from disk.
    5. Non-surgical `writeSave` with `NRBF_WIRE_META` stripped while a `unityAesKey` is supplied or cached (via `loadSave` + `exePath` `mtimeMs`): (a) both a `.bin` NRBF save and a non-`.bin` Hikari Sky `finfo.dat` save still route to `'unity-binary-formatter'` (output bytes match NRBF/`finfo` magic and re-decode with mutations/siblings intact, `openCalls` read `<= 4096` and `handle.close()` ran), and (b) a genuine non-NRBF/non-`finfo` `unity-aes-json` file (e.g., `data.dat`) with `unityAesKey` still routes to `'unity-aes-json'` without calling `readFile`.
    6. Non-surgical `writeSave` for a non-`.bin` file (e.g., `finfo.dat`) with `NRBF_WIRE_META` stripped, no `unityAesKey` supplied/cached, and a valid non-empty `options.originalBuffer` (both when `savePath` does not yet exist on disk and when it already exists), asserting it routes to `'unity-binary-formatter'` with zero `open`/`stat`/`readFile` fallback calls on `savePath` and writes valid round-trippable bytes.

## Acceptance Criteria
- [ ] `src/main/save-editor/formats/`, `src/main/save-editor/bin/`, and `scripts/save-converter/` no longer exist on disk, `.gitignore:37` is removed, `package.json` no longer copies or unpacks `.dll` blobs (while keeping `src/locales/builtins/**/*` in `copy:assets`), `src/main/save-editor/index.ts` has zero `unity-mono-bin` / `DEFAULT_STRATEGY_OVERRIDES` / unused `CanonicalSaveStrategy` references, `.changes/pure-ts-nrbf-binary-formatter-codec.md` exists, and legacy strategy aliases in `STRATEGY_CANONICAL_MAP` remain intact.
- [ ] `SaveWorkspaceEngine.writeSave` performs bounded two-step strategy resolution: short-circuiting disk reads when `NRBF_WIRE_META` is truthy, probing at most 4,096 bytes inside `try / finally` (`handle.close()`) when `strategy === null` or bufferless Tier 3b `unityAesKey` fallback (`!hasNrbfWireMeta && !hasOriginalBuffer && isBufferlessAesFallback`, plus in-memory magic check when `hasOriginalBuffer && (strategy === null || isBufferlessAesFallback)`) and `stat.size >= 8` without calling `readFile` on unsupported or genuine `unity-aes-json` files, and reading `originalBuffer` from `savePath` (guarded by `stat.isFile()`, `Buffer.isBuffer`, pre- and post-read `maxBytes`, and `rawBufferForFallback.length > 0`) on non-surgical full writes for `.bin` NRBF and non-`.bin` `finfo.dat` saves when `NRBF_WIRE_META` is absent (including when `options.originalBuffer` is `Buffer.alloc(0)`), verified by all 6 test cases in `save-workspace-engine.test.ts`.
- [ ] `process-runner.test.ts`, `save-editor-contracts.test.js`, `save-folder-resolver-cross-platform.test.js`, `save-data-engine.test.js`, and `save-schema-extraction.test.ts` pass with zero remaining `require(...unity-mono-bin)` references outside `docs/`.
- [ ] Execute automated verification command: `pnpm --filter @yumeshelf/engine test && pnpm --filter @yumeshelf/engine typecheck && npm run compile:main && npm run typecheck && node --test tests/save-editor-contracts.test.js tests/save-data-engine.test.js tests/save-folder-resolver-cross-platform.test.js`.

## Verification Command
```bash
pnpm --filter @yumeshelf/engine test && pnpm --filter @yumeshelf/engine typecheck && npm run compile:main && npm run typecheck && node --test tests/save-editor-contracts.test.js tests/save-data-engine.test.js tests/save-folder-resolver-cross-platform.test.js
```
