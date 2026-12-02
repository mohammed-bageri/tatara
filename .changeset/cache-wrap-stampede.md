---
"@tatara/cache": patch
---

Concurrent `wrap` calls for a key in one process share one lookup and one computation; each joined call gets its own copy. A `set`, `take`, `del` or `delPrefix` of the key while the computation runs keeps its result out of the cache, and later calls compute afresh. `lock` hands `fn` an `AbortSignal` that aborts when a renewal finds the lock lost (expired and taken by another holder).
