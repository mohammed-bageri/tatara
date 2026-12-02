---
"@tatara/cli": patch
---

`tatara upgrade` fixes from real apps: codemods see files earlier codemods moved (`--dry-run` no longer fails with ENOENT), email-delivery doesn't ask apps with jobs to run the queue in the api server, roles granting `member:update` also get `member:assign-roles` and `member:grant`, moved files are reported as moved, an unchanged notifier is regenerated without preferences when the app has no preferences service, and a tatara.json no release can generate (better-auth with only `orgs`) is compared against the nearest valid options, listing the files it could not compare.
