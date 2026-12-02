---
"@tatara/cache": patch
---

Concurrent `wrap` calls for a key in one process share one lookup and one computation. `lock` hands `fn` an `AbortSignal` that aborts when a renewal finds the lock lost (expired and taken by another holder).
