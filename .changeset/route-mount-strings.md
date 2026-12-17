---
"@tatara/cli": patch
---

`tatara sync` and `tatara check` no longer read a mount written inside another string of `defineRoutes`, and `tatara add` / `tatara upgrade` keep a single `allowBuilds` key when pnpm-workspace.yaml writes it inline or with a comment.
