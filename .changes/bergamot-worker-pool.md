---
bump: minor
---
- [translator] Added bounded multi-worker concurrency (`1`–`4`, default `1`) for offline Bergamot translation with per-slot idle timers, crash isolation, and FIFO queueing, plus opt-in ascending UTF-16 length sorting within each `ScriptBucket` for Bergamot.
- [settings] Added a Worker Concurrency selector (`1`–`4`) and RAM/CPU guidance shown only when Bergamot is selected in Save Editor settings.
