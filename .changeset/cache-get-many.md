---
"@tatara/cache": patch
"@tatara/authz": patch
---

`cache.getMany(keys)` reads many keys in one round trip (Redis `MGET`, one Postgres query); a `CacheStore` without the new optional `getMany` falls back to one `get` per key. With a shared cache, an authz check now reads its four version counters and the cached permission set in one `getMany` instead of 4–5 commands over two round trips (`pnpm bench:authz`: about 200–330 → 80–90 µs per check on a local Redis). Cached sets move to `authz:p2:` keys; old entries expire on their own.
