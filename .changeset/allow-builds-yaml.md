---
"@tatara/cli": patch
---

`tatara add` / `tatara upgrade` edit pnpm-workspace.yaml's `allowBuilds` with a YAML parser: comments, values and entries the app set to false are kept in every form of the map.
