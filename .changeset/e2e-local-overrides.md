---
"@tatara/cli": patch
---

With `TATARA_PACKAGE_SPECS` set (e2e, bench), generated apps also override every `@tatara/*` package to the local builds, so peers resolve to them too.
