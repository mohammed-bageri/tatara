# Hono at home Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Generated tatara apps work with Hono CLI exactly as Hono's docs show, mount routes with visible `app.route(...)`, and read as Hono apps.

**Architecture:** Template and generator changes in `packages/cli`, one additive logger API in `@tatara/core`, one codemod for existing apps, one e2e step that runs Hono CLI with no extra flags.

**Tech Stack:** TypeScript, Hono 5, `@hono/cli` 1.x, pino / pino-pretty, vitest, tatara e2e harness (Docker).

**Spec:** `docs/superpowers/specs/2026-12-17-hono-at-home-design.md`

## Global Constraints

- Done = `pnpm verify` exits 0 and `pnpm e2e --only <affected>` passes (Docker). Never weaken a test, type or lint rule.
- Templates stay valid code: slots and `files+<feature>` folders, never conditionals inside a file.
- Dependency versions only in `packages/cli/templates/versions.json` (`@hono/cli` goes there; pick the newest release older than 1 day, as `scripts/update-versions.ts` does).
- `src/core/config/env.ts` stays the only file in an app that reads `process.env`.
- Production and test logging output must not change.
- No `tatara` command that duplicates a Hono CLI command.
- New codemods use `version: "0.26.0"`.

## Review Focus

1. No `.env` and `NODE_ENV` unset → env validation fails as before, no crash from the loader (Task 2 test).
2. `NODE_ENV=test` with a `.env` present → `.env` is not loaded, so tests stay isolated (Task 2 test).
3. A routes file whose `app`/`basePath` is not a literal → still mounted at runtime (Task 3 test).
4. An app with zero routes files → the generated `routes.ts` typechecks (Task 3 test).
5. Production → `pino-pretty` is never imported (Task 1 test).

---

### Task 1: Development logs through an in-process pretty stream on stderr

**Files:**
- Modify: `packages/core/src/logger.ts`, `packages/core/src/index.ts`, `packages/core/package.json` (`pino-pretty` as an optional peer via `peerDependenciesMeta.optional`, and as a devDependency so core's `tsc` and the test resolve it; range from `versions.json`)
- Modify: `packages/cli/templates/features/base/files/src/core/logging/logger.ts`
- Test: `packages/core/src/config.test.ts` (where `loggerOptions` is tested today)
- Create: `.changeset/core-pretty-stream.md` (`@tatara/core`: minor)

**Interfaces:**
- Produces: `LoggerConfig.prettyStream?: boolean` (default `false`): when `true`, `loggerOptions` returns no `transport` in development; otherwise unchanged.
- Produces: `loggerDestination(env: string): Promise<DestinationStream | undefined>`: in `"development"` it dynamically imports `pino-pretty` and returns `pretty({ colorize: true, ignore: "pid,hostname,service", destination: 2 })`; for any other env it returns `undefined` without importing anything.

- [ ] **Step 1: Write failing tests**: `loggerOptions({ env: "development", level: "info", service: "s", prettyStream: true })` has no `transport`; without `prettyStream` it still has the `pino-pretty` transport; `loggerDestination("production")` and `loggerDestination("test")` resolve to `undefined` and `vi.mock("pino-pretty")`'s factory is never called; `loggerDestination("development")` returns the mocked stream, called with `destination: 2`.
- [ ] **Step 2: Run** `pnpm --filter @tatara/core test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement both** in `packages/core/src/logger.ts`, export them from `index.ts`, add the optional peer.
- [ ] **Step 4: Template logger:** import `loggerDestination` too, pass `prettyStream: true` to `loggerOptions`, and pass `await loggerDestination(env.NODE_ENV)` as pino's second argument. Keep the `// tatara:slot imports` and `// tatara:slot logger-options` slots as they are (observability adds `mixin: traceIds` through the latter, `packages/cli/src/features/addons.ts:980-988`).
- [ ] **Step 5: Run** `pnpm --filter @tatara/core test`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(core): pretty development logs on stderr without a worker transport`

### Task 2: `env.ts` loads `.env` when `NODE_ENV` is unset

**Files:**
- Modify: `packages/cli/src/engine/generate.ts` (`envModule`)
- Test: `packages/cli/src/engine/generate.test.ts`

**Interfaces:**
- Produces: the generated `env.ts` starts with `import { existsSync } from "node:fs";` and, before `createLocalDefault(...)`, the line
  `if (!process.env.NODE_ENV && existsSync(".env")) process.loadEnvFile(".env");` with a one-line comment: tools such as `npx hono` start without `--env-file`; scripts, tests and production set `NODE_ENV` first.

- [ ] **Step 1: Write failing tests**: `envModule([...])` output contains the `existsSync` import and the loader line before `createLocalDefault`. A behavioural test takes **only those two lines** from the output (no other imports, so the temp dir needs no node_modules), appends `console.log(JSON.stringify(process.env.X ?? null))`, writes it as `probe.mjs` in a temp dir, and runs it with `node` in that dir. Cases: `.env` holds `X=1` and `NODE_ENV` is unset → prints `"1"`; `NODE_ENV=test` → `null`; no `.env` and `NODE_ENV` unset → `null`, exit 0 (no ENOENT). The full generated env.ts is covered by e2e (Task 6).
- [ ] **Step 2: Run** `pnpm --filter @tatara/cli exec vitest run src/engine/generate.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** in `envModule`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(cli): generated env.ts loads .env when NODE_ENV is unset`

### Task 3: `tatara sync` writes `mountRoutes` as `app.route(...)` lines

**Files:**
- Modify: `packages/cli/src/commands/route-mounts.ts` (export a reader)
- Modify: `packages/cli/src/commands/sync.ts` (routes output)
- Modify: `packages/cli/templates/features/base/files/src/apps/http.ts`
- Test: `packages/cli/src/commands/sync.test.ts`, `packages/cli/src/commands/route-mounts.test.ts`

**Interfaces:**
- Produces: `routeMount(text: string): { app?: string; basePath?: string }` from `route-mounts.ts`, using the existing `defineRoutesCall`/`literal` helpers (missing key = not a literal).
- Produces: `src/generated/routes.ts` keeps `export const routes: RouteDefinition[]` and adds
  `export function mountRoutes(app: OpenAPIHono<AppEnv>, name: AppName, prefix: string): void`, with `OpenAPIHono` imported as a type from `@hono/zod-openapi`, `AppEnv` from `#core/http/context`, and `AppName` from `#core/http/routes`. The body has one `if (name === "<app>") { … }` block per literal app, sorted, each line ``app.route(`${prefix}<basePath>`, <identifier>.router);`` in file order. Each non-literal file gets ``if (<id>.app === name) app.route(`${prefix}${<id>.basePath}`, <id>.router);``. With no routes files, the parameters are prefixed `_`.
- Consumes: none.

- [ ] **Step 1: Write failing tests** in `sync.test.ts`: (a) two api files and one admin file → output contains ``if (name === "admin") {`` and ``app.route(`${prefix}/projects`, routes_modules_projects_project_routes.router);``; (b) a file with `basePath: BASE` → the `.app === name` fallback line; (c) no routes files → `export function mountRoutes(_app` and `export const routes: RouteDefinition[] = [];`. In `route-mounts.test.ts`, `routeMount` returns literals and omits non-literals.
- [ ] **Step 2: Run** `pnpm --filter @tatara/cli exec vitest run src/commands/sync.test.ts src/commands/route-mounts.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the generator; `sync` reads each routes file's text for `routeMount`.
- [ ] **Step 4: Template `http.ts`:** import `{ mountRoutes }` from `#generated/routes`; drop `mountRoutes` from the `@tatara/http` import and the `routes` import; call `mountRoutes(app, name, API_PREFIX);`. Leave `mountRoutes` exported from `@tatara/http`.
- [ ] **Step 5: Run** the tests from Step 2, then `pnpm verify`. Expected: PASS, exit 0.
- [ ] **Step 6: Commit** `feat(cli): generated routes mount with app.route()`

### Task 4: Default exports, `@hono/cli`, `startServer` docs, and AGENTS.md

**Files:**
- Modify: `packages/cli/templates/features/base/files/src/apps/api/app.ts`, `packages/cli/templates/features/admin/files/src/apps/admin/app.ts` (add `export default app;`)
- Modify: `packages/cli/templates/versions.json` (add `@hono/cli`), `packages/cli/src/features/base.ts` (devDependency `@hono/cli`)
- Modify: `packages/http/src/server.ts` (doc comment on `startServer`: Hono's `serve()` from `@hono/node-server` plus a listening log, graceful drain on SIGTERM, an `onServer` hook)
- Modify: `packages/cli/templates/features/base/files/src/apps/api/server.ts` (the same, as one comment line above `startServer(`)
- Modify: `packages/cli/templates/features/base/files/AGENTS.md`
- Test: `packages/cli/src/engine/generate.test.ts`
- Create: `.changeset/cli-hono-at-home.md` (`@tatara/cli`: minor, covering Tasks 2 to 5)

**Interfaces:**
- Produces: AGENTS.md gains, near the top: "This is a Hono app (`@hono/zod-openapi`); Hono's docs apply." It also gains a `## Hono CLI` section:
  - run `__PM_EXEC__ hono --help` first
  - check work with `hono request` / `hono batch` instead of starting a dev server
  - pass `src/apps/<app>/app.ts` to every command (e.g. `__PM_EXEC__ hono request /health src/apps/api/app.ts`)
  - run `__PM_EXEC__ tatara sync` first if `src/generated/` is missing
  - routes that use the database need `__PM_RUN__ dev` running
  - before/after a change: `hono snapshot > before.jsonl`, then `hono batch before.jsonl` (`hono diff` does not work here, because `src/generated/` is not committed)
  - `tatara routes` shows who can call each route; `hono routes` lists them.

- [ ] **Step 1: Write failing tests** in `generate.test.ts` for a generated app: `src/apps/api/app.ts` ends with `export default app;`; the admin app does too when admin is on; `package.json` devDependencies include `@hono/cli`; `AGENTS.md` contains `## Hono CLI` and `hono request /health src/apps/api/app.ts`.
- [ ] **Step 2: Run** `pnpm --filter @tatara/cli exec vitest run src/engine/generate.test.ts`. Expected: FAIL.
- [ ] **Step 3: Make the template, versions, base feature and doc changes.**
- [ ] **Step 4: Run** the same command, then `pnpm verify`. Expected: PASS, exit 0.
- [ ] **Step 5: Commit** `feat(cli): Hono CLI in generated apps`

### Task 5: Codemod for existing apps

**Files:**
- Create: `packages/cli/src/upgrade/codemods/hono-at-home.ts`, `packages/cli/src/upgrade/codemods/hono-at-home.test.ts`
- Modify: `packages/cli/src/upgrade/codemods.ts` (register last in `CODEMODS`)

**Interfaces:**
- Produces: `export const honoAtHome: Codemod` with `version: "0.26.0"` and `id: "hono-at-home"`. For each of `src/apps/http.ts`, `src/apps/api/app.ts`, `src/apps/admin/app.ts`, `src/core/config/env.ts`, `src/core/logging/logger.ts` and `AGENTS.md`: skip it if missing; `ctx.regenerate` it if `ctx.baseline.isUnchanged`; otherwise list it as customised. Always `ctx.addDependency("@hono/cli", <versions.json range>, { dev: true })`. Customised files get one note saying what to add by hand: default export, env loader line, `prettyStream` + `loggerDestination`, generated `mountRoutes`, AGENTS.md Hono CLI section. Idempotent. Follow `codemods/http-limits.ts` and its test.

- [ ] **Step 1: Write failing tests**, following `http-limits.test.ts`: unchanged files are regenerated, a customised `http.ts` is kept and named in `report.notes`, `@hono/cli` is added as a dev dependency, and a second run changes nothing.
- [ ] **Step 2: Run** `pnpm --filter @tatara/cli exec vitest run src/upgrade/codemods/hono-at-home.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement and register.**
- [ ] **Step 4: Run** the same command, then `pnpm verify`. Expected: PASS, exit 0.
- [ ] **Step 5: Commit** `feat(cli): upgrade existing apps to Hono CLI wiring`

### Task 6: e2e proves Hono CLI works with no extra flags

**Files:**
- Modify: `e2e/lib.ts` (`run` takes `input?: string`, written to the child's stdin and then closed, and also returns `stdout`: stdout alone)
- Modify: `e2e/run.ts` (new step `hono cli` after `routes + doctor`; the same check after `verify` in `upgradeFromRelease`)

**Interfaces:**
- Consumes: Tasks 1 to 5.
- Produces: `run(cmd, args, { …, input?: string })` returns `{ code: number; out: string; stdout: string }`; `sh` in `e2e/run.ts` passes `input` through.

- [ ] **Step 1: Add the step.** Run `node_modules/.bin/hono` in the app dir with `NODE_ENV` removed from the child env (deleted, not set to the string "undefined"). Run:
  - `routes src/apps/api/app.ts`: `ok === true` and `data.routes.length > 0`
  - `request /health src/apps/api/app.ts --compact`: `ok === true` and `data.status === 200`
  - `batch - src/apps/api/app.ts --compact` with stdin `{"path":"/health","expect":{"status":200}}` and `{"path":"/ready","expect":{"status":200}}`: `data.summary.failed === 0`

  These are the shapes `@hono/cli` 1.0.1 prints (recorded 2026-12-17): `{"ok":true,"data":{"router":…,"routes":[…]}}`, `{"ok":true,"data":{"status":200,"body":…}}` and `{"ok":true,"data":{"steps":[],"summary":{"total":1,"passed":1,"failed":0}}}`.
  - `routes src/apps/admin/app.ts` when that file exists.

  A `JSON.parse` failure must fail the step with the first 500 characters of stdout. Return `"<n> routes"`.
- [ ] **Step 2: Run** `pnpm e2e --only no-db-minimal,dz-pg-better-auth-full,pr-my-keycloak-full,bun-no-db-minimal,npm-prisma-pg-minimal,upgrade-from-0-21-0 --parallel 3`. Expected: all PASS, with `✔hono cli` in each fresh scenario.
- [ ] **Step 3: Run** `pnpm verify`. Expected: exit 0.
- [ ] **Step 4: Commit** `test(e2e): run Hono CLI against generated apps`
