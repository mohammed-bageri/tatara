---
"@tatara/cli": patch
---

New apps with the `authz` and `cache` add-ons share the permission cache, so a role taken away stops working in every process within a second instead of 30. In an existing app, add `sharedCache: cache` to `createAuthz`.
