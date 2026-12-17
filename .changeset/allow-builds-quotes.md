---
"@tatara/cli": patch
---

`tatara add` / `tatara upgrade` match single-quoted `allowBuilds` entries and leave a pnpm-workspace.yaml `allowBuilds` they cannot rewrite safely unchanged, instead of writing a duplicate key.
