---
"@tatara/cli": minor
---

`tatara upgrade` moves old apps reliably: every generated file is tracked (env templates, modules, Prisma models), baselines render lazily and survive being offline, CRLF checkouts and prereleases are handled, packages are never raised past the migrated code, `--dry-run` reports what a real run would do, kept files are listed (`--diff` prints them). New `tatara status` lists generated files the app changed. The tatara.json schema ships with the package and `$schema` points at it.
