# 02 — Mark Verified Seal Hash Field Read-Only in Generic JSON Schema

## Epic
PRD: JSON Integrity Envelope Verification and Re-Signing

## Status
planned

## Blocked by
- `01` — Self-Verifying JSON Integrity Seal Helper & Codec Re-Signing

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve initial intended UXUI and all unmentioned existing behaviors. Do NOT alter, restyle, or remove anything unasked.

Expose verified top-level integrity-seal hash fields as `readOnly: true` during both eager and lazy Generic JSON schema extraction so the Save Editor UI and Save Translator never edit a managed digest directly.

- [ ] 1. **Mark verified `sealMeta.hashKey` read-only in Generic JSON extraction**:
  - **Files:** **[MODIFY]** [generic-json.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/src/save-codecs/schema/generic-json.ts)
  - Import `readJsonIntegritySealMeta` from `../json-integrity-seal.js`.
  - In `extractGenericJsonSchema` (root scalar branch emitting to `'variables'`), read `const sealMeta = readJsonIntegritySealMeta(rawData);` once before iterating root keys and pass `readOnly: true` (via `addField('variables', propKey, val, 0, 'number', undefined, isSealedHash ? true : undefined)`) when `propKey === sealMeta?.hashKey`.
  - In `extractGenericJsonTab` (`tabId === 'variables'` root scalar branch), apply the exact same `sealMeta?.hashKey` check so lazy per-tab extraction matches eager extraction.
- [ ] 2. **Add schema extraction regression tests**:
  - **Files:** **[MODIFY]** [save-schema-extraction.test.ts](file:///D:/Projects/YumeShelf-Org/YumeShelf/packages/yume-engine/tests/save-schema-extraction.test.ts)
  - Verify `extractSaveSchema('pure-json', decoded)` sets `readOnly: true` on `variables:mSha256` when `decoded` carries a verified `JSON_INTEGRITY_SEAL_META` for `mSha256`, while leaving `mData` fields editable.
  - Verify `extractGenericJsonTab(decoded, 'variables', ...)` sets `readOnly: true` on the verified `hashKey` field.
  - Verify an unverified hash-like top-level field (for example a salted/mismatched `mSha256` without `JSON_INTEGRITY_SEAL_META`) does not set `readOnly: true`.

## Acceptance Criteria
- [ ] Both `extractSaveSchema` (eager) and `extractGenericJsonTab` (lazy `'variables'` tab) emit `readOnly: true` for the verified top-level `sealMeta.hashKey` field.
- [ ] Editable payload fields and unverified hash-like fields are not marked `readOnly: true`.
- [ ] Execute automated verification command: `cd packages/yume-engine && npm test && npm run typecheck`.

## Verification Command
```bash
cd packages/yume-engine && npm test && npm run typecheck
```
