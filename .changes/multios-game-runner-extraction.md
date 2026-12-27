---
bump: minor
---
- [library] Extracted MultiOS `GameRunnerService`, runner detection, and launch resolution into `@yumeshelf/library` with persisted `LibraryConfig.runnerSettings`, async `ILibraryFileSystem`/`IEnvironmentPaths` seams, macOS `.app` and Mach-O support, Linux XDG compliance, and ingress sanitization.
- [playtime] Widened `targetPlatform` to `'windows' | 'linux' | 'macos'`, added optional `PlaytimeLogger.warn`, forwarded native `runner_args` and `target_platform` in the Rust helper, and added symmetric env/arg ingress guards across TypeScript and Rust.
- [host] Cut over `LibraryIpcController`, `playtime-session-manager`, and `src/shared/types/game.ts` to `@yumeshelf/library`, removed legacy `src/main/game-runner/` and dead unexposed runner IPC handlers, and hardened `launch-yume` ingress validation and sanitized logging.
