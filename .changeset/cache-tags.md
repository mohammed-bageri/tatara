---
"@tatara/cache": minor
---

Tag-based invalidation: `set(key, value, { tags })`, `wrap(key, ttl, fn, { tags })` and `invalidateTags(tags)` on every store. A tag invalidated while `wrap` loads (in any process) keeps the result out of the cache.
