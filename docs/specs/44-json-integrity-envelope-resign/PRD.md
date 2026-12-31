# PRD: JSON Integrity Envelope Verification and Re-Signing

- **Change Mode:** `BROWNFIELD`
- **Spec Depth:** `CONCRETE`
- **Review Status:** `REVIEWED`
- **Reviewed-At-Commit:** `d40d4322132b84bb8904f1bd622dd102c8905f44`

## Intent
Allow users to edit JSON-backed game saves wrapped in self-verifying unsalted integrity-hash envelopes (such as `{ mData, mSha256 }` or `{ money, checksum }`) so that re-encoded saves remain accepted by the game without requiring manual hash recomputation, while leaving unverified or unrelated hash-like fields untouched.

## Hard Constraints
- Never modify or overwrite a hash-like field unless its original value matches a computed full-length digest over the unedited payload prior to mutation.
- Never alter byte-level round-trip output for existing unsealed `pure-json`, `keyed-json`, or `unity-aes-json` saves.
- Do not introduce per-game codecs for generic envelope hashing patterns; reuse a single shared helper across JSON-backed codecs.
- Never attempt substring/truncated matching (e.g. 4-character prefix/suffix/middle slices) due to false-positive corruption risk.
- Document known cryptographic, serialization, and game-rule limitations directly in the helper module header comment.

## Problem Framing
JSON-backed codecs (`pure-json`, `keyed-json`, `unity-aes-json`) decode payloads into plain objects and re-serialize them on write without modeling sibling integrity digests. For example, games using `{ mData, mSha256 }` (where `mSha256` is the lowercase hex SHA-256 of UTF-8 `JsonUtility.ToJson(mData)`) reject edited saves when `mData` changes while `mSha256` stays stale. Additionally, `sanitizeDeep` in [sanitize.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-codecs/sanitize.ts) copies only enumerable string keys via `Object.keys`, so any non-enumerable `Symbol` metadata attached to a decoded root object is silently dropped unless read before sanitization or re-attached.

## Solution
Add a shared, self-verifying JSON integrity-seal helper module inside `@yumeshelf/engine` (`packages/yume-engine/src/save-codecs/json-integrity-seal.ts`) following the existing `*_WIRE_META` non-enumerable `Symbol` pattern (`ES3_WIRE_META`, `UNITY_AES_JSON_WIRE_META`, `NRBF_WIRE_META`):

1. **Probe on decode (exact proof only):** Inspect top-level scalar string properties matching full-length digest syntax (`md5` 32 hex, `sha1` 40 hex, `sha256` 64 hex, or matching base64 length; `crc32` 8 hex only when the property name hints at `crc` or `checksum`). Test only two canonical targets:
   - `sibling`: a top-level sibling plain object/array payload (e.g. `mData` paired with `mSha256`).
   - `self-omit`: the root object with the candidate hash key and internal codec keys (`$type`, `_userMappings`) omitted.
   Attach `JSON_INTEGRITY_SEAL_META` via `Object.defineProperty(target, JSON_INTEGRITY_SEAL_META, { value: Object.freeze(meta), enumerable: false, configurable: true, writable: false })` only when the computed digest equals (`===`) the original stored value verbatim, capturing `hashKey`, `target`, `payloadKey` (for `sibling`), `algorithm`, `encoding` (`hex-lower`, `hex-upper`, `base64`), hash-target formatting (`hashIndent`, `hashLineEnding`), and outer file formatting (`indent`, `lineEnding`, `trailingNewline`, `hasBom`).
2. **Re-sign on encode (before symbol loss):** In `pure-json`, `keyed-json`, and `unity-aes-json`, read `JSON_INTEGRITY_SEAL_META` **before** calling `sanitizeDeep` (or copying without symbols), recompute the digest over the edited target using `hashIndent`/`hashLineEnding` and the matched serializer/encoding (omitting `$type` and `_userMappings` only when computing the `self-omit` digest, without stripping `$type` from the returned object for codecs like `unity-aes-json`), and write it back to `hashKey` on a shallow clone (preserving caller immutability and existing `*_WIRE_META` behavior).
3. **Lock verified seal field in schema extraction:** When extracting Generic JSON fields (both eager `extractGenericJsonSchema` and lazy `extractGenericJsonTab`), mark the verified top-level `sealMeta.hashKey` field as `readOnly: true` so the Save Editor UI and translator do not edit it. Unverified hash-like fields remain editable.
4. **Skip oversized saves and bound probe work safely:** Skip automatic integrity-seal probing when the UTF-8 byte length (`options?.byteLength ?? Buffer.byteLength(rawText, 'utf8')`) exceeds `MAX_INTEGRITY_PROBE_BYTES` (`16 * 1024 * 1024` bytes), and enforce bounded probe limits (`MAX_INTEGRITY_CANDIDATE_KEYS = 32`, `MAX_INTEGRITY_SIBLING_TARGETS = 16`, `MAX_INTEGRITY_HASH_ATTEMPTS = 64`) stopping on the first verified match to avoid blocking the main thread.

## User Stories
1. As a player editing a `pure-json`, `keyed-json`, or `unity-aes-json` save containing an unsalted `{ mData, mSha256 }` or `{ ..., checksum }` integrity field, I want YumeShelf to recompute the digest automatically on save so the game loads the modified file.
2. As a player editing a save that contains an unrelated hex string, UUID, or salted/HMAC hash field, I want YumeShelf to leave that field untouched so it never corrupts valid saves.
3. As a user in the Save Editor, I want a verified integrity-hash field displayed as read-only so I or the Save Translator do not accidentally overwrite it.

## Implementation Decisions
- **New shared module:** [`json-integrity-seal.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-codecs/json-integrity-seal.ts) exporting:
  - `JSON_INTEGRITY_SEAL_META = Symbol.for('yumeshelf.jsonIntegritySeal.wireMeta')`
  - `MAX_INTEGRITY_PROBE_BYTES = 16 * 1024 * 1024`
  - `MAX_INTEGRITY_CANDIDATE_KEYS = 32`, `MAX_INTEGRITY_SIBLING_TARGETS = 16`, `MAX_INTEGRITY_HASH_ATTEMPTS = 64`
  - `JsonIntegrityAlgorithm = 'md5' | 'sha1' | 'sha256' | 'crc32'`
  - `JsonIntegrityEncoding = 'hex-lower' | 'hex-upper' | 'base64'`
  - `JsonFormatting`: `{ readonly lineEnding: '\r\n' | '\n'; readonly indent: number | string | null; readonly trailingNewline: boolean; readonly hasBom: boolean }`
  - `JsonIntegritySealMeta extends JsonFormatting`: `{ readonly hashKey: string; readonly target: 'sibling' | 'self-omit'; readonly payloadKey?: string; readonly algorithm: JsonIntegrityAlgorithm; readonly encoding: JsonIntegrityEncoding; readonly hashIndent: number | string | null; readonly hashLineEnding: '\r\n' | '\n' }`
  - `JsonIntegrityProbeOptions`: `{ readonly stringify?: (value: unknown, indent?: number | string | null) => string; readonly hasBom?: boolean; readonly byteLength?: number; readonly maxCandidateKeys?: number; readonly maxSiblingTargets?: number; readonly maxHashAttempts?: number }`
  - `detectJsonFormatting(text)` (extracted/shared with [`unity-aes-json.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-codecs/unity-aes-json.ts) and extended to include `hasBom: text.charCodeAt(0) === 0xfeff`)
  - `formatJsonWithFormatting(value, formatting, stringifyFn?)` (shared 4-step formatter applying `indent`, `lineEnding`, `trailingNewline`, and `hasBom` identically across `pure-json.ts`, `keyed-json.ts`, and `unity-aes-json.ts`; `stringifyFn` defaults to a 2-arg `defaultJsonStringify` adapter `(value, indent) => JSON.stringify(value, null, indent ?? undefined)`)
  - `probeAndAttachJsonIntegritySeal(target, rawText, options?)` (defaults `options?.stringify` to `defaultJsonStringify` and resolves `hasBom: options?.hasBom ?? detectedFmt.hasBom`)
  - `readJsonIntegritySealMeta(data)`
  - `applyJsonIntegritySeal(cleanPayload, meta, stringifyFn?)` (defaults `stringifyFn` to `defaultJsonStringify`)
- **CRC32 reuse vs. duplication:** Check whether a shared CRC32 helper is clean to extract from [`renpy-pickle.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-codecs/renpy-pickle.ts) or keep a compact local helper inside `json-integrity-seal.ts` without modifying unrelated `renpy-pickle.ts`. Default to a small self-contained CRC32 helper inside `json-integrity-seal.ts` to keep the diff strictly scoped to JSON integrity handling.
- **Formatting & BOM fidelity for sealed saves:**
  - `pure-json`: when `JSON_INTEGRITY_SEAL_META` is present on `encode`, serialize via `formatJsonWithFormatting` with the captured `indent`, `lineEnding`, `trailingNewline`, and `hasBom` (so pretty-printed or CRLF sealed JSON keeps matching the game's verifier). When absent, keep existing `JSON.stringify(cleanData)` behavior untouched.
  - `keyed-json`: in `decode`, pass the untrimmed UTF-8 text (before `.trim()` strips `\uFEFF` / trailing `\n`) for the direct-JSON branch and the extracted JSON slice for the wrapped branch; in `encode`, read `JSON_INTEGRITY_SEAL_META` before `sanitizeDeep`, recompute the hash using the default 2-arg `defaultJsonStringify` adapter, and serialize via `formatJsonWithFormatting` with `{ ...sealMeta, hasBom: false }` before wrapping with `key + jsonStr + key` -> Base64 -> reverse (`KeyedJsonSaveCodec.encode` has no direct-JSON encode branch, so `\uFEFF` must never be embedded between `key` and `{`). When `sealMeta` is absent, keep exact existing `JSON.stringify(cleanData)` output.
  - `unity-aes-json`: call `probeAndAttachJsonIntegritySeal` inside `finalizeDecoded` (passing `plainText`, `stringify: stringifyUnityJsonWithNonFinite`, and `hasBom: descriptor.hasInnerBom`, since `tryFullDecryptAndParse` strips leading `\uFEFF` before `finalizeDecoded`; `UNITY_AES_JSON_WIRE_META` stays authoritative for emitting inner/outer BOM); in `encode`, read `JSON_INTEGRITY_SEAL_META` before copying `jsonData` to omit `_userMappings`, apply `applyJsonIntegritySeal` with `stringifyUnityJsonWithNonFinite`, and serialize via `formatJsonWithFormatting` using `{ lineEnding: meta.lineEnding, indent: meta.indent, trailingNewline: meta.trailingNewline, hasBom: meta.hasInnerBom === true }` from `UNITY_AES_JSON_WIRE_META` (not `sealMeta`) before encrypting.
- **Module-header Known Limitations comment (mandatory in `json-integrity-seal.ts`):**
  - Salted hashes and HMACs (secret not present in the save file) are not detected or re-signed.
  - Custom post-hash transforms, obfuscation, and truncated/partial hash slices are not supported.
  - Non-JS-canonical serialization (for example Unity `JsonUtility` emitting integer-valued floats as `1.0` while `JSON.stringify` emits `1`, or custom key-order sorters) can fail exact-string checks even when the hash is valid.
  - Game-level semantic invariants (for example `reason <= maximumReason`, cross-collection consistency) and cross-file backup/slot mirroring (for example `SaveData/vol3-beta-save.json` vs `SaveData/SaveSlots/slot-1/vol3-beta-save.json`) are outside codec scope.
- **Schema `readOnly` propagation:** [`generic-json.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-codecs/schema/generic-json.ts) checks `readJsonIntegritySealMeta(rawData)` in both `extractGenericJsonSchema` and `extractGenericJsonTab` (`tabId === 'variables'` root scalar branch) and passes `readOnly: true` to `addField` when `propKey === sealMeta.hashKey`. Notice `createSaveFieldCollector` in [`schema/index.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-codecs/schema/index.ts) already supports `readOnly?: boolean`.
- **Export surface:** Re-export `JSON_INTEGRITY_SEAL_META`, `MAX_INTEGRITY_PROBE_BYTES`, types, and helpers from [`save-codecs/index.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-codecs/index.ts) (picked up by `export * from './save-codecs/index.js'` in [`index.ts`](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/index.ts) without name collisions).

## Intentional Deltas
- **`INTENTIONALLY_CHANGED`**: For `pure-json`, `keyed-json`, and `unity-aes-json` saves carrying a verified top-level unsalted integrity digest (`md5`, `sha1`, `sha256`, or key-hinted `crc32`), encoding now recomputes that digest from the edited payload (and `pure-json` preserves detected formatting/BOM/trailing newline for sealed saves only).
- **`INTENTIONALLY_CHANGED`**: Schema extraction (`extractSaveSchema`, `extractGenericJsonSchema`, `extractGenericJsonTab`) now emits `readOnly: true` for verified top-level integrity-hash fields.

## Testing Decisions
- Primary seam: `@yumeshelf/engine` unit/integration tests executed via `npm test && npm run typecheck` inside `packages/yume-engine`.
- Reuse existing fixture/test conventions (`node:test` + `node:assert/strict` as in `packages/yume-engine/tests/unity-aes-json.test.ts` and `save-schema-extraction.test.ts`).
- Cover: sibling `{ mData, mSha256 }` envelope matching the `lusty-vol3-beta` shape, flat `self-omit` envelope, `md5`/`sha1`/`sha256` (`hex-lower`, `hex-upper`, `base64`), `crc32` with and without key-name hint, pretty-printed outer envelope whose inner digest matches compact JSON (`hashIndent` vs `indent`), non-matching salted/HMAC leaves original untouched, 4-char truncated strings ignored, non-ASCII UTF-8 byte cap skips probing, bounded candidate/sibling/hash-attempt caps stop probing cleanly, `applyJsonIntegritySeal` caller immutability, `sanitizeDeep` symbol-loss regression via both direct `decode -> mutate -> encode` and `applySaveUpdates`, `pure-json` BOM/CRLF/pretty-print/trailing-newline fidelity, `keyed-json` and `unity-aes-json` (including `hasInnerBom: true`) round-trip re-signing, and `readOnly: true` in both eager and lazy schema extraction paths.

## Out of Scope
- Salted hashes, HMACs, custom obfuscated hash functions, or truncated substring scanning.
- Unity float `.0` preservation beyond existing `stringifyUnityJsonWithNonFinite` behavior.
- Game-specific validation rules (e.g. `Vol3ActionCommitter` stat ranges) or cross-file mirroring between `SaveData/` and `SaveSlots/`.
- Renderer warning UI for unverified hash-like fields.
- Changes to non-JSON-envelope codecs (`unity-es3`, `unity-utage`, `unreal-gvas`, `flash-sol`, `rpg-maker-rgss`, `renpy-pickle`, `wolf-sav`).

## Tickets
- `01` — Self-Verifying JSON Integrity Seal Helper & Codec Re-Signing (`tickets/01-json-integrity-seal-helper-and-codec-resign.md`)
- `02` — Mark Verified Seal Hash Field Read-Only in Generic JSON Schema (`tickets/02-schema-readonly-sealed-hash-field.md`)
