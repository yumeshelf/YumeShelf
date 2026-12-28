---
bump: patch
---

- **macOS (`darwin`)**: Add an `activate` handler so clicking the dock icon restores a hidden-to-tray window or recreates a closed window without launching minimized.
- **Main Process**: Decompose save-editor IPC into CRUD, translation, and window-manager modules, enforce canonical wire shapes and `before-quit` unsubscribe in add-on IPC, remove the unused ring-buffer utility, encapsulate window/tray lifecycle in `createMainWindowController`, switch startup config reads and writability probes to async non-blocking I/O, and route `get-icon` and `set-minimize-to-tray` through `IpcRegistrar`.
