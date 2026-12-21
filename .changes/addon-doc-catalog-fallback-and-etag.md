---
bump: patch
---
- [addons] Added catalog fallback for missing remote doc URLs (`readmeUrl`, `changelogUrl`, `licenseUrl`) on installed add-ons without mutating executable manifest snapshots, and added `ETag` / `If-None-Match` conditional fetching plus `contentSha256` skip-write caching in `AddonRegistryClient`.
