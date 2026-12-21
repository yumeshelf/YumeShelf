---
name: release-addon
description: Use when releasing a new YumeShelf add-on or publishing an add-on update.
local: true
---

# Release Add-on

Publish a YumeShelf add-on (first release or version update) from `<addon-repo>` through GitHub Release to `yumeshelf/addon-registry`.

## Invariants

- **Strict Release Order:** Never push or open the `yumeshelf/addon-registry` PR before the GitHub Release asset for `v<version>` is published. `scripts/verify-hashes.mjs` has no local mode and fails if the HTTPS `downloadUrl` is not live.
- **Pre-Tag Manifest Parity:** Finalize `author` (confirm repo owner, e.g. `loerei`), `version`, `minAppVersion`, `description`, `actions[].description`, and `README.md` before tagging. Editing `manifest.json` after tagging creates drift against the published ZIP.
- **Clean Commits Only:** Never stage untracked `.agents/`, `AGENTS.md`, or `skills-lock.json` files in add-on repos or `addon-registry`.
- **Copy Check:** Check user-facing `description`, `actions[].description`, and `README.md` with `deslop` and `write-like-loerei` before tagging.

## Workflow

1. **Pre-Flight Check:**
   - Verify `<addon-repo>` is on a clean tracked tree with `git fetch origin`.
   - Confirm parity across `<addon-repo>/manifest.json`, `<addon-repo>/registry/<addon-id>.json`, and `addon-registry/addons/<addon-id>.json` (`author`, `version`, `minAppVersion`, `description`, schema fields).
   - For **first release**: confirm `addon-registry/addons/<addon-id>.json` is created, and `readmeUrl` / `licenseUrl` resolve on `main` (if used).
   - For **update**: confirm `version` is bumped in `<addon-repo>/package.json` (if present), `manifest.json`, and both registry JSON files, and `downloadUrl` targets `v<version>`.
   - Run the add-on's build, test, and typecheck commands to produce the release artifact (`dist/<artifact>.zip`) and record its SHA-256.
2. **Pin Hash & Merge Add-on PR:**
   - Write the final `downloadUrl` and deterministic ZIP SHA-256 into `<addon-repo>/registry/<addon-id>.json` and `addon-registry/addons/<addon-id>.json` (on a feature branch in `addon-registry`, do not push yet).
   - Run release-ZIP parity tests if present (e.g. `VERIFY_RELEASE_ZIP=1 pnpm test`) and `node scripts/build-registry.mjs --check` in `addon-registry`.
   - Merge the `<addon-repo>` PR to `main` and fast-forward local `main`.
3. **Tag & Watch GitHub Release:**
   - Create and push annotated tag: `git tag -a v<version> -m "release: v<version>"` and `git push origin v<version>`.
   - Wait for the `Release` workflow to finish with `gh run watch <run-id> --exit-status`. Confirm the release is published (not draft) and the ZIP asset is attached.
4. **Verify Registry & Open PR:**
   - In `addon-registry`, run:
     - `node scripts/build-registry.mjs --check`
     - `node scripts/verify-hashes.mjs --files addons/<addon-id>.json`
   - Push the `addon-registry` feature branch and open the PR against `main`.
5. **Report:** Output the release URL, `Release` run ID, artifact SHA-256, `addon-registry` PR URL, and verification stdout.

## Failure Modes & Recovery

| Condition | Action |
| :--- | :--- |
| `verify-hashes.mjs` fails to download or returns 404 | Stop. Confirm `v<version>` release is published (not draft) and asset filename matches `downloadUrl`, then re-run. |
| `release.yml` fails SHA-256 parity check | Compare built artifact SHA-256 against `<addon-repo>/registry/<addon-id>.json`; fix hash on `main`, move/bump tag, and re-run. |
| `addon-registry` PR is already merged when patching a field | Do not push to `main` or assume the old branch is open. Check `gh pr view <id> --json state`; open a new follow-up PR from a branch off `origin/main`. |
| `manifest.json` changed after `v<version>` tag is live | Ask whether to patch `addon-registry` only or cut `v<next-patch>` so the published ZIP matches. |
| Unrelated dirty or untracked files exist | Leave them unstaged; commit only explicit target paths. |
