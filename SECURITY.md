# Security

## Reporting a vulnerability

Please do not open a public issue for a security problem. Report it privately through
[GitHub's vulnerability reporting](https://github.com/mohammed-bageri/tatara/security/advisories/new)
instead, with the affected package and version and the steps to reproduce.

You will get a reply within a few days. Once a fix is released, the advisory is published with
credit to you, unless you would rather stay anonymous.

## Supported versions

Fixes go into the latest release of `@tatara/cli`, `create-tatara` and each `@tatara/*` package.
Run `tatara upgrade` after bumping `@tatara/cli` to bring an app up to date.

Code that `tatara` generated belongs to your app. When a security fix changes a generated file,
the release notes and `tatara upgrade` point it out.
