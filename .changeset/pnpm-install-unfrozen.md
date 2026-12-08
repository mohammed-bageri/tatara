---
"@tatara/cli": patch
---

`tatara add`, `remove` and `upgrade` install with `--no-frozen-lockfile` on pnpm, so they work in CI where pnpm freezes the lockfile by default.
