---
bump: minor
---
- [app-updates] Post-update relaunches (`--updated`) now start minimized on the taskbar without stealing focus or hiding into the system tray (even when `minimizeToTray` or `--minimized` is enabled), and emit a localized native OS notification (with Windows Action Center click support via `Notification.handleActivation` and `AppUserModelId`) to restore and focus the main window.
