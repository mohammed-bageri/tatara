# @tatara/cli

The `tatara` command: create opinionated [Hono](https://hono.dev) backends, then grow them with
generators.

```sh
npm create tatara@latest my-app
```

Inside an app, where it is a pinned devDependency:

```sh
pnpm tatara make resource invoice --module billing   # schema, validators, service, CRUD routes, tests
pnpm tatara add jobs                                 # add an add-on: its files, packages and env
pnpm tatara sync                                     # regenerate src/generated from discovered files
pnpm tatara verify                                   # lint, layout, typecheck, tests and build
pnpm tatara upgrade                                  # run this version's codemods, then sync and verify
```

`tatara --help` lists every command. Options, add-ons and how it fits with Hono:
[github.com/mohammed-bageri/tatara](https://github.com/mohammed-bageri/tatara#readme).

## License

MIT
