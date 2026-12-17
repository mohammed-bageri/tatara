---
"@tatara/cli": minor
---

Generated apps work with Hono CLI the way Hono's docs show: `npx hono request /health src/apps/api/app.ts`. Each HTTP app's `app.ts` default-exports the app, `env.ts` loads `.env` when `NODE_ENV` is unset, development logs go to stderr, `@hono/cli` is a devDependency and AGENTS.md documents it. `tatara sync` now writes the route mounting as plain `app.route(...)` calls (`mountRoutes` in `src/generated/routes.ts`). `tatara upgrade` brings existing apps along.
