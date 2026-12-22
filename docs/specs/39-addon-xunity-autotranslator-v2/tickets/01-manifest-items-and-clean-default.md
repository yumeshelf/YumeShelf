# 01 — Update `xunity-autotranslator` Manifest Generator, CI Verification & README

## Epic
PRD: XUnity.AutoTranslator Wrapper v2 (Managed Items & Persistent Shim Integration)

## Status
completed

## Blocked by
- None — can start immediately (Epic 37 is implemented in YumeShelf `4cc88a5` and `addon-registry` `cf5e147`)

## What to Build
> **Scope Guard:** Implement only what is explicitly specified; preserve all 4 Mono/IL2CPP (`x86`/`x64`) variants, `shimFiles`, `shimTemplates`, `doorstop_config.*.ini`, `configSchema`, and upstream BepInEx/XUnity tags verbatim. For `sync-upstream.yml`, add only the tag allowlist regex, shared `verify-manifest.mjs` check, and `env:` version passing specified below. Do NOT alter, restyle, or remove anything unasked.

Migrate `yumeshelf/addon-xunity-autotranslator` to `v2.0.0` with Epic 37's strategy-free `CapabilityAddonManifest`, `cleanOnExitDefault: false`, and `itemsSchema`, and harden both `release.yml` and `sync-upstream.yml` through a shared zero-dependency manifest verifier.

- [x] 1. **Bump Add-on Version & Update Manifest Generator**:
  - **Files:** **[MODIFY]** [upstream-versions.json](file:///D:/Projects/YumeShelf-Org/addon-xunity-autotranslator/upstream-versions.json), **[MODIFY]** [build-bundle.mjs](file:///D:/Projects/YumeShelf-Org/addon-xunity-autotranslator/scripts/build-bundle.mjs), **[MODIFY]** [manifest.json](file:///D:/Projects/YumeShelf-Org/addon-xunity-autotranslator/manifest.json)
  - Update `addonVersion` from `"1.0.2"` to `"2.0.0"` in `upstream-versions.json`, keeping `bepinexMonoTag`, `bepinexIl2cppTag`, and `xunityTag` unchanged.
  - In `scripts/build-bundle.mjs`:
    - Before constructing download URLs (`lines 90-97`) or archive output paths (`lines 182-183`), validate `addonVersion` and all three upstream tags so `--version` (e.g. from `release.yml:28`) or malformed `upstream-versions.json` entries fail fast offline:
      ```js
      const ADDON_VER_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)?$/;
      const TAG_RE = /^v[0-9]+\.[0-9]+\.[0-9]+(?:\.[0-9]+)?(?:-[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)?$/;
      if (typeof addonVersion !== 'string' || !ADDON_VER_RE.test(addonVersion)) {
        throw new Error(`Invalid addonVersion: ${String(addonVersion)}`);
      }
      for (const [label, tag] of [
        ['bepinexMonoTag', versions.bepinexMonoTag],
        ['bepinexIl2cppTag', versions.bepinexIl2cppTag],
        ['xunityTag', versions.xunityTag],
      ]) {
        if (typeof tag !== 'string' || !TAG_RE.test(tag)) {
          throw new Error(`Invalid upstream tag for ${label}: ${String(tag)}`);
        }
      }
      ```
    - In the manifest object (`lines 191-253`):
      - Remove `strategy: 'shim'`.
      - Add `minAppVersion: '3.2.0'` and `cleanOnExitDefault: false`.
      - Add `itemsSchema` (strictly disjoint from all `shimFiles` / `shimTemplates` targets; no `patterns`, `paths`, `descriptorFile`, or `selectableAs` on `kind: 'deployed-shims'`):
        ```js
        itemsSchema: [
          {
            id: 'translations',
            label: 'Cached Translations',
            description: 'Auto-generated and manually edited XUnity translation dictionaries.',
            kind: 'path',
            root: 'gameDir',
            paths: ['BepInEx/Translation'],
          },
          {
            id: 'logs-and-cache',
            label: 'Logs & Cache',
            description: 'BepInEx runtime log output and disk cache.',
            kind: 'path',
            root: 'gameDir',
            paths: ['BepInEx/LogOutput.log', 'BepInEx/cache'],
          },
          {
            id: 'deployed-shims',
            label: 'Deployed BepInEx Files',
            description: 'BepInEx and XUnity.AutoTranslator shim files deployed into the game directory.',
            kind: 'deployed-shims',
            root: 'gameDir',
          },
        ],
        ```
  - Regenerate `manifest.json` (and `dist/xunity-autotranslator.json`) by running `node scripts/build-bundle.mjs`, verifying all 4 variants (`mono-x64`, `mono-x86`, `il2cpp-x64`, `il2cpp-x86`), `shimFiles`, `shimTemplates`, and `configSchema` remain intact. Note that the `sha256` written during a local build reflects the local zip tool (Windows `Compress-Archive` vs Linux `zip`); the authoritative hash for `addon-registry` is produced by `release.yml` on `ubuntu-latest` during Ticket `02.2`.

- [x] 2. **Add Shared Manifest Verifier & Harden `release.yml` + `sync-upstream.yml`**:
  - **Files:** **[NEW]** [verify-manifest.mjs](file:///D:/Projects/YumeShelf-Org/addon-xunity-autotranslator/scripts/verify-manifest.mjs), **[MODIFY]** [release.yml](file:///D:/Projects/YumeShelf-Org/addon-xunity-autotranslator/.github/workflows/release.yml), **[MODIFY]** [sync-upstream.yml](file:///D:/Projects/YumeShelf-Org/addon-xunity-autotranslator/.github/workflows/sync-upstream.yml)
  - Create zero-dependency `scripts/verify-manifest.mjs` exporting `verifyManifest(manifest, expectedVersion)` and `hasPathOverlap(a, b)`, and guarding its CLI entrypoint (`if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) { ... }`) so importing helpers never triggers CLI execution:
    - Determine `expectedVersion = (process.env.EXPECTED_VERSION || '').replace(/^v/, '') || JSON.parse(fs.readFileSync('upstream-versions.json', 'utf8')).addonVersion` (supports `workflow_dispatch` and local runs when `EXPECTED_VERSION` is unset).
    - Enforce `foldPosixKey` + exported `hasPathOverlap` matching `@yumeshelf/addons` (`items-manifest-parser.ts:131-150`):
      ```js
      const foldPosixKey = (p) =>
        p.replace(/\\/g, '/').split('/').filter((s) => s && s !== '.').join('/').normalize('NFC').toLowerCase();
      export const hasPathOverlap = (a, b) => {
        const ka = foldPosixKey(a);
        const kb = foldPosixKey(b);
        if (ka.length === 0 || kb.length === 0) return false;
        return ka === kb || ka.startsWith(kb + '/') || kb.startsWith(ka + '/');
      };
      ```
    - Validate inside `verifyManifest(m, expectedVersion)`:
      - First guard `if (!m || typeof m !== 'object' || Array.isArray(m)) throw new Error('Invalid manifest object');`.
      1. `m.id === 'xunity-autotranslator'`, `m.strategy === undefined`, `m.minAppVersion === '3.2.0'`, `m.cleanOnExitDefault === false`, `m.version === expectedVersion`.
      2. `Array.isArray(m.itemsSchema) && m.itemsSchema.length === 3`.
      3. `deployed-shims` entry has `id: 'deployed-shims'`, `kind: 'deployed-shims'`, `root: 'gameDir'`, and `patterns === undefined && paths === undefined && descriptorFile === undefined && selectableAs === undefined`.
      4. `translations` has `kind: 'path'`, `root: 'gameDir'`, and exact `paths: ['BepInEx/Translation']`; `logs-and-cache` has `kind: 'path'`, `root: 'gameDir'`, and exact `paths: ['BepInEx/LogOutput.log', 'BepInEx/cache']`.
      5. Zero NFC/case-folded segment overlap (`hasPathOverlap`) between any `kind: 'path'` entry and any variant's `shimFiles`, `shimTemplates[].target`, or their `${p}.yumeshelf-bak` backup paths (throwing an error containing `overlap`).
      6. `Array.isArray(m.variants) && m.variants.length === 4`, every `variant.downloadUrl` strictly equals `https://github.com/yumeshelf/addon-xunity-autotranslator/releases/download/v${m.version}/addon-xunity-autotranslator-win32-v${m.version}.zip`, and every `variant.sha256` matches `/^[a-f0-9]{64}$/`.
    - In CLI mode (support `--require-dist` flag):
      - When `--require-dist` is passed (mandatory in CI), fail closed if `dist/xunity-autotranslator.json` or `dist/SHA256SUMS.txt` is missing.
      - Whenever `--require-dist` is passed or `dist/xunity-autotranslator.json` exists, assert `fs.readFileSync('manifest.json').equals(fs.readFileSync('dist/xunity-autotranslator.json'))` (throwing an error mentioning `mismatch` or `equal` on difference).
      - When `--require-dist` is passed, parse `dist/SHA256SUMS.txt` (split on `/\r?\n/`, ignore trailing empty lines, require single line matching `/^([a-fA-F0-9]{64})\s{2}(.+)$/` with filename `addon-xunity-autotranslator-win32-v${m.version}.zip`) and assert every `variant.sha256 === match[1].toLowerCase()` (throwing an error mentioning `sha256` or `mismatch`).
  - In `release.yml` (step `Verify archive and manifest`, lines 33–46): pass `EXPECTED_VERSION: ${{ startsWith(github.ref, 'refs/tags/v') && github.ref_name || '' }}` via `env:` and replace the inline `node -e` assertion (after `cd ..` from repo root) with `node scripts/verify-manifest.mjs --require-dist`.
  - In `sync-upstream.yml`:
    - Validate `xunityLatest`, `latestMono`, and `latestIl2cpp` against `/^v[0-9]+\.[0-9]+\.[0-9]+(?:\.[0-9]+)?(?:-[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)?$/` (accepts 4-segment `v5.4.23.6`, `v6.0.0-pre.2`, and `v5.6.4`; rejects `..` and leading/trailing `.` or `-`) before writing `upstream-versions.json`.
    - Guard `current.addonVersion` against `/^[0-9]+\.[0-9]+\.[0-9]+$/` before `split('.').map(Number)` (`lines 50-51`) so malformed versions fail fast instead of producing `NaN`.
    - Run `node scripts/verify-manifest.mjs --require-dist` (after `cd ..` from repo root) inside `Build and verify bundle` (lines 63–70) **before** `git push origin main --tags`, `gh release create`, and `gh pr create`.
    - Pass `VERSION: ${{ steps.check.outputs.version }}` (and `EXPECTED_VERSION: ${{ steps.check.outputs.version }}` in `Build and verify bundle`) via `env:` instead of inline `${{ steps.check.outputs.version }}` shell interpolation across all three shell steps (using `unzip -t "addon-xunity-autotranslator-win32-v${VERSION}.zip" > /dev/null` at line 69 and `${VERSION}` at lines 77 and 102).

- [x] 3. **Document Persistent Deployment & Items Tab in README**:
  - **Files:** **[MODIFY]** [README.md](file:///D:/Projects/YumeShelf-Org/addon-xunity-autotranslator/README.md)
  - Document that BepInEx/XUnity stays deployed across game sessions by default (`cleanOnExitDefault: false`), requires YumeShelf `>= 3.2.0`, and exposes `Cached Translations` (`BepInEx/Translation`), `Logs & Cache` (`BepInEx/LogOutput.log`, `BepInEx/cache`), and `Deployed BepInEx Files` in YumeShelf's **Items** tab for inspection and independent deletion.

## Acceptance Criteria
- [x] `upstream-versions.json` sets `addonVersion: "2.0.0"` with unchanged upstream BepInEx/XUnity tags, and `scripts/build-bundle.mjs` validates `addonVersion` and all 3 upstream tags before constructing download URLs or archive paths (failing fast offline on malformed `--version` with `Invalid addonVersion`).
- [x] Generated `manifest.json` omits `strategy`, sets `minAppVersion: "3.2.0"` and `cleanOnExitDefault: false`, declares the 3 `itemsSchema` categories (`translations`, `logs-and-cache`, `deployed-shims`), and preserves all 4 variants (`mono-x64`, `mono-x86`, `il2cpp-x64`, `il2cpp-x86`), `shimFiles`, `shimTemplates`, and `configSchema`.
- [x] `scripts/verify-manifest.mjs` exports `verifyManifest` and `hasPathOverlap` (with empty-string/root-dot guard matching `items-manifest-parser.ts:146-148`), guards its CLI entrypoint, passes `EXPECTED_VERSION=2.0.0 node scripts/verify-manifest.mjs --require-dist` on valid output, and rejects: (a) non-object input or wrong `version`, (b) legacy `strategy: 'shim'`, (c) wrong `minAppVersion`, (d) `cleanOnExitDefault: true`, (e) missing `deployed-shims` or forbidden properties (`paths`, `patterns`, `descriptorFile`, `selectableAs`) on `deployed-shims`, (f) mutated `kind: 'path'` allowlist entries (`translations` and `logs-and-cache`), (g) `hasPathOverlap` normalization & empty-string boundaries (case, backslash, dot segment, non-ASCII NFC/NFD `'BepInEx/caf\u00e9.dll'` vs `'BepInEx/cafe\u0301.dll'`, `''`, `'./'`) and colliding `shimFiles` / `shimTemplates[].target` entries in `verifyManifest` (throwing `/overlap/i`), (h) non-exact/spoofed/wrong-version `downloadUrl`, (i) invalid or uppercase `variant.sha256`, and (j) `--require-dist` CLI failure modes with matching `stderr` messages (missing `dist/xunity-autotranslator.json`, missing `dist/SHA256SUMS.txt`, byte mismatch, or `SHA256SUMS.txt` digest mismatch).
- [x] `.github/workflows/release.yml` and `.github/workflows/sync-upstream.yml` (verified directly from disk via indentation-tracking YAML line scanning) both invoke `node scripts/verify-manifest.mjs --require-dist` after `cd ..`, `release.yml` binds `EXPECTED_VERSION` via `env:` and removes `m.strategy !== 'shim'`, `sync-upstream.yml` runs `verify-manifest.mjs --require-dist` before `git push`/`gh release create`/`gh pr create`, guards `current.addonVersion`, passes `VERSION` via `env:` with zero `${{ steps.check.outputs.version }}` inside any single-line or multi-line `run:` block, and uses the tightened 4-segment `TAG_RE` (accepting `v5.4.23.6`, `v6.0.0-pre.2`, `v5.6.4`; rejecting `v5.4.23.6;id`, `../v1.0.0`, `v5.4.23.6-foo..bar`, `v5.4.23.6-.`, `v5.4.23.6-`, `v5.4.23.6-.foo`).
- [x] `manifest.json` passes `@yumeshelf/addons` `parseAddonManifest` with both `{ source: 'local' }` and `{ source: 'registry' }` with zero validation errors.
- [x] Execute automated verification command below.

## Verification Command
```bash
# In D:\Projects\YumeShelf-Org\addon-xunity-autotranslator
node scripts/build-bundle.mjs
EXPECTED_VERSION=2.0.0 node scripts/verify-manifest.mjs --require-dist
pnpm --dir ../YumeShelf --filter @yumeshelf/addons... build
node --input-type=module -e "import fs from 'node:fs'; import { parseAddonManifest } from '../YumeShelf/packages/yume-addons/dist/index.js'; const raw = JSON.parse(fs.readFileSync('manifest.json','utf8')); parseAddonManifest(raw, { source: 'local' }); parseAddonManifest(raw, { source: 'registry' }); console.log('Validated manifest.json', raw.id, raw.version);"
node --input-type=module << 'EOF'
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { verifyManifest, hasPathOverlap } from './scripts/verify-manifest.mjs';

const raw = JSON.parse(fs.readFileSync('manifest.json', 'utf8'));
verifyManifest(raw, '2.0.0');

// Core capability fields & non-object guard
assert.throws(() => verifyManifest(null, '2.0.0'), /Invalid manifest object/i);
assert.throws(() => verifyManifest({ ...raw, version: '9.9.9' }, '2.0.0'));
assert.throws(() => verifyManifest({ ...raw, strategy: 'shim' }, '2.0.0'));
assert.throws(() => verifyManifest({ ...raw, minAppVersion: '3.1.9' }, '2.0.0'));
assert.throws(() => verifyManifest({ ...raw, cleanOnExitDefault: true }, '2.0.0'));

// itemsSchema structure & forbidden properties on deployed-shims
assert.throws(() => verifyManifest({ ...raw, itemsSchema: raw.itemsSchema.filter((c) => c.kind !== 'deployed-shims') }, '2.0.0'));
for (const key of ['paths', 'patterns', 'descriptorFile', 'selectableAs']) {
  assert.throws(() => verifyManifest({ ...raw, itemsSchema: raw.itemsSchema.map((c) => c.kind === 'deployed-shims' ? { ...c, [key]: key === 'paths' || key === 'patterns' ? ['x'] : 'x' } : c) }, '2.0.0'), 'should reject deployed-shims.' + key);
}

// Exact path allowlist rejection (Rule 4 — translations and logs-and-cache)
assert.throws(() => verifyManifest({ ...raw, itemsSchema: raw.itemsSchema.map((c) => c.id === 'translations' ? { ...c, paths: ['SaveData'] } : c) }, '2.0.0'));
assert.throws(() => verifyManifest({ ...raw, itemsSchema: raw.itemsSchema.map((c) => c.id === 'logs-and-cache' ? { ...c, paths: ['BepInEx/LogOutput.log'] } : c) }, '2.0.0'));

// Normalization & empty-string overlap boundaries (case, backslash, dot segment, non-ASCII NFC/NFD, empty)
assert.equal(hasPathOverlap('BepInEx/core/a.dll', 'BepInEx/core'), true);
assert.equal(hasPathOverlap('BepInEx/core/a.dll', 'bepinex/CORE'), true);
assert.equal(hasPathOverlap('BepInEx/core/a.dll', 'BepInEx\\core'), true);
assert.equal(hasPathOverlap('BepInEx/core/a.dll', 'BepInEx/./core'), true);
assert.equal(hasPathOverlap('BepInEx/caf\u00e9.dll', 'BepInEx/cafe\u0301.dll'), true);
assert.equal(hasPathOverlap('BepInEx/Translation', 'BepInEx/Translations'), false);
assert.equal(hasPathOverlap('', ''), false);
assert.equal(hasPathOverlap('./', ''), false);
assert.equal(hasPathOverlap('./', 'BepInEx/core'), false);

// Rule 5 overlap rejection inside verifyManifest (itemsSchema stays valid so Rule 4 passes)
for (const collidingShim of ['BepInEx/Translation/foo.txt', 'bepinex/TRANSLATION/foo.txt', 'BepInEx\\Translation\\foo.txt', 'BepInEx/./Translation/foo.txt']) {
  assert.throws(
    () => verifyManifest({ ...raw, variants: raw.variants.map((v, i) => i === 0 ? { ...v, shimFiles: [...v.shimFiles, collidingShim] } : v) }, '2.0.0'),
    /overlap/i,
    'Rule 5 must reject colliding shim ' + collidingShim
  );
}
assert.throws(
  () => verifyManifest({ ...raw, variants: raw.variants.map((v, i) => i === 0 ? { ...v, shimTemplates: [...v.shimTemplates, { source: 'templates/a', target: 'BepInEx/cache/a.ini' }] } : v) }, '2.0.0'),
  /overlap/i,
  'Rule 5 must reject colliding shimTemplates[].target'
);

// Exact downloadUrl origin/repo/version & lowercase 64-hex sha256 format
assert.throws(() => verifyManifest({ ...raw, variants: raw.variants.map((v) => ({ ...v, downloadUrl: 'https://attacker.example/addon-xunity-autotranslator-win32-v' + raw.version + '.zip' })) }, '2.0.0'));
assert.throws(() => verifyManifest({ ...raw, variants: raw.variants.map((v) => ({ ...v, downloadUrl: 'https://github.com/attacker/addon-xunity-autotranslator/releases/download/v' + raw.version + '/addon-xunity-autotranslator-win32-v' + raw.version + '.zip' })) }, '2.0.0'));
assert.throws(() => verifyManifest({ ...raw, variants: raw.variants.map((v) => ({ ...v, downloadUrl: 'https://github.com/yumeshelf/addon-xunity-autotranslator/releases/download/v1.0.2/addon-xunity-autotranslator-win32-v1.0.2.zip' })) }, '2.0.0'));
assert.throws(() => verifyManifest({ ...raw, variants: raw.variants.map((v, i) => i === 0 ? { ...v, sha256: 'not-a-valid-sha256' } : v) }, '2.0.0'));
assert.throws(() => verifyManifest({ ...raw, variants: raw.variants.map((v, i) => i === 0 ? { ...v, sha256: 'A'.repeat(64) } : v) }, '2.0.0'));

// CLI --require-dist negative tests in temp directory (assert non-zero exit + stderr)
const scriptAbs = path.resolve('scripts/verify-manifest.mjs');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-manifest-test-'));
try {
  const runCli = () => spawnSync(process.execPath, [scriptAbs, '--require-dist'], { cwd: tmpDir, env: { ...process.env, EXPECTED_VERSION: '2.0.0' }, encoding: 'utf8' });
  fs.copyFileSync('manifest.json', path.join(tmpDir, 'manifest.json'));
  fs.copyFileSync('upstream-versions.json', path.join(tmpDir, 'upstream-versions.json'));

  const missingDist = runCli();
  assert.notEqual(missingDist.status, 0, 'must fail when dist/ is missing');
  assert.match(missingDist.stderr, /xunity-autotranslator\.json/i);

  fs.mkdirSync(path.join(tmpDir, 'dist'));
  fs.copyFileSync('dist/xunity-autotranslator.json', path.join(tmpDir, 'dist/xunity-autotranslator.json'));
  const missingSums = runCli();
  assert.notEqual(missingSums.status, 0, 'must fail when dist/SHA256SUMS.txt is missing');
  assert.match(missingSums.stderr, /SHA256SUMS\.txt/i);

  fs.writeFileSync(path.join(tmpDir, 'dist/SHA256SUMS.txt'), '0'.repeat(64) + '  addon-xunity-autotranslator-win32-v2.0.0.zip\n');
  const badDigest = runCli();
  assert.notEqual(badDigest.status, 0, 'must fail when SHA256SUMS.txt digest mismatches manifest');
  assert.match(badDigest.stderr, /sha256|digest|mismatch/i);

  fs.copyFileSync('dist/SHA256SUMS.txt', path.join(tmpDir, 'dist/SHA256SUMS.txt'));
  fs.writeFileSync(path.join(tmpDir, 'dist/xunity-autotranslator.json'), fs.readFileSync('manifest.json', 'utf8') + ' ');
  const badBytes = runCli();
  assert.notEqual(badBytes.status, 0, 'must fail when dist/xunity-autotranslator.json differs from manifest.json');
  assert.match(badBytes.stderr, /differ|mismatch|equal|identical/i);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// Offline build-bundle.mjs --version boundary rejection (fails before network fetch)
for (const badVer of ['../bad', '2.0.0-foo..bar']) {
  const res = spawnSync(process.execPath, ['scripts/build-bundle.mjs', '--version', badVer], { encoding: 'utf8' });
  assert.notEqual(res.status, 0, 'build-bundle.mjs must reject ' + badVer);
  assert.match(res.stderr, /Invalid addonVersion/);
}

// Direct workflow YAML verification (no regex duplication; indentation-tracking run: scan)
const releaseYml = fs.readFileSync('.github/workflows/release.yml', 'utf8');
const syncYml = fs.readFileSync('.github/workflows/sync-upstream.yml', 'utf8');
assert.match(releaseYml, /node scripts\/verify-manifest\.mjs --require-dist/);
assert.match(releaseYml, /EXPECTED_VERSION:\s*\$\{\{\s*startsWith\(github\.ref,\s*'refs\/tags\/v'\)\s*&&\s*github\.ref_name\s*\|\|\s*''\s*\}\}/);
assert.doesNotMatch(releaseYml, /m\.strategy\s*!==\s*'shim'/);
assert.match(syncYml, /node scripts\/verify-manifest\.mjs --require-dist/);
assert.ok(syncYml.indexOf('node scripts/verify-manifest.mjs --require-dist') < syncYml.indexOf('git push origin main --tags'));
assert.ok(syncYml.indexOf('node scripts/verify-manifest.mjs --require-dist') < syncYml.indexOf('gh release create'));
assert.ok(syncYml.indexOf('node scripts/verify-manifest.mjs --require-dist') < syncYml.indexOf('gh pr create'));
assert.match(syncYml, /\^\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+\$/);

const syncLines = syncYml.split(/\r?\n/);
let inRunBlock = false;
let runIndent = 0;
for (let i = 0; i < syncLines.length; i += 1) {
  const line = syncLines[i];
  const runMatch = line.match(/^(\s*)run:\s*(.*)$/);
  if (runMatch) {
    const inlineCmd = runMatch[2].trim();
    if (inlineCmd && !inlineCmd.startsWith('|') && !inlineCmd.startsWith('>')) {
      assert.doesNotMatch(inlineCmd, /\$\{\{\s*steps\.check\.outputs\.version\s*\}\}/, `Direct version interpolation in single-line run: at line ${i + 1}`);
      inRunBlock = false;
    } else {
      inRunBlock = true;
      runIndent = runMatch[1].length;
    }
    continue;
  }
  if (inRunBlock && line.trim() !== '') {
    const indent = line.match(/^(\s*)/)[1].length;
    if (indent <= runIndent) {
      inRunBlock = false;
      continue;
    }
    assert.doesNotMatch(line, /\$\{\{\s*steps\.check\.outputs\.version\s*\}\}/, `sync-upstream.yml run block at line ${i + 1} must use env: VERSION`);
  }
}

const tagReMatch = syncYml.match(/const TAG_RE = \/(.+?)\/;/);
assert.ok(tagReMatch, 'TAG_RE must be declared in sync-upstream.yml');
const syncTagRe = new RegExp(tagReMatch[1]);
for (const okTag of ['v5.4.23.6', 'v6.0.0-pre.2', 'v5.6.4']) assert.equal(syncTagRe.test(okTag), true, okTag);
for (const badTag of ['v5.4.23.6;id', '../v1.0.0', 'v5.4.23.6-foo..bar', 'v5.4.23.6-.', 'v5.4.23.6-', 'v5.4.23.6-.foo']) assert.equal(syncTagRe.test(badTag), false, badTag);

console.log('Verified manifest validator, CLI --require-dist, build-bundle.mjs guards, and workflow YAML contracts');
EOF
```
