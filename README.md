# tatara

[![npm](https://img.shields.io/npm/v/@tatara/cli)](https://www.npmjs.com/package/@tatara/cli)
[![CI](https://github.com/mohammed-bageri/tatara/actions/workflows/ci.yml/badge.svg)](https://github.com/mohammed-bageri/tatara/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/@tatara/cli)](LICENSE)

Create opinionated [Hono](https://hono.dev) backends, then grow them with generators.

```sh
npm create tatara@latest my-app
cd my-app
pnpm dev
```

`pnpm dev` starts the containers the app needs, migrates, seeds and runs every process with
reload. Then open http://localhost:3000/docs for the API reference.

Requires Node 24 or later, and Docker for local services.

## It is still Hono

A tatara app is a Hono app with a layout. What you know from Hono applies:

- Routes are [`@hono/zod-openapi`](https://github.com/honojs/middleware/tree/main/packages/zod-openapi)
  routes. Each app's `src/apps/<name>/app.ts` default-exports its `OpenAPIHono` instance.
- Routes are mounted with plain `app.route(...)` calls. `tatara sync` writes them to
  `src/generated/routes.ts`, so you can read exactly what is mounted where.
- [Hono CLI](https://github.com/honojs/cli) works with no flags:

  ```sh
  pnpm hono routes src/apps/api/app.ts
  pnpm hono request /health src/apps/api/app.ts
  ```

- `startServer` is Hono's `serve()` plus graceful shutdown.

Around Hono, tatara adds what a growing backend needs: modules that are discovered instead of
registered, generators, database, auth, add-ons, and one `verify` command.

## What you get

- **OpenAPI from the start**: `/openapi.json` and a Scalar reference at `/docs`.
  `tatara contracts` writes the OpenAPI documents and TypeScript types for typed clients.
- **Modules with auto-discovery**: drop a file in `src/modules/<module>/routes/*.routes.ts`
  (or `commands/`, `consumers/`, `schedules/`, `permissions/`, `db/`, …) and it is wired in.
  Nothing central to edit, so generators only ever add files. An app can declare its own kinds
  (see [App-declared registries](#app-declared-registries)).
- **One command for local dev**: `pnpm dev`.
- **`verify` as the definition of done**: lint (Biome), layout rules, typecheck, tests and build.
- **Conventions for people and coding agents**: a generated `AGENTS.md` (and `CLAUDE.md`).
- **Upgrades that keep your code**: `tatara upgrade` runs the new CLI version's codemods. It
  rewrites only the generated files you have not changed and lists the rest for you to merge.

Framework code lives in `@tatara/*` packages ([list](docs/packages.md)), installed only for the
features you pick. To own one outright, `tatara eject <package>` copies its source into the app.

## Options

| | |
|---|---|
| ORM | Drizzle, Prisma, or none |
| Database | PostgreSQL, MySQL, or none |
| Auth | [better-auth](https://www.better-auth.com) with any of: email OTP, phone OTP, email + password, organizations + roles, Keycloak access tokens; or none. `--auth keycloak` is shorthand for `--auth better-auth --auth-methods keycloak` |
| Package manager | pnpm, npm or bun (the runtime is Node) |

Add-ons, chosen when you create the app or later with `tatara add <add-on>`:

| Add-on | |
|---|---|
| `authz` | Permission system: roles, scopes, overlays |
| `api-keys` | Scoped, org-bound API keys (needs `authz`) |
| `entitlements` | Plans, features and limits per organization |
| `audit` | Audit log written in the caller's transaction |
| `delete-guards` | Modules veto deleting another module's records |
| `jobs` | Consumers and cron schedules over BullMQ, Postgres or Kafka |
| `temporal` | Durable workflows with Temporal |
| `events` | Domain events through a transactional outbox |
| `cache` | Redis, Postgres or in-memory cache with locks |
| `notifications` | In-app, email, SMS and push, with preferences and digests |
| `realtime` | WebSockets (socket.io) with user and org rooms |
| `observability` | OpenTelemetry traces and metrics |
| `admin` | A second HTTP app for admin APIs |
| `storage` | File storage on local disk, S3 or Google Cloud Storage |
| `email` | SMTP, with Mailpit locally |
| `i18n` | Dictionaries, plurals and localized validation messages |
| `ai` | Gemini, OpenAI and Claude behind one client, with fallback |
| `mcp` | People use the app from Claude, ChatGPT and other AI products, with their own permissions |

Non-interactive:

```sh
npm create tatara@latest my-app -- --orm drizzle --db postgres --auth better-auth \
  --auth-methods email-otp,password,orgs --addons authz,jobs,admin,storage,email,i18n --pm pnpm --yes
```

## Inside an app

```sh
pnpm tatara make module billing
pnpm tatara make resource invoice --module billing   # schema, validators, service, CRUD routes, tests
pnpm tatara make route|service|schema|command|consumer|schedule|permission <name> --module billing
pnpm tatara db generate --name add-invoices          # migration from schema changes
pnpm tatara add jobs                                 # add an add-on later; tatara remove takes it out
pnpm tatara run --list                               # app commands; tatara run <command> --flag value
pnpm tatara routes                                   # every route and what protects it
pnpm tatara contracts                                # OpenAPI documents and TypeScript types
pnpm tatara doctor                                   # toolchain, services, env, layout
pnpm tatara upgrade                                  # after bumping @tatara/cli: codemods, sync, verify
pnpm tatara status                                   # generated files the app changed or deleted
pnpm tatara eject <package> [--with-dependents]      # copy a @tatara/* package into src/ejected
pnpm tatara tinker                                   # REPL with db and services loaded
```

The CLI stays in the app as a devDependency, pinned per project.

### App-declared registries

`tatara sync` also lists the app's own discovery kinds. Each `registries` entry in `tatara.json`
becomes `src/generated/<name>.ts`, imported as `#generated/<name>`:

```jsonc
"registries": [
	{
		"name": "approvalSubjects",                          // export const approvalSubjects
		"glob": "src/modules/*/approval-subjects/*.ts",      // string or array; tests and .d.ts skipped
		"export": "subject",                                 // "default" (default), "*" (namespace) or a named export
		"type": { "import": "#modules/approvals/subjects", "name": "ApprovalSubject" },
		"unique": "subjectType"                              // throws on load when two items share it
	},
	// each: "array" spreads every file's T[] into one list; "record" lists Record<string, T> maps
	{ "name": "automationNodes", "glob": "src/modules/*/automation-nodes/*.ts", "export": "nodes", "each": "array" },
	// shape: "entries" lists { owner: "module:<name>" | "core:<name>", file, value }
	{ "name": "workItemSources", "glob": "src/modules/*/work-item-sources/index.ts", "export": "workItemSources", "each": "array", "shape": "entries" }
]
```

Files are ordered core before modules, then by path. Without `type`, the list keeps the exports'
inferred types.

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Report security
issues privately, as [SECURITY.md](SECURITY.md) describes.

## License

[MIT](LICENSE)
