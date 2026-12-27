---
bump: minor
---
- [updates] Persisted App Updates and Language Pack Updates modes in `LibraryConfig`, migrated legacy `localStorage` preferences on first boot, fixed deferred-install startup gating, and triggered background downloads when App Updates is set to `automatic`.
- [ipc] Consolidated main-process IPC behind a typed channel map and centralized `IpcRouter` ingress membrane with fail-closed sender-frame checks, async dual-side symlink-safe path containment, and structured `IpcDomainError` wire propagation across `contextBridge`.
