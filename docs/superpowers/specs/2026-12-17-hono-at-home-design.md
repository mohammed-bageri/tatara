# Hono at home: Hono CLI and Hono-native wiring

## Intent

Anyone who knows Hono should open a tatara app and recognise it: the same file roles, the same
commands, the same docs. Tatara is Hono plus batteries, not a framework on top of it. Where Hono
already ships a tool, tatara uses it and does not build its own.

First piece: make Hono CLI (`@hono/cli` 1.x) work in generated apps exactly as Hono's docs show,
and remove the places a Hono user would stop and wonder.

## Goals

- `npx hono routes|request|batch|snapshot <path> src/apps/<app>/app.ts` works in a generated app
  with no extra flags or env vars, and prints clean JSON on stdout. Same convention as Hono's own
  Node.js starter (app in `src/app.ts`, path passed to every command).
- Route mounting reads as `app.route(...)`.
- `startServer` is understood as Hono's `serve()` plus graceful shutdown.
- `AGENTS.md` says the app is a Hono app and documents Hono CLI.
- Existing apps get all of it through `tatara upgrade`.

## Non-goals

- No `tatara hono` wrapper, and no tatara command that duplicates a Hono CLI command
  (`request`, `batch`, `snapshot`, `diff`, `benchmark`, `browse`).
- `hono diff` support: it checks out the base commit in a worktree where the gitignored
  `src/generated/` is missing. Documented workaround: `hono snapshot` then `hono batch`.
- No change to `success()`/`paginated()` (already used inside `c.json()`), routes-file contents,
  or route discovery.

## Anti-goals

- A tatara-specific way to do something Hono CLI already does.
- Changing production or test runtime behaviour (logging destination/format, env loading).

## Approaches considered

1. Docs only (AGENTS.md block with `node --env-file=.env`, `NODE_ENV=test`): cheap, but every
   user must remember flags, and app logs still pollute the CLI's JSON.
2. **Template wiring (chosen):** make the generated app itself load the way Hono CLI expects.
3. `tatara hono …` wrapper: fixes everything in one place incl. `diff`, but it is a tatara way of
   doing a Hono thing, which is what this work removes.

## Design

### 1. Default export of every HTTP app
`src/apps/api/app.ts` and `src/apps/admin/app.ts` keep `export const app` (imported by
`server.ts`, tests) and add `export default app`.

### 2. `.env` without `--env-file`
The generated `src/core/config/env.ts` (written by `packages/cli/src/engine/generate.ts`) loads
`.env` with `process.loadEnvFile()` when `NODE_ENV` is unset and `.env` exists. Scripts
(`--env-file-if-exists=.env`, which still leaves `NODE_ENV` unset without a `.env`), vitest (`.env.test`, `NODE_ENV=test`) and production (`NODE_ENV=production`)
all set `NODE_ENV` first, so they are unaffected. `env.ts` stays the only file that reads
`process.env`.

### 3. Development logging that survives bundling
Today `loggerOptions()` (`@tatara/core`) uses pino's worker transport for `pino-pretty` in
development; inside Hono CLI's esbuild bundle the transport target cannot be resolved, and pino
writes to stdout, mixing with the CLI's JSON. In development, logs are pretty-printed by an
in-process `pino-pretty` stream writing to **stderr**. `pino-pretty` stays a devDependency and is
loaded only in development (never imported in production builds). Production and test output is
unchanged. Apps that have not upgraded keep working as today (additive API in core).

### 4. Routes mounted as `app.route(...)`
`tatara sync` reads each routes file's literal `app` and `basePath` (already required by
`tatara check`, see `packages/cli/src/commands/route-mounts.ts`) and writes into
`src/generated/routes.ts` a `mountRoutes(app, name, prefix)` function made of plain
`app.route(\`${prefix}/projects\`, projects.router)` lines grouped per app. The existing `routes`
array export stays, so un-upgraded `src/apps/http.ts` keeps working. The template's `http.ts`
calls the generated function instead of `@tatara/http`'s `mountRoutes` (which stays exported).

### 5. `startServer`
Kept under its name and signature. Its doc comment and the template's `server.ts` say it is
`serve()` from `@hono/node-server` plus a listening log, graceful drain on SIGTERM and an
`onServer` hook. (Renaming it `serve` with a different signature from `@hono/node-server`'s would
mislead Hono users; my call.)

### 6. AGENTS.md
Generated `AGENTS.md` gains: "This is a Hono app (`@hono/zod-openapi`); Hono's docs apply", and a
"Hono CLI" section modelled on create-hono's: run `npx hono --help` first; check work with
`hono request` / `hono batch` instead of starting a dev server; pass `src/apps/<app>/app.ts`;
before/after via `hono snapshot` then `hono batch`; `tatara routes` for who can call each route;
`hono routes` for the plain list. `@hono/cli` is a devDependency of generated apps, version in
`versions.json`.

### 7. Upgrade path
Codemods for existing apps (existing pattern in `packages/cli/src/upgrade/codemods/`): add the
default exports, the `@hono/cli` devDependency, the `env.ts` loader, the logger change, switch
`http.ts` to the generated `mountRoutes`, and the AGENTS.md section. Files the user changed are
reported, not overwritten (existing baseline behaviour).

## Verification
- Unit tests for the sync output, env loading condition, core logger options, codemods.
- e2e: new step in scenarios running, with no extra flags or env, `npx hono routes`,
  `npx hono request /health` and a short `npx hono batch` against `src/apps/api/app.ts`
  (and admin where present), asserting stdout parses as JSON and requests pass.
- `pnpm verify` exits 0; `pnpm e2e` on affected scenarios incl. an upgrade scenario.

## Settled after review (my calls)
- "No extra flags" holds for a set-up app: `tatara new` writes `.env`, and `src/generated/` exists
  once `tatara sync` has run (typecheck, test, dev and verify run it). AGENTS.md says to run
  `tatara sync` first if `src/generated/` is missing. Routes that touch the database or Redis need
  the services up (`tatara dev`), like any request; `/health` needs nothing.
- The generated `mountRoutes` takes `OpenAPIHono<AppEnv>`: every HTTP app is built by the shared
  `createHttpApp` with the same `AppEnv`. It groups `app.route` lines per app in `AppName`
  (api, admin when present) and replaces the `mountRoutes` call in `http.ts`, not the
  `tatara:slot routes` slot.
- A customised `http.ts` is reported by the upgrade, not rewritten; the old `routes` array and
  `@tatara/http`'s `mountRoutes` keep it working.

## Left to the builder
Exact core API shape for the logger stream; generated file layout details; codemod split.
