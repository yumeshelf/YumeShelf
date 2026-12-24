---
bump: patch
---
- [updates] Hardened app updater across Windows, macOS, and Linux: decoupled pure INI contracts, unified prerelease-safe semver comparison, added HTTPS/credential/checksum-enforcing `VerifiedArtifactDownloader`, migrated state files and post-update markers to atomic `schemaVersion: 1` writes, removed `any` across updater modules, deduplicated `update-available` broadcasts, sanitized URLs and user paths in logs/errors, fixed Linux manual strategy and case-sensitive handoff paths, and aligned macOS updater capabilities to honest manual install handoff.
