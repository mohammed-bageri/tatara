# Measuring tatara's cost

tatara should stay a thin layer: routes are plain Hono and nothing is wired at runtime. There
are no performance gates; `pnpm bench` is a tool to look at the numbers when you want to.

It generates an app (`--orm none --db none --auth none`), builds it, and compares it with a
plain Hono app with the same route (`bench/baseline-app`). Each number is the median of 5 runs.

| Key | What |
|---|---|
| `requestOverheadMs` | Extra milliseconds per `GET /health` versus plain Hono (2000 sequential keep-alive requests per run) |
| `coldBootMs` | `node dist/apps/api/server.mjs` until `/health` answers 200 |
| `corePackagesKb` | `dist/` size of `@tatara/core` + `@tatara/http` (n/a until both exist) |
| `sync100Ms` | `tatara sync` on an app with 100 modules |

Run `pnpm bench` (or `pnpm bench --json`).

Numbers on 2026-10-30: request overhead 0.09–0.11 ms on a laptop and 0.13 ms on GitHub's
runners; cold boot about 100 ms; `sync` on 100 modules about 70 ms.

## The authz check path

`pnpm bench:authz` measures a permission check served from the shared cache (the local layer
expired, as on every check after its 1 s) and `addRolesToMembers` for 100 members. Set
`TATARA_BENCH_REDIS_URL` to use a real Redis; without it the shared cache is in memory.

Numbers on 2026-12-02 (laptop under load, local Redis; ranges over 3 runs), before → after
`getMany` and the store's batch methods:

| | Before | After |
|---|---|---|
| Cache commands per check | 4–5 (2 sequential round trips) | 1 |
| Check, shared cache in Redis | 200–330 µs | 78–93 µs |
| `addRolesToMembers`, 100 members: authz store calls | 701 | 4 |
| `addRolesToMembers`, 100 members (memory store, Redis cache) | 18–27 ms | 8.5–10 ms |
