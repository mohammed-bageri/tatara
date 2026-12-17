# Contributing to tatara

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Reporting a bug

[Open an issue](https://github.com/mohammed-bageri/tatara/issues/new) with:

- the `tatara new` options you used (or `tatara.json`), and the `@tatara/cli` version
- what you ran, what you expected, and what happened, including the output

A small app that reproduces it is the fastest way to a fix.

## Working on tatara

You need Node 24, pnpm 11 and, for the end-to-end tests, Docker.

```sh
pnpm install
pnpm verify        # lint, typecheck, unit tests, build
pnpm e2e --list    # end-to-end scenarios: each generates an app, verifies it, boots it and smoke-tests it
pnpm e2e --only no-db-minimal
```

```
packages/cli            the `tatara` binary (engine, commands, generators, feature definitions)
packages/cli/templates  template files: features/<id>/files[+<feature>...]/, generators/<kind>/
packages/create-tatara  `npm create tatara`
packages/*              the @tatara/* libraries generated apps use
e2e/                    the end-to-end scenarios
```

Before adding a feature or a generator, read [docs/contributing.md](docs/contributing.md): it
explains how templates, slots and features fit together. [docs/packages.md](docs/packages.md)
covers the `@tatara/*` packages.

## Pull requests

- A change is ready when `pnpm verify` passes. For template changes, also run
  `pnpm e2e --only <affected scenarios>`.
- Never disable or weaken a test, type or lint rule to get there.
- Templates stay valid code: use slots and conditional `files+<feature>` folders, never
  conditionals inside a file.
- Dependency versions live only in `packages/cli/templates/versions.json` (`pnpm versions:update`).
- Add a changeset for any change to a published package: `pnpm changeset`
  ([how releases work](docs/releasing.md)).
- Keep a pull request to one change, and say how you verified it.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
