import { versionOf } from "../paths.ts";
import type { Feature } from "./types.ts";

const AUTHZ_AGENTS = `## Permissions (authz)

- Permissions are \`resource:action\` (optionally scoped \`own | team | org\`, where a wider scope
  satisfies a narrower one). Each module declares its resources and the grants built-in roles get
  in \`permissions/<name>.permissions.ts\` (\`definePermissions\` from \`@tatara/authz\`); \`tatara sync\` merges them into a
  typed catalog.
- Guard routes with \`middleware: [requirePermission("project:read")]\` from \`#modules/authz/services/authz\`
  and declare \`security: [{ bearerAuth: ["project:read"] }]\`. For scoped actions, call
  \`resolveScope(principal, "doc:read")\` in the service and filter rows by the returned scope.
- Effective permissions = grants of the caller's roles + grant overlays − deny overlays. Deny
  always wins. Roles are assigned in authz (the org's creator gets \`admin\`); a built-in role with
  \`heldBy: "members"\` goes to every member, \`heldBy: "identity"\` to holders of that identity role.
- better-auth's member role is membership only (\`owner\` or \`member\`): \`authzPlugin\` in
  \`src/modules/users/services/auth.ts\` refuses others and gives the creator \`admin\`.
- Custom roles and grant overlays can never grant \`role\`, \`member\` or \`audit_log\`.
- Built-in roles live in \`src/modules/authz/services/system-roles.ts\`. \`authz:sync-permissions\` brings the database
  in line with them; \`deploy\` runs it every deploy, \`db:seed\` locally.
- In tests: \`asUser({ permissions: ["project:read"] })\` or \`asUser({ systemRoles: ["admin"] })\`.
`;

export const authz: Feature = {
	id: "authz",
	kind: "addon",
	label: "Permission system",
	dependencies: ["@tatara/authz"],
	slots: [
		{
			file: "src/modules/authz/services/system-roles.ts",
			slot: "admin",
			unless: ["auth-keycloak"],
			content:
				'{ key: "admin", name: "Admin", description: "Full access, including roles and members." },',
		},
		{
			// Keycloak's realm roles are the app's roles: a token with "admin" is the admin
			file: "src/modules/authz/services/system-roles.ts",
			slot: "admin",
			when: ["auth-keycloak"],
			content:
				'{ key: "admin", name: "Admin", description: "Full access, including roles and members.", heldBy: "identity" },',
		},
		{
			// without organizations the app has one tenant; say so instead of falling back silently
			file: "src/modules/authz/services/authz.ts",
			slot: "options",
			unless: ["auth-orgs"],
			content: 'singleTenant: "default",',
		},
		{
			// a role taken away stops working in every process
			file: "src/modules/authz/services/authz.ts",
			slot: "imports",
			when: ["cache"],
			content: 'import { cache } from "#core/cache/index";',
		},
		{
			file: "src/modules/authz/services/authz.ts",
			slot: "options",
			when: ["cache"],
			content: "sharedCache: cache,",
		},
		{
			// each request names the org it acts in
			file: "src/modules/authz/routes/authorization.routes.ts",
			slot: "route-options",
			when: ["auth-orgs"],
			content: "use: [requireOrg()],",
		},
		{
			file: "src/modules/authz/routes/authorization.routes.ts",
			slot: "imports",
			when: ["auth-orgs"],
			content: 'import { requireOrg } from "#modules/users/services/auth";',
		},
		{
			file: "tests/helpers/auth.ts",
			slot: "imports",
			content: 'import { applyTestAccess, type TestAccess } from "#tests/helpers/authz";',
		},
		{
			file: "tests/helpers/auth.ts",
			slot: "options",
			content: 'permissions?: TestAccess["permissions"];\nsystemRoles?: TestAccess["systemRoles"];',
		},

		{
			file: "tests/helpers/auth.ts",
			slot: "as-user",
			unless: ["auth-orgs"],
			content: "await applyTestAccess(user.userId, options);",
		},
		{
			// roles and grants go in the org the user acts in
			file: "tests/helpers/auth.ts",
			slot: "as-user",
			when: ["auth-orgs"],
			content: "await applyTestAccess(user.userId, { ...options, orgId: user.orgId });",
		},
		{ file: "AGENTS.md", slot: "sections", content: AUTHZ_AGENTS },
	],
};

const REDIS_SERVICE = {
	image: "redis:8-alpine",
	ports: ["${REDIS_PORT:-6379}:6379"],
	healthcheck: {
		test: ["CMD", "redis-cli", "ping"],
		interval: "2s",
		timeout: "3s",
		retries: 30,
	},
};

const jobsDriver = (drivers: string[]) => ({
	key: "JOBS_DRIVER",
	schema: `localDefault(z.enum(${JSON.stringify(drivers)}), "bullmq")`,
	example: "bullmq",
	test: "inline",
	comment: `Where jobs wait: ${drivers.join(", ")} (inline runs them where they're sent, no worker)`,
});

export const jobs: Feature = {
	id: "jobs",
	kind: "addon",
	label: "Jobs + cron (BullMQ, Postgres or Kafka)",
	dependencies: ["@tatara/jobs", "bullmq", "ioredis", "croner", "kafkajs"],
	allowBuilds: ["msgpackr-extract"],
	scripts: {
		"start:worker": "node dist/apps/worker/index.mjs",
		"start:cron": "node dist/apps/cron/index.mjs",
	},
	env: [
		{
			key: "REDIS_PORT",
			schema: "",
			example: "6379",
			composeOnly: true,
			comment: "Host port for local Redis",
		},
		{ key: "REDIS_URL", schema: "z.url()", example: "redis://localhost:6379/0" },
		{
			key: "JOBS_PREFIX",
			schema: 'z.string().default("bull")',
			example: "bull",
			comment: "Redis key prefix for queues",
		},
		{
			key: "WORKER_CONCURRENCY",
			schema: "z.coerce.number().int().positive().default(5)",
			example: "5",
		},
		{
			key: "KAFKA_BROKERS",
			schema: "z.string().optional()",
			example: "",
			comment: "Comma-separated brokers, for JOBS_DRIVER=kafka",
		},
		{
			key: "KAFKA_CLIENT_ID",
			schema: 'z.string().default("__APP_NAME__")',
			example: "__APP_NAME__",
		},
		{ key: "KAFKA_SSL", schema: "z.stringbool().default(false)", example: "false" },
		{ key: "KAFKA_SASL_USERNAME", schema: "z.string().optional()", example: "" },
		{ key: "KAFKA_SASL_PASSWORD", schema: "z.string().optional()", example: "" },
		{
			key: "SCHEDULE_TRIGGER_SECRET",
			schema: "z.string().min(16).optional()",
			example: "",
			comment:
				"Lets a platform scheduler POST /internal/schedules/<name> with Authorization: Bearer <secret>; unset, the route doesn't exist",
		},
	],
	variants: [
		{ when: ["postgres"], env: [jobsDriver(["bullmq", "postgres", "kafka", "inline"])] },
		{ unless: ["postgres"], env: [jobsDriver(["bullmq", "kafka", "inline"])] },
	],
	compose: { redis: REDIS_SERVICE },
	slots: [
		{
			file: "tsdown.config.ts",
			slot: "entries",
			content:
				'"apps/worker/index": "src/apps/worker/index.ts",\n"apps/cron/index": "src/apps/cron/index.ts",',
		},
		{
			file: "src/apps/http.ts",
			slot: "imports",
			content:
				'import { triggerSchedule } from "@tatara/jobs";\nimport { scheduleRunner } from "#apps/cron/runner";',
		},
		{
			// a triggered schedule runs as long as it takes; a 504 would only make the scheduler retry
			file: "src/apps/http.ts",
			slot: "timeout-paths",
			content: '"/internal/schedules/*": 15 * 60 * 1000,',
		},
		{
			// for a platform scheduler (Cloud Scheduler, EventBridge, a k8s CronJob) instead of apps/cron
			file: "src/apps/http.ts",
			slot: "routes",
			order: 3,
			content: [
				'if (name === "api" && env.SCHEDULE_TRIGGER_SECRET) {',
				"\tconst secret = env.SCHEDULE_TRIGGER_SECRET;",
				'\tapp.post("/internal/schedules/:name", async (c) => {',
				'\t\tconst { status, body } = await triggerSchedule(c.req.param("name"), c.req.header("authorization"), {',
				"\t\t\t...scheduleRunner,",
				'\t\t\tlogger: c.get("logger"),',
				"\t\t\tsecret,",
				"\t\t});",
				"\t\treturn c.json(body, status);",
				"\t});",
				"}",
			].join("\n"),
		},
		{
			file: "src/apps/cron/runner.ts",
			slot: "imports",
			when: ["auth-orgs"],
			content: 'import { auth } from "#modules/users/services/auth";',
		},
		{
			// forEachOrg visits every organization, a page at a time
			file: "src/apps/cron/runner.ts",
			slot: "options",
			when: ["auth-orgs"],
			content: [
				"async *orgs() {",
				"\tconst { adapter } = await auth.$context;",
				"\tfor (let offset = 0; ; offset += 100) {",
				"\t\tconst page = await adapter.findMany<{ id: string }>({",
				'\t\t\tmodel: "organization",',
				"\t\t\tlimit: 100,",
				"\t\t\toffset,",
				'\t\t\tsortBy: { field: "id", direction: "asc" },',
				"\t\t});",
				"\t\tfor (const org of page) yield org.id;",
				"\t\tif (page.length < 100) return;",
				"\t}",
				"},",
			].join("\n"),
		},
		{
			file: "tests/setup.ts",
			slot: "setup",
			content: [
				"",
				"// One Redis database per worker.",
				"if (process.env.REDIS_URL) {",
				"\tconst redisUrl = new URL(process.env.REDIS_URL);",
				'\tredisUrl.pathname = `/${process.env.VITEST_POOL_ID ?? "1"}`;',
				"\tprocess.env.REDIS_URL = redisUrl.toString();",
				"}",
			].join("\n"),
		},
		{
			file: "AGENTS.md",
			slot: "sections",
			content: `## Jobs and schedules

- Background work: \`enqueue(topic, payload, { orgId })\` from \`#core/jobs/index\`, typed by the app's
  consumers. A module handles a topic in \`consumers/<name>.ts\`
  (\`defineConsumer({ topic, schema, attempts?, backoffMs?, handle, onDeadLetter? })\` from \`@tatara/jobs\`).
  The consumer validates the payload; a payload that never validates goes straight to dead.
  Handlers must be idempotent: a failure retries with doubling backoff, and \`onDeadLetter\` runs once,
  after the last attempt.
- \`JOBS_DRIVER\` picks where jobs wait: \`bullmq\` (Redis, default), \`postgres\` (a \`tatara.jobs\` table;
  pass \`{ executor: inTransaction(tx) }\` and the job commits with your writes, a transactional
  outbox), \`kafka\`, or \`inline\` (tests: \`(jobs.driver as InlineDriver).drain()\`).
- Recurring work: \`schedules/<name>.ts\` (\`defineSchedule({ name, cron, run })\`); \`run({ forEachOrg })\`
  visits every org, one failure at a time. A lock (the cache) makes each tick run once however it
  was started: \`apps/cron\`, \`tatara run schedule:run --name <name>\`, or
  \`POST /internal/schedules/<name>\` with \`SCHEDULE_TRIGGER_SECRET\` (for a platform scheduler).
- Processes: \`apps/worker\` runs consumers, \`apps/cron\` runs schedules. \`dev\` starts both.
`,
		},
	],
};

export const temporal: Feature = {
	id: "temporal",
	kind: "addon",
	label: "Durable workflows (Temporal)",
	dependencies: [
		"@tatara/temporal",
		"@temporalio/client",
		"@temporalio/worker",
		"@temporalio/workflow",
		"@temporalio/activity",
		"@temporalio/common",
	],
	// swc (the workflow bundler) checks its native binding; protobufjs (@temporalio/proto) checks versions
	allowBuilds: ["@swc/core", "protobufjs"],
	scripts: {
		"start:temporal-worker": "node dist/apps/temporal-worker/index.mjs",
	},
	env: [
		{
			key: "TEMPORAL_PORT",
			schema: "",
			example: "7233",
			composeOnly: true,
			comment: "Host port for the local Temporal dev server",
		},
		{
			key: "TEMPORAL_UI_PORT",
			schema: "",
			example: "8233",
			composeOnly: true,
			comment: "Host port for the local Temporal web UI",
		},
		{ key: "TEMPORAL_ADDRESS", schema: "z.string().min(1)", example: "localhost:7233" },
		{ key: "TEMPORAL_NAMESPACE", schema: 'z.string().default("default")', example: "default" },
		{
			key: "TEMPORAL_TASK_QUEUE",
			schema: 'z.string().default("__APP_NAME__")',
			example: "__APP_NAME__",
			comment: "The queue this app's worker polls; starts and schedules use it by default",
		},
		{
			key: "TEMPORAL_API_KEY",
			schema: "z.string().optional()",
			example: "",
			comment: "Temporal Cloud API key (turns TLS on)",
		},
		{
			key: "TEMPORAL_SCHEDULES_PAUSED",
			schema: "z.stringbool().default(false)",
			example: "false",
			dev: "true",
			comment: "Create new schedules paused (keep it on outside production)",
		},
	],
	compose: {
		temporal: {
			image: "temporalio/temporal:1.10.0",
			command: ["server", "start-dev", "--ip", "0.0.0.0"],
			ports: ["${TEMPORAL_PORT:-7233}:7233", "${TEMPORAL_UI_PORT:-8233}:8233"],
			healthcheck: {
				test: ["CMD", "temporal", "operator", "cluster", "health", "--address", "127.0.0.1:7233"],
				interval: "2s",
				timeout: "5s",
				retries: 30,
			},
		},
	},
	slots: [
		{
			file: "Dockerfile",
			slot: "docker-image",
			content:
				"# Temporal's native core bridge needs glibc, which Alpine (musl) lacks\nARG NODE_IMAGE=node:24-slim",
		},
		{
			file: "Dockerfile",
			slot: "docker-deps",
			order: 10,
			content: [
				"# the core bridge ships a native build for every platform (~150 MB); keep this one's",
				`RUN keep="$(node -p 'process.arch === "arm64" ? "aarch64" : "x86_64"')-unknown-linux-gnu" && find node_modules -type d -path "*/@temporalio/core-bridge/releases/*" -prune ! -name "$keep" -exec rm -rf {} +`,
			].join("\n"),
		},
		{
			file: "tsdown.config.ts",
			slot: "entries",
			content:
				'"apps/temporal-worker/index": "src/apps/temporal-worker/index.ts",\n// the worker bundles workflows from this file at startup\n"workflows": "src/generated/workflows.ts",',
		},
		{
			file: "src/apps/http.ts",
			slot: "imports",
			content: 'import { mapTemporalErrors } from "#core/temporal/index";',
		},
		{
			// Temporal down must not turn work the request already did into a 500
			file: "src/apps/http.ts",
			slot: "error-options",
			content: "mapError: [mapTemporalErrors],",
		},
		{
			file: "AGENTS.md",
			slot: "sections",
			content: `## Workflows (Temporal)

- Use Temporal for work that waits (on a person, an outside system, a timer) or must survive
  restarts step by step. Use jobs for fire-and-forget work.
- A module's workflows live in \`workflows/<name>.ts\` as exported async functions. **Workflow code
  must be deterministic**: import only \`@temporalio/workflow\`, types, and pure helpers; no I/O, no
  \`Date.now()\` or \`Math.random()\` (use the workflow API's \`sleep\`, \`condition\`, signals).
- Side effects go in activities: \`activities/<name>.ts\` default-exports
  \`defineActivities({ async doThing(...) {} })\`. Workflows call them through
  \`proxyActivities<Activities>({ startToCloseTimeout })\` (\`import type { Activities } from "#generated/activities"\`).
  Activities can be retried: make them idempotent.
- Start and signal from routes and services with \`temporal\` from \`#core/temporal/index\`:
  \`temporal.start(workflowFn, { workflowId, args })\`. A start with a running id returns that run, so
  pick ids that name the business thing (\`approval-<id>\`). Temporal being down throws
  \`TemporalUnavailableError\`, answered as 503.
- Recurring workflows: \`workflow-schedules/<name>.ts\` (\`defineWorkflowSchedule({ id, workflow, cron, timezone? })\`),
  synced by the \`temporal:schedules\` deploy command. New schedules start paused when
  \`TEMPORAL_SCHEDULES_PAUSED\` is on (the local default).
- Process: \`apps/temporal-worker\` runs the workflows and activities; \`dev\` starts it. The local
  Temporal UI is on port \`TEMPORAL_UI_PORT\` (8233).
`,
		},
	],
};

export const events: Feature = {
	id: "events",
	kind: "addon",
	label: "Domain events (transactional outbox)",
	dependencies: ["@tatara/events"],
	slots: [
		{
			file: "AGENTS.md",
			slot: "sections",
			content: `## Domain events

- "This happened" notices between modules. Declare events in \`events/<name>.ts\`
  (\`export default defineEvent({ name: "billing.invoice.paid", schema })\`, or an array of them,
  from \`@tatara/events\`); react in \`event-subscribers/<name>.ts\`
  (\`export default defineSubscriber({ name, event, handle })\`). \`tatara sync\` lists both.
- Emit in the transaction that makes the change: \`events.emit(tx, invoicePaid, { payload, orgId,
  aggregateId, actor })\` from \`#modules/events/services/events\`. Inside \`events.transaction(fn)\` the event is
  published right after commit; in a plain \`db.transaction\` the relay schedule picks it up within
  seconds. A rollback leaves no event. \`events.afterCommit(hook)\` runs work after commit only.
- Delivery is at-least-once, one delivery per (event, subscriber), retried alone with backoff and
  dead after 8 attempts, with no ordering: **subscribers must be idempotent per \`event.id\`**.
- Payloads are validated at emit; keep secrets and free text out of them. Bump \`version\` for a
  breaking payload change.
- Schedules \`events-relay\`, \`events-retry\`, \`events-reconcile\` and \`events-prune\` (published
  events older than 13 months) run in \`apps/cron\`; the worker runs deliveries. After fixing a dead
  delivery's handler: \`tatara run events:requeue-dead --subscriber <name>\`.
`,
		},
	],
};

const cacheDriver = (drivers: string[]) => ({
	key: "CACHE_DRIVER",
	schema: `localDefault(z.enum(${JSON.stringify(drivers)}), "redis")`,
	example: "redis",
	test: "memory",
	comment: `Where the cache lives: ${drivers.join(", ")} (memory is per process)`,
});

export const cache: Feature = {
	id: "cache",
	kind: "addon",
	label: "Cache (Redis, Postgres or memory)",
	dependencies: ["@tatara/cache", "ioredis"],
	env: [
		{
			key: "REDIS_PORT",
			schema: "",
			example: "6379",
			composeOnly: true,
			comment: "Host port for local Redis",
		},
		{ key: "REDIS_URL", schema: "z.url()", example: "redis://localhost:6379/0" },
	],
	variants: [
		{ when: ["postgres"], env: [cacheDriver(["redis", "postgres", "memory"])] },
		{ unless: ["postgres"], env: [cacheDriver(["redis", "memory"])] },
	],
	compose: { redis: REDIS_SERVICE },
	slots: [
		{
			file: "AGENTS.md",
			slot: "sections",
			content: `## Cache

- \`cache\` from \`#core/cache/index\`: \`get/set/del\`, \`wrap(key, ttlMs, fn)\` (cache-aside; a failing
  store falls back to \`fn\`), \`increment\` (fixed-window counters), \`add\`/\`take\` (single-use values)
  and \`lock(key, ttlMs, fn)\` (one holder across processes).
- Scope keys with \`orgKey(orgId, …)\` / \`userKey(userId, …)\` from \`@tatara/cache\`, and drop them all
  with \`cache.delPrefix(orgKey(orgId))\`.
- Rate-limit a route with \`middleware: [limitRequests({ name, windowMs, max })]\` from
  \`#core/http/rate-limit\` (per caller IP, or per \`key\`); past the limit it answers 429 RATE_LIMITED.
- Make a write safe to retry with \`middleware: [idempotent()]\` from \`#core/http/idempotency\`: a repeated
  \`Idempotency-Key\` gets the first response again; 409 while the first runs, 422 for another body.
- \`CACHE_DRIVER\` picks the store (Redis by default; tests use memory). Values must be JSON.
`,
		},
	],
};

export const admin: Feature = {
	id: "admin",
	kind: "addon",
	label: "Admin API app",
	scripts: { "start:admin": "node dist/apps/admin/server.mjs" },
	env: [
		{ key: "ADMIN_PORT", schema: "z.coerce.number().int().default(3001)", example: "3001" },
		{
			key: "ADMIN_URL",
			schema: 'localDefault(z.url(), "http://localhost:3001")',
			example: "http://localhost:3001",
			comment: "Where the admin app is served; staff sign in there",
		},
		{
			key: "SEED_STAFF_EMAIL",
			schema: 'z.email().default("staff@example.com")',
			example: "staff@example.com",
			comment: "Development staff account created by `db:seed` (never in production)",
		},
		{
			key: "SEED_STAFF_PASSWORD",
			schema: "z.string().min(10).optional()",
			example: "",
			secret: true,
			comment: "Password for the development staff account (generated by tatara new)",
		},
	],
	slots: [
		{ file: "src/core/http/routes.ts", slot: "app-names", content: '"admin",' },
		{
			file: "tsdown.config.ts",
			slot: "entries",
			content: '"apps/admin/server": "src/apps/admin/server.ts",',
		},
		{
			file: "src/apps/http.ts",
			slot: "imports",
			content: [
				'import { requireRole } from "@tatara/auth";',
				'import { except } from "hono/combine";',
				'import { attachStaffPrincipal, staffAuth } from "#modules/staff/services/auth";',
			].join("\n"),
		},
		{
			// the admin app knows only staff; the api app only users
			file: "src/apps/http.ts",
			slot: "middleware",
			order: 50,
			content: 'app.use(name === "admin" ? attachStaffPrincipal : attachPrincipal);',
		},
		{
			file: "src/apps/http.ts",
			slot: "routes",
			order: 2,
			content:
				'if (name === "admin") app.on(["GET", "POST"], `${API_PREFIX}/auth/*`, (c) =>\n\tstaffAuth.handler(withClientIp(c.req.raw, clientIp(c))),\n);',
		},
		{
			// every other admin /api route needs a staff principal
			file: "src/apps/http.ts",
			slot: "routes",
			order: 5,
			content:
				'if (name === "admin") app.use(`${API_PREFIX}/*`, except(`${API_PREFIX}/auth/*`, requireRole("staff")));',
		},
		{
			file: "src/modules/authz/services/system-roles.ts",
			slot: "roles",
			content:
				'{ key: "staff", name: "Staff", description: "Internal staff: platform permissions on the admin app.", heldBy: "identity" },',
		},
		{
			// Keycloak shops sign staff in with Keycloak too: a token with the staff role
			file: "src/modules/staff/services/auth.ts",
			slot: "resolvers",
			when: ["auth-keycloak"],
			content: '() => (c) => keycloakPrincipal(auth, c.req.header("authorization")),',
		},
		{
			file: "src/modules/staff/services/auth.ts",
			slot: "imports",
			when: ["auth-keycloak"],
			content:
				'import { keycloakPrincipal } from "@tatara/keycloak";\nimport { auth } from "#modules/users/services/auth";',
		},
		{
			file: "tests/helpers/api.ts",
			slot: "imports",
			content: 'import { app as adminApp } from "#apps/admin/app";',
		},
		{
			file: "tests/helpers/api.ts",
			slot: "exports",
			content:
				"\n/** Calls the admin app in-process. */\nexport const adminApi = client(adminApp);",
		},
		{
			file: "AGENTS.md",
			slot: "sections",
			content: `## Admin app and staff

- \`apps/admin\` is a second HTTP app on \`ADMIN_PORT\`. Routes with \`defineRoutes({ app: "admin", … })\`
  are served only there, and every \`/api\` route on it needs a staff principal (role \`staff\`).
- Staff are separate accounts (\`src/modules/staff\`, tables \`staff_*\`), with their own better-auth
  mounted at \`/api/auth\` on the admin app. They never share a table or a session with users.
  There's no staff sign-up; the dev account comes from \`SEED_STAFF_EMAIL\`/\`SEED_STAFF_PASSWORD\`.
- Staff act in the \`platform\` org, so grant platform permissions to the built-in \`staff\` role.
- Test it with \`adminApi\` from \`#tests/helpers/api\` and \`asStaff()\` from \`#tests/helpers/staff\`.
`,
		},
	],
};

const MEMBERS = `/** The org's members, a page at a time. */
async function* members(orgId: string) {
	const { adapter } = await auth.$context;
	for (let offset = 0; ; offset += 100) {
		const page = await adapter.findMany<{ userId: string; role: string }>({
			model: "member",
			where: [{ field: "organizationId", value: orgId }],
			limit: 100,
			offset,
			sortBy: { field: "id", direction: "asc" },
		});
		yield* page;
		if (page.length < 100) return;
	}
}`;

const hasRole = 'm.role.split(",").map((r) => r.trim()).includes(role)';

export const notifications: Feature = {
	id: "notifications",
	kind: "addon",
	label: "Notifications (in-app, email, SMS, push)",
	dependencies: ["@tatara/notifications"],
	env: [
		{
			key: "SMS_DRIVER",
			schema: 'z.enum(["console", "twilio"]).default("console")',
			example: "console",
			test: "console",
			comment: "How notifications send SMS; console logs them",
		},
		{ key: "TWILIO_ACCOUNT_SID", schema: "z.string().optional()", example: "" },
		{ key: "TWILIO_AUTH_TOKEN", schema: "z.string().optional()", example: "" },
		{
			key: "TWILIO_FROM",
			schema: "z.string().optional()",
			example: "",
			comment: "A Twilio number, or a messaging service sid (MG…)",
		},
		{
			key: "PUSH_DRIVER",
			schema: 'z.enum(["console", "fcm"]).default("console")',
			example: "console",
			test: "console",
			comment: "How notifications push to devices; console logs them",
		},
		{ key: "FCM_PROJECT_ID", schema: "z.string().optional()", example: "" },
		{ key: "FCM_CLIENT_EMAIL", schema: "z.string().optional()", example: "" },
		{
			key: "FCM_PRIVATE_KEY",
			schema: "z.string().optional()",
			example: "",
			comment: "The Firebase service account's private key (\\n escapes are fine)",
		},
	],
	slots: [
		{
			file: "src/modules/notifications/services/notifier.ts",
			slot: "recipients",
			unless: ["auth-orgs"],
			content: [
				"// without organizations there is no org to look people up in: notify users by id",
				"recipients: {",
				"\trole() {",
				'\t\tthrow new Error("Notifying by role needs organizations (the orgs auth method)");',
				"\t},",
				"\tpermission() {",
				'\t\tthrow new Error("Notifying by permission needs organizations and the authz add-on");',
				"\t},",
				"},",
			].join("\n"),
		},
		{
			file: "src/modules/notifications/services/notifier.ts",
			slot: "helpers",
			when: ["auth-orgs"],
			content: MEMBERS,
		},
		{
			file: "src/modules/notifications/services/notifier.ts",
			slot: "recipients",
			when: ["auth-orgs"],
			unless: ["authz"],
			content: [
				"recipients: {",
				"\tasync *role(orgId, role) {",
				`\t\tfor await (const m of members(orgId)) if (${hasRole}) yield m.userId;`,
				"\t},",
				"\tpermission() {",
				'\t\tthrow new Error("Notifying by permission needs the authz add-on");',
				"\t},",
				"},",
			].join("\n"),
		},
		{
			file: "src/modules/notifications/services/notifier.ts",
			slot: "recipients",
			when: ["auth-orgs", "authz"],
			content: [
				"recipients: {",
				"\t// authz roles (assigned, or held by every member): better-auth's member role is only owner or member",
				"\tasync *role(orgId, role) {",
				"\t\tfor await (const m of members(orgId)) {",
				'\t\t\tconst who = { userId: m.userId, orgId, orgRole: m.role, roles: [], kind: "user" as const, claims: {} };',
				"\t\t\tif ((await authz.effectivePermissions(who)).roles.includes(role)) yield m.userId;",
				"\t\t}",
				"\t},",
				"\t// the same check a request makes: built-in roles, assigned roles and overlays",
				"\tasync *permission(orgId, permission) {",
				"\t\tfor await (const m of members(orgId)) {",
				'\t\t\tconst who = { userId: m.userId, orgId, orgRole: m.role, roles: [], kind: "user" as const, claims: {} };',
				"\t\t\tif (await checkPermission(who, permission as PermissionKey)) yield m.userId;",
				"\t\t}",
				"\t},",
				"},",
			].join("\n"),
		},
		{
			file: "src/modules/notifications/services/notifier.ts",
			slot: "imports",
			when: ["auth-orgs", "authz"],
			content:
				'import { authz, checkPermission } from "#modules/authz/services/authz";\nimport type { PermissionKey } from "#generated/permissions";',
		},
		{
			file: "src/modules/notifications/services/notifier.ts",
			slot: "senders",
			when: ["email"],
			// through the email queue: suppressions, the send log, the notification's key, an unsubscribe link
			content: "email: { send: sendNotificationEmail },",
		},
		{
			file: "src/modules/notifications/services/notifier.ts",
			slot: "imports",
			when: ["email"],
			content: 'import { sendNotificationEmail } from "#core/email/send";',
		},
		{
			// an inbox belongs to the org the request acts in
			file: "src/modules/notifications/routes/notifications.routes.ts",
			slot: "guard",
			when: ["auth-orgs"],
			content: "requireOrg(),",
		},
		{
			file: "src/modules/notifications/routes/notifications.routes.ts",
			slot: "imports",
			when: ["auth-orgs"],
			content: 'import { requireOrg } from "#modules/users/services/auth";',
		},
		{
			file: "AGENTS.md",
			slot: "sections",
			content: `## Notifications

- \`notify({ orgId, to, notification, data, channels?, idempotencyKey?, executor? })\` from
  \`#modules/notifications/services/notifier\`. \`to\` is \`{ user }\`, \`{ users }\`, \`{ role }\` or
  \`{ permission }\` (role and permission need organizations; permission needs authz).
- A notification is \`notifications/<name>.ts\` in a module: \`defineNotification({ name, schema, channels,
  inApp?, email?, sms?, push? })\`, each renderer taking \`(data, language)\`. \`inApp\` returns text
  (\`title\`, \`body\`) or keys (\`titleKey\`, \`bodyKey\`, \`params\`) that the inbox translates when
  it's read, in the reader's language (\`services/translate.ts\`).
- Delivery runs through jobs (\`notifications.fanout\`, then one \`notifications.deliver\` per user); each
  channel goes out once per recipient, and the same \`idempotencyKey\` never notifies anyone twice.
  Channels are at most once (a crash mid-send loses that send); list one in the notifier's
  \`delivery\` as \`"at-least-once"\` to resend it after a crash, with a stable idempotency key per send.
  Pass \`executor\` (with the Postgres jobs driver) to send only if your transaction commits.
- Categories: \`defineNotificationCategory({ name, description, channels, urgency?, required?, digest? })\`,
  named by a notification's \`category\` (and \`urgency\`, or a function of its data). Users switch each
  category's channels, set quiet hours (with a timezone) and an hourly or daily digest
  (\`services/preferences.ts\`, tables \`notification_preferences\` and \`deferred_notifications\`).
  In-app and \`urgent\` go at once; non-urgent email goes into the digest, other channels wait for
  quiet hours to end; \`schedules/release.ts\` sends what's due. \`allow({ userId, notification,
  channel, data })\` in the notifier is asked first, for your own rules.
- Routes (\`notificationRoutes\` from \`@tatara/notifications/routes\`): \`GET /api/notifications\` (cursor),
  \`/unread-count\`, \`POST /read\`, \`POST|DELETE /push-tokens\` for devices, and \`GET|PATCH /preferences\`.
  \`SMS_DRIVER=twilio\` and \`PUSH_DRIVER=fcm\` send for real.
- In tests, jobs run inline: \`await (jobs.driver as InlineDriver).drain()\` after \`notify\`.
`,
		},
	],
};

export const realtime: Feature = {
	id: "realtime",
	kind: "addon",
	label: "Realtime (websockets)",
	dependencies: [
		"@tatara/realtime",
		"socket.io",
		"@socket.io/redis-adapter",
		"@socket.io/redis-emitter",
		"ioredis",
	],
	devDependencies: ["socket.io-client"],
	env: [
		{
			key: "REALTIME_DRIVER",
			schema: 'z.enum(["socketio", "noop"]).default("socketio")',
			example: "socketio",
			comment: "noop turns websockets off (publishes do nothing)",
		},
		{
			key: "REALTIME_ADAPTER",
			schema: 'localDefault(z.enum(["redis", "memory"]), "redis")',
			example: "redis",
			test: "memory",
			comment: "redis shares rooms across api processes and lets workers publish",
		},
		{ key: "REALTIME_PATH", schema: 'z.string().default("/realtime")', example: "/realtime" },
		{
			key: "REALTIME_TICKET_TTL_SECONDS",
			schema: "z.coerce.number().int().positive().default(60)",
			example: "60",
		},
		{
			key: "REDIS_PORT",
			schema: "",
			example: "6379",
			composeOnly: true,
			comment: "Host port for local Redis",
		},
		{ key: "REDIS_URL", schema: "z.url()", example: "redis://localhost:6379/0" },
	],
	compose: { redis: REDIS_SERVICE },
	slots: [
		{
			file: "src/apps/api/server.ts",
			slot: "imports",
			content:
				'import { realtime } from "#core/realtime/index";\nimport { channels } from "#generated/channels";',
		},
		{
			file: "src/apps/api/server.ts",
			slot: "server-options",
			content: [
				"// websockets share the api's port; an api that can't serve them shouldn't run half-working",
				"onServer: (server) => {",
				"\trealtime.attach(server as never, { channels }).catch((err: unknown) => {",
				'\t\tlogger.fatal({ err }, "realtime could not attach");',
				"\t\tprocess.exit(1);",
				"\t});",
				"},",
			].join("\n"),
		},
		{
			// a socket acts in one org, like a request
			file: "src/modules/realtime/routes/realtime.routes.ts",
			slot: "guard",
			when: ["auth-orgs"],
			content: "requireOrg(),",
		},
		{
			file: "src/modules/realtime/routes/realtime.routes.ts",
			slot: "imports",
			when: ["auth-orgs"],
			content: 'import { requireOrg } from "#modules/users/services/auth";',
		},
		{
			// the inbox updates live in every open tab
			file: "src/modules/notifications/services/notifier.ts",
			slot: "senders",
			when: ["notifications"],
			content: [
				"onInApp: (row) =>",
				'\tpublishToUser(row.orgId, row.userId, "notification.created", {',
				"\t\tid: row.id,",
				"\t\ttitle: row.title,",
				"\t\tbody: row.body ?? null,",
				"\t\turl: row.url ?? null,",
				"\t}),",
			].join("\n"),
		},
		{
			file: "src/modules/notifications/services/notifier.ts",
			slot: "imports",
			when: ["notifications"],
			content: 'import { publishToUser } from "#core/realtime/index";',
		},
		{
			file: "AGENTS.md",
			slot: "sections",
			content: `## Realtime

- A client asks \`POST /api/realtime/ticket\` (signed in) for a single-use ticket, then connects with
  socket.io: \`io(API_URL, { path: "/realtime", transports: ["websocket"], auth: { ticket } })\`.
  A socket belongs to one user in one org, and joins that user's and that org's rooms.
- Publish from any process (api, worker, cron): \`publishToUser(orgId, userId, event, payload)\`,
  \`publishToOrg(orgId, event, payload)\` from \`#core/realtime/index\`. Clients receive every event on
  \`"rt"\` as \`{ id, v, ch, ev, ts, data }\` (\`ch\` is \`"org"\`, \`"user:<id>"\` or the channel name).
- \`disconnectUser(orgId, userId, reason)\` / \`disconnectOrg(orgId, reason)\` close sockets when access
  changes, after sending \`"rt:closed" { reason }\`; clients reconnect with a new ticket.
- Rooms of your own: \`channels/<name>.ts\` in a module, \`defineChannel({ name: "survey.{surveyId}",
  events: { "answer.created": schema }, permission?, feature?, authorize?(who, params) })\`. Clients
  \`emit("subscribe", name)\` and get \`{ ok, channel, code? }\`; publish with
  \`publishTo(channel, { orgId, params, event, payload })\` (typed; a bad payload is logged and dropped).
- With notifications, every inbox entry is also pushed as \`notification.created\`.
`,
		},
	],
};

export const observability: Feature = {
	id: "observability",
	kind: "addon",
	label: "Observability (OpenTelemetry)",
	dependencies: [
		"@tatara/observability",
		"@opentelemetry/api",
		"@opentelemetry/sdk-node",
		"@opentelemetry/sdk-trace",
		"@opentelemetry/sdk-metrics",
		"@opentelemetry/resources",
		"@opentelemetry/exporter-trace-otlp-http",
		"@opentelemetry/exporter-metrics-otlp-http",
		"@opentelemetry/auto-instrumentations-node",
		"@opentelemetry/instrumentation",
		"import-in-the-middle",
		"@hono/otel",
	],
	allowBuilds: ["protobufjs"],
	scripts: { start: "node --import ./dist/apps/instrument.mjs dist/apps/api/server.mjs" },
	variants: [
		{
			when: ["jobs"],
			scripts: {
				"start:worker": "node --import ./dist/apps/instrument.mjs dist/apps/worker/index.mjs",
				"start:cron": "node --import ./dist/apps/instrument.mjs dist/apps/cron/index.mjs",
			},
		},
		{
			when: ["admin"],
			scripts: {
				"start:admin": "node --import ./dist/apps/instrument.mjs dist/apps/admin/server.mjs",
			},
		},
		{
			when: ["temporal"],
			scripts: {
				"start:temporal-worker":
					"node --import ./dist/apps/instrument.mjs dist/apps/temporal-worker/index.mjs",
			},
		},
	],
	env: [
		{
			key: "OTEL_EXPORTER_OTLP_ENDPOINT",
			schema: "z.url().optional()",
			example: "",
			comment: "OTLP/HTTP collector, e.g. http://localhost:4318; empty sends nothing",
		},
		{
			key: "OTEL_SERVICE_NAME",
			schema: 'z.string().default("__APP_NAME__")',
			example: "__APP_NAME__",
		},
		{
			key: "OTEL_TRACES_SAMPLE_RATIO",
			schema: "z.coerce.number().min(0).max(1).default(1)",
			example: "1",
			comment: "Share of new traces kept (0–1)",
		},
	],
	slots: [
		{
			file: "tsdown.config.ts",
			slot: "entries",
			content: '"apps/instrument": "src/apps/instrument.ts",',
		},
		{
			// every process the image runs (api, worker, cron, the CLI) starts instrumented
			file: "Dockerfile",
			slot: "docker-runtime",
			order: 60,
			content: 'ENV NODE_OPTIONS="--import /app/dist/apps/instrument.mjs"',
		},
		{
			file: "src/apps/http.ts",
			slot: "imports",
			content: 'import { httpTracing } from "@tatara/observability";',
		},
		{
			file: "src/apps/http.ts",
			slot: "middleware",
			order: 5,
			content: "app.use(httpTracing(env.OTEL_SERVICE_NAME));",
		},
		{
			file: "src/core/logging/logger.ts",
			slot: "imports",
			content: 'import { traceIds } from "@tatara/observability";',
		},
		{
			// log lines carry trace_id and span_id, so a log search lands on its trace
			file: "src/core/logging/logger.ts",
			slot: "logger-options",
			content: "mixin: traceIds,",
		},
		{
			file: "AGENTS.md",
			slot: "sections",
			content: `## Observability

- Set \`OTEL_EXPORTER_OTLP_ENDPOINT\` (any OTLP/HTTP collector: Grafana, Honeycomb, Datadog, Jaeger…)
  and every process sends traces and metrics. Requests, database, Redis and HTTP calls are traced
  for you; log lines carry \`trace_id\` and \`span_id\`.
- Processes start with \`node --import ./dist/apps/instrument.mjs\` (the Dockerfile sets it in
  \`NODE_OPTIONS\`); without it nothing is instrumented.
- Your own spans: \`trace.getTracer("billing").startActiveSpan(...)\` from \`@opentelemetry/api\`.
`,
		},
	],
};

export const storage: Feature = {
	id: "storage",
	kind: "addon",
	label: "File storage",
	dependencies: [
		"@tatara/storage",
		"@aws-sdk/client-s3",
		"@aws-sdk/s3-request-presigner",
		"@aws-sdk/s3-presigned-post",
	],
	env: [
		{
			key: "STORAGE_DRIVER",
			schema: 'localDefault(z.enum(["local", "s3", "gcs"]), "local")',
			example: "s3",
			test: "local",
			comment: "local (files under STORAGE_LOCAL_DIR), s3 (any S3-compatible store) or gcs",
		},
		{ key: "STORAGE_LOCAL_DIR", schema: 'z.string().default(".storage")', example: ".storage" },
		{
			key: "S3_ENDPOINT",
			schema: "z.url().optional()",
			example: "http://localhost:9000",
			comment: "Empty for AWS S3",
		},
		{ key: "S3_REGION", schema: 'z.string().default("us-east-1")', example: "us-east-1" },
		{
			key: "S3_BUCKET",
			schema: "z.string().optional()",
			example: "__APP_NAME__",
			requiredWhen: { key: "STORAGE_DRIVER", values: ["s3"] },
		},
		{ key: "S3_ACCESS_KEY_ID", schema: "z.string().optional()", example: "tatara" },
		{ key: "S3_SECRET_ACCESS_KEY", schema: "z.string().optional()", example: "tatara-secret" },
		{ key: "S3_FORCE_PATH_STYLE", schema: "z.stringbool().default(true)", example: "true" },
		{
			key: "GCS_BUCKET",
			schema: "z.string().optional()",
			example: "",
			comment: "STORAGE_DRIVER=gcs (needs @google-cloud/storage installed)",
			requiredWhen: { key: "STORAGE_DRIVER", values: ["gcs"] },
		},
		{ key: "GCS_PROJECT_ID", schema: "z.string().optional()", example: "" },
		{
			key: "GCS_KEY_FILE",
			schema: "z.string().optional()",
			example: "",
			comment: "A service-account JSON file, or its contents in GCS_CREDENTIALS; neither uses ADC",
		},
		{ key: "GCS_CREDENTIALS", schema: "z.string().optional()", example: "" },
		{ key: "STORAGE_PORT", schema: "", example: "9000", composeOnly: true },
		{ key: "STORAGE_CONSOLE_PORT", schema: "", example: "9001", composeOnly: true },
	],
	compose: {
		storage: {
			image: "rustfs/rustfs:1.0.1",
			environment: {
				RUSTFS_ACCESS_KEY: "tatara",
				RUSTFS_SECRET_KEY: "tatara-secret",
				RUSTFS_CONSOLE_ENABLE: "true",
			},
			ports: ["${STORAGE_PORT:-9000}:9000", "${STORAGE_CONSOLE_PORT:-9001}:9001"],
			volumes: ["storage-data:/data"],
			healthcheck: {
				test: ["CMD-SHELL", "curl -fsS http://127.0.0.1:9000/health || exit 1"],
				interval: "2s",
				timeout: "3s",
				retries: 30,
			},
		},
	},
	composeVolumes: ["storage-data"],
	slots: [
		{
			file: "Dockerfile",
			slot: "docker-runtime",
			order: 50,
			// the image runs as node; STORAGE_DRIVER=local writes to STORAGE_LOCAL_DIR (.storage)
			content: "RUN mkdir -p .storage && chown node:node .storage",
		},
		{ file: ".gitignore", slot: "ignore", content: ".storage/" },
		{
			file: "AGENTS.md",
			slot: "sections",
			content: `## Storage

- Use \`storage\` from \`#core/storage/index\` (\`put\`, \`get\`, \`delete\`, \`url\`, \`objects(prefix)\`,
  \`getStream\`/\`putStream\`). \`STORAGE_DRIVER=s3\` works with any S3-compatible store (RustFS in
  \`compose.yaml\`, AWS S3, R2) and needs \`S3_BUCKET\`; \`gcs\` needs \`GCS_BUCKET\` and
  installing \`@google-cloud/storage@${versionOf("@google-cloud/storage")}\` (not a dependency until you use it); \`local\` writes to
  \`STORAGE_LOCAL_DIR\` (tests). Locally, GCS can run as \`fsouza/fake-gcs-server\`.
- Client uploads: declare an \`UploadPolicy\` (allowed types, \`maxBytes\`, \`maxImageDimensions\`) per
  upload context, hand out \`createUploadForm(storage, key, policy, { contentType })\` (size and type
  signed in; s3 and gcs only), then call \`finalizeUpload(storage, key, policy, { declaredType })\` before
  trusting the file: it checks the real type from the bytes, image size and SVG safety, and deletes
  what fails. Large files: \`storage.createMultipartUpload\` (S3 multipart, GCS resumable).
- \`tatara run storage:check\` creates the bucket and does a round-trip.
`,
		},
	],
};

const EMAIL_DB_AGENTS = `## Email

- \`sendEmail({ to, subject, text, html? }, { orgId?, idempotencyKey?, language?, unsubscribeLink?, executor? })\`
  from \`#core/email/send\` queues the email (\`email_jobs\`) and sends it at once; failures retry with
  backoff, every send and final failure goes in \`email_send_log\`. The same \`idempotencyKey\` sends once.
  A message with several recipients, cc, bcc, attachments or Mailgun variables skips the queue.
- Templates: \`emails/<name>.ts\` in a module (\`defineEmail({ name, schema, render(data, language) })\` from
  \`@tatara/email\`), sent with \`sendTemplate(name, to, data, language, options?)\`, rendered when sent.
- Suppressions (\`email_suppressions\`, per org, by address hash): a bounce or complaint stops every email
  to the address; an unsubscribe stops only mail sent with \`unsubscribeLink: true\` (notifications are),
  so sign-in codes and receipts still arrive. A bounce or complaint replaces an earlier unsubscribe.
- \`unsubscribeLink\` adds a signed link to \`/api/email/unsubscribe/<token>\` (GET asks, POST unsubscribes;
  List-Unsubscribe one-click) signed with \`EMAIL_UNSUBSCRIBE_SECRET\`. Mailgun events go to
  \`POST /api/email/webhooks/mailgun\` once \`MAILGUN_WEBHOOK_SIGNING_KEY\` is set.
- The queue is worked after each send and by the \`email.process\` schedule (with jobs) or a timer in the
  api process (without). Locally mail goes to Mailpit (UI on \`MAILPIT_UI_PORT\`); tests use the console driver.
`;

export const email: Feature = {
	id: "email",
	kind: "addon",
	label: "Email",
	dependencies: ["@tatara/email", "nodemailer"],
	devDependencies: ["@types/nodemailer"],
	env: [
		{
			key: "EMAIL_DRIVER",
			schema: 'localDefault(z.enum(["smtp", "mailgun", "console"]), "console")',
			example: "smtp",
			test: "console",
		},
		{
			key: "MAILGUN_API_KEY",
			schema: "z.string().optional()",
			example: "",
			comment: "For EMAIL_DRIVER=mailgun",
		},
		{ key: "MAILGUN_DOMAIN", schema: "z.string().optional()", example: "" },
		{
			key: "MAILGUN_API_URL",
			schema: 'z.url().default("https://api.mailgun.net")',
			example: "https://api.mailgun.net",
			comment: "https://api.eu.mailgun.net for EU domains",
		},
		{
			key: "SMTP_URL",
			schema: 'localDefault(z.string(), "smtp://localhost:1025")',
			example: "smtp://localhost:1025",
		},
		{
			key: "EMAIL_FROM",
			schema: 'z.string().default("__APP_NAME__ <no-reply@example.com>")',
			example: "__APP_NAME__ <no-reply@example.com>",
		},
		{ key: "MAILPIT_SMTP_PORT", schema: "", example: "1025", composeOnly: true },
		{ key: "MAILPIT_UI_PORT", schema: "", example: "8025", composeOnly: true },
	],
	variants: [
		{
			when: ["db"],
			env: [
				{
					key: "EMAIL_UNSUBSCRIBE_SECRET",
					schema:
						'localDefault(z.string().min(32), "local-email-unsubscribe-secret-not-for-production")',
					example: "replace-with-a-long-random-secret-at-least-32-chars",
					secret: true,
					comment: "Signs unsubscribe links; changing it breaks the links already sent",
				},
				{
					key: "MAILGUN_WEBHOOK_SIGNING_KEY",
					schema: "z.string().optional()",
					example: "",
					comment:
						"Mailgun's webhook signing key; unset, POST /api/email/webhooks/mailgun answers 404",
				},
			],
		},
	],
	compose: {
		mailpit: {
			image: "axllent/mailpit:v1.31",
			ports: ["${MAILPIT_SMTP_PORT:-1025}:1025", "${MAILPIT_UI_PORT:-8025}:8025"],
			healthcheck: {
				test: ["CMD", "/mailpit", "readyz"],
				interval: "2s",
				timeout: "3s",
				retries: 30,
			},
		},
	},
	slots: [
		{
			// the unsubscribe token is the credential for that link
			file: "src/core/http/redact.ts",
			slot: "secret-paths",
			when: ["db"],
			content: '"/api/email/unsubscribe/:token",',
		},
		{
			file: "AGENTS.md",
			slot: "sections",
			unless: ["db"],
			content: `## Email

- \`sendEmail({ to, subject, text, html? })\` from \`#core/email/send\`. Locally it goes to Mailpit
  (UI on \`MAILPIT_UI_PORT\`); tests use the console driver; \`EMAIL_DRIVER=mailgun\` sends through Mailgun.
- Templates: \`emails/<name>.ts\` in a module (\`defineEmail({ name, schema, render(data, language) })\` from
  \`@tatara/email\`), sent with \`sendTemplate(name, to, data, language)\`.
`,
		},
		{
			file: "AGENTS.md",
			slot: "sections",
			when: ["db"],
			content: EMAIL_DB_AGENTS,
		},
		{
			// without jobs there is no cron app: the api process works the queue
			file: "src/apps/api/server.ts",
			slot: "imports",
			when: ["db"],
			unless: ["jobs"],
			content:
				'import { onShutdown } from "@tatara/core";\nimport { runEmailQueue } from "@tatara/email";\nimport { emailQueue } from "#core/email/queue";',
		},
		{
			file: "src/apps/api/server.ts",
			slot: "start",
			when: ["db"],
			unless: ["jobs"],
			content: [
				"",
				"// retries and scheduled emails; every replica may run it, claims keep them apart",
				"const emailRunner = runEmailQueue(emailQueue, { logger });",
				'onShutdown("email-queue", () => emailRunner.stop(), { phase: "drain" });',
			].join("\n"),
		},
	],
};

export const i18n: Feature = {
	id: "i18n",
	kind: "addon",
	label: "i18n",
	dependencies: ["@tatara/i18n"],
	env: [{ key: "DEFAULT_LANGUAGE", schema: 'z.enum(["en", "ar"]).default("en")', example: "en" }],
	slots: [
		{
			file: "src/apps/http.ts",
			slot: "imports",
			content: 'import { detectLanguage } from "#core/i18n/index";',
		},
		{
			file: "src/apps/http.ts",
			slot: "middleware",
			order: 10,
			content: "app.use(detectLanguage);",
		},
		{
			file: "src/apps/http.ts",
			slot: "imports",
			content: 'import { t } from "#core/i18n/index";',
		},
		{
			file: "src/apps/http.ts",
			slot: "error-options",
			content: [
				"message: (err, c) =>",
				'\terr.translatable ? t(c.get("language"), `errors.${err.code}`, err.message) : err.message,',
			].join("\n"),
		},
		{
			file: "AGENTS.md",
			slot: "sections",
			content: `## i18n

- Language comes from \`?lang\`, the \`lang\` cookie, then \`Accept-Language\` (\`c.var.language\`).
- Strings live in \`src/locales/<lang>.json\`; use \`t(language, "errors.NOT_FOUND")\`. Error responses are
  translated by code (\`errors.<CODE>\`), so add a key when you add an error code.
`,
		},
	],
};

const AI_PROVIDER = 'z.enum(["gemini", "openai", "claude"])';

export const ai: Feature = {
	id: "ai",
	kind: "addon",
	label: "AI (Gemini / OpenAI / Claude)",
	dependencies: ["@tatara/ai", "@google/genai", "openai", "@anthropic-ai/sdk"],
	// its preinstall script only echoes; pnpm refuses an unlisted one
	allowBuilds: ["@google/genai", "protobufjs"],
	env: [
		{
			key: "AI_DEFAULT_PROVIDER",
			schema: `${AI_PROVIDER}.default("gemini")`,
			example: "gemini",
		},
		{
			key: "AI_FALLBACK_PROVIDER",
			schema: `${AI_PROVIDER}.optional()`,
			example: "",
			comment:
				"Takes over on quota, billing or model-unavailable errors; needs its API key. Empty: no fallback",
		},
		{
			key: "AI_PROVIDER_COOLDOWN_MS",
			schema: "z.coerce.number().int().nonnegative().default(60000)",
			example: "60000",
			comment: "How long a provider that ran out is tried last (0: always try it first)",
		},
		{ key: "GEMINI_API_KEY", schema: "z.string().optional()", example: "" },
		{ key: "OPENAI_API_KEY", schema: "z.string().optional()", example: "" },
		{ key: "ANTHROPIC_API_KEY", schema: "z.string().optional()", example: "" },
	],
	slots: [
		{
			file: "AGENTS.md",
			slot: "sections",
			content: `## AI

- \`ai\` from \`#core/ai/index\`: \`ai.generateText(prompt, { system, jsonMode, file, model, temperature, maxTokens })\`
  returns \`{ text, provider, model, usage, costUsd }\`; \`ai.generateJson(prompt, schema)\` parses and validates;
  \`ai.embed(texts, { dimensions })\` never falls back (vectors from different models don't compare).
- PDFs and images: pass the raw bytes as \`file: { data, mimeType }\`. The model reads them natively, which is
  the only approach that handles Arabic/RTL and scans; don't extract text first.
- \`AI_DEFAULT_PROVIDER\` answers; on quota, billing or model-unavailable errors \`AI_FALLBACK_PROVIDER\` takes
  over. Claude (\`claude\`) has no embeddings. Store \`provider\` and \`model\` from the response, not the default.
- Failures throw \`AIError\` (\`code\`, \`kind\`: exhaustion | safety | auth | other). It is not an \`AppError\`:
  catch it in the service and throw the error the route should answer with.
- Tests never call a provider: build \`createAI\` with a fake \`AIProvider\`, or mock \`#core/ai/index\`.
`,
		},
	],
};

const ENTITLEMENTS_AGENTS = `## Entitlements

- What an org may use: **features** (on/off) and **limits** (numeric, \`null\` = unlimited). Each module
  declares its own in \`entitlements/index.ts\` (\`defineEntitlements\` from \`@tatara/entitlements\`);
  \`tatara sync\` lists them in \`src/generated/entitlements.ts\` (tatara.json \`registries\`).
- An org gets its plan's grants, then its live overrides (an override wins; it may expire), then the
  catalog's \`default\` (features off, limits 0). Billing stays in the app: pass \`planOf\` in
  \`src/core/entitlements/index.ts\` to read the plan from subscriptions, else \`setOrgPlan\` stores it.
- Guard routes with \`middleware: [requireFeature("key")]\` or \`[enforceLimit("key", { count })]\` from
  \`#core/entitlements/index\` (403 \`ENTITLEMENT_FEATURE_DENIED\` / \`ENTITLEMENT_LIMIT_EXCEEDED\`). In
  services and jobs use \`hasFeature\`, \`checkLimit\` and \`entitlements.orgsWithFeature\`.
- Change grants only through \`entitlements.setPlanGrant | setOrgPlan | setOverride\` (or the
  \`entitlements:plan\` / \`entitlements:override\` commands): they invalidate the cache.
- \`GET /api/entitlements/me\` tells the client what its org has.
`;

export const entitlements: Feature = {
	id: "entitlements",
	kind: "addon",
	label: "Entitlements (plans, features, limits)",
	dependencies: ["@tatara/entitlements"],
	registries: [{ name: "entitlements", glob: "src/{modules,core}/*/entitlements/index.ts" }],
	slots: [
		{
			// without organizations the app has one tenant
			file: "src/core/entitlements/index.ts",
			slot: "options",
			unless: ["auth-orgs"],
			content: 'singleTenant: "default",',
		},
		{
			// invalidation reaches every process
			file: "src/core/entitlements/index.ts",
			slot: "options",
			when: ["cache"],
			content: "sharedCache: cache,",
		},
		{
			file: "src/core/entitlements/index.ts",
			slot: "imports",
			when: ["cache"],
			content: 'import { cache } from "#core/cache/index";',
		},
		{
			file: "src/modules/entitlements/routes/entitlements.routes.ts",
			slot: "route-options",
			when: ["auth-orgs"],
			content: "use: [requireOrg()],",
		},
		{
			file: "src/modules/entitlements/routes/entitlements.routes.ts",
			slot: "imports",
			when: ["auth-orgs"],
			content: 'import { requireOrg } from "#modules/users/services/auth";',
		},
		{
			file: "src/modules/example/routes/premium-greeting.routes.ts",
			slot: "middleware",
			when: ["auth-orgs"],
			content: "requireOrg(),",
		},
		{
			file: "src/modules/example/routes/premium-greeting.routes.ts",
			slot: "imports",
			when: ["auth-orgs"],
			content: 'import { requireOrg } from "#modules/users/services/auth";',
		},
		{ file: "AGENTS.md", slot: "sections", content: ENTITLEMENTS_AGENTS },
	],
};

const API_KEYS_AGENTS = `## API keys

- \`/api/api-keys\` lists (\`api_key:read\`), creates and revokes (\`api_key:manage\`, held by admin) the org's
  keys. The key (\`tk_<id>_<secret>\`) is in the create response only; the table keeps its hash.
- A key is sent as \`x-api-key: <key>\` or \`Authorization: Bearer <key>\` and acts as a \`kind: "service"\`
  principal in its org, with exactly its \`scopes\` (permission keys, e.g. \`project:read\` or
  \`doc:read:team\`). Its creator must hold each scope; access itself (\`role\`, \`member\`, \`audit_log\`,
  \`api_key:manage\`) can't be given to a key.
`;

/** Org-bound API keys with scopes mapped to authz permissions. */
export const apiKeys: Feature = {
	id: "api-keys",
	kind: "addon",
	label: "API keys",
	dependencies: ["@tatara/auth"],
	slots: [
		{
			file: "src/modules/users/services/auth.ts",
			slot: "imports",
			content: 'import { apiKeys } from "#modules/api-keys/services/api-keys";',
		},
		{
			// before other bearer credentials: a key is recognised by its prefix, without a lookup elsewhere
			file: "src/modules/users/services/auth.ts",
			slot: "resolvers",
			order: 10,
			content: "() => apiKeys.resolver,",
		},
		{
			file: "src/modules/api-keys/routes/api-keys.routes.ts",
			slot: "route-options",
			when: ["auth-orgs"],
			content: "use: [requireOrg()],",
		},
		{
			file: "src/modules/api-keys/routes/api-keys.routes.ts",
			slot: "imports",
			when: ["auth-orgs"],
			content: 'import { requireOrg } from "#modules/users/services/auth";',
		},
		{
			file: "src/apps/http.ts",
			slot: "allow-headers",
			content: '"X-Api-Key",',
		},
		{ file: "AGENTS.md", slot: "sections", content: API_KEYS_AGENTS },
	],
};

const AUDIT_AGENTS = `## Audit log

- Who did what in an org, append-only. Each module declares its actions in \`audit/index.ts\`
  (\`defineAuditActions\` from \`@tatara/audit\`, names \`<module>.<past tense>\`); \`tatara sync\` lists them
  in \`src/generated/auditActions.ts\` (tatara.json \`registries\`), and an action outside them throws.
- Record inside the change's transaction so both commit or neither:
  \`await audit(tx, { orgId, actor: principal, action: "projects.deleted", target: { kind: "project", id } })\`
  from \`#core/audit/index\`. \`actor\` is the request's principal, \`{ kind, id }\`, or null for the system.
  Never put secrets or whole records in \`meta\`. Pass \`dedupeKey\` (e.g. the event id) from retried code.
- Read with \`auditLog.list(orgId, { actorId, actions: ["projects.*"], targetKind, targetId, from, to, cursor })\`.
- \`audit:purge\` removes entries older than the retention period (\`retentionDays\`, 365); schedule it.
`;

const AUDIT_AUTHZ_AGENTS = `- \`GET /api/audit\` (and \`/api/audit/actions\`) needs \`audit_log:read\`, which only built-in roles
  (admin) grant. authz copies every role, member and overlay change into the log as \`authz.*\`.
`;

export const audit: Feature = {
	id: "audit",
	kind: "addon",
	label: "Audit log",
	dependencies: ["@tatara/audit"],
	registries: [{ name: "auditActions", glob: "src/{modules,core}/*/audit/index.ts" }],
	slots: [
		{
			// without organizations the app has one tenant
			file: "src/core/audit/index.ts",
			slot: "options",
			unless: ["auth-orgs"],
			content: 'singleTenant: "default",',
		},
		{
			file: "src/modules/audit/routes/audit.routes.ts",
			slot: "route-options",
			when: ["auth-orgs"],
			content: "use: [requireOrg()],",
		},
		{
			file: "src/modules/audit/routes/audit.routes.ts",
			slot: "imports",
			when: ["auth-orgs"],
			content: 'import { requireOrg } from "#modules/users/services/auth";',
		},
		{
			// authz keeps its own log too; this copies each change into the app's
			file: "src/modules/authz/services/authz.ts",
			slot: "options",
			when: ["authz"],
			content: "onAudit: (change) => audit(fromAuthzChange(change)),",
		},
		{
			file: "src/modules/authz/services/authz.ts",
			slot: "imports",
			when: ["authz"],
			content:
				'import { fromAuthzChange } from "@tatara/audit";\nimport { audit } from "#core/audit/index";',
		},
		{ file: "AGENTS.md", slot: "sections", content: AUDIT_AGENTS },
		{ file: "AGENTS.md", slot: "sections", when: ["authz"], content: AUDIT_AUTHZ_AGENTS },
	],
};

const DELETE_GUARDS_AGENTS = `## Delete guards

- A module that keeps history another module's delete would cascade away vetoes it, without that
  module importing it: \`tatara make delete-guard <resource> --module <module>\` writes
  \`delete-guards/<resource>.ts\` exporting \`guard\` (\`defineDeleteGuard\` from \`#core/delete-guards/index\`);
  \`tatara sync\` lists every guard in \`src/generated/deleteGuards.ts\` (tatara.json \`registries\`).
- A guard returns null to allow, or a stable code \`<module>.<reason>\` (or \`{ code, message }\`, or a list).
- The deleting service calls \`await assertDeletable("<resource>", ids, { executor: tx, orgId })\` inside
  its delete transaction, before deleting: a 409 \`DELETE_BLOCKED\` lists every refusal. Resources from
  \`tatara make resource\` already do. In tests, \`setDeleteGuardsForTesting([...])\` replaces the list.
`;

export const deleteGuards: Feature = {
	id: "delete-guards",
	kind: "addon",
	label: "Delete guards (modules veto deletes)",
	dependencies: ["@tatara/delete-guards"],
	registries: [
		{
			name: "deleteGuards",
			glob: "src/{modules,core}/*/delete-guards/*.ts",
			export: "guard",
			type: { import: "#core/delete-guards/index", name: "AppDeleteGuard" },
			unique: "name",
		},
	],
	slots: [{ file: "AGENTS.md", slot: "sections", content: DELETE_GUARDS_AGENTS }],
};

const MCP_AGENTS = `## AI products (MCP)

- People connect Claude, ChatGPT and other AI products to the app and use it with their own permissions.
  The address is \`<APP_URL>/mcp\`; sign-in is Better Auth's, in \`src/modules/mcp/services/sign-in.ts\`.
- A tool is \`src/modules/<module>/mcp-tools/<name>.ts\` exporting \`tool\` (\`defineMcpTool\` from \`@tatara/mcp\`);
  \`tatara sync\` lists them in \`src/generated/mcpTools.ts\`. \`execute\` calls the module's service, never the
  database. Give each a \`permission\` and an \`effect\` (read, write, destructive), and add the permission to
  \`scopes\` in sign-in.ts: the app doesn't start without it.
- An AI product may send the same write twice. Where that matters, store \`repeatKey\` with a unique index and
  look for \`repeatKey\` and \`previousRepeatKey\` first.
- Tools for an assistant inside the app: \`toAITools(toolRunner, principal, { confirm })\` from \`@tatara/mcp/ai\`.
  Destructive tools are left out unless \`confirm\` asks the person.
- The frontend needs the pages in \`MCP_SIGN_IN_URL\` and \`MCP_CONSENT_URL\`. The permission page posts its query
  string to \`/api/connections/request\` to learn what to show, then to \`/api/auth/oauth2/consent\`.
- \`mcp:tools\` lists every tool and the permission it needs.
`;

const MCP_ORGS_AGENTS = `- A connection is for one organization. People pick it on \`MCP_PICK_ORG_URL\`: set the active organization, then
  post to \`/api/auth/oauth2/continue\`. The permission page sends that \`organizationId\` back with the answer.
  For an address per organization (\`/c/<slug>/mcp\`) set \`orgs: { mode: "address" }\` in sign-in.ts.
`;
const MCP_NO_AUTHZ_AGENTS = `- Without the authz add-on only tools with \`permission: null\` run; fill in \`can\` in
  \`src/modules/mcp/services/mcp.ts\` to use permissions.
`;
const MCP_NO_CACHE_AGENTS = `- Call limits are counted in each process, and a role taken away can work for 30 seconds more in the others.
  Add the cache add-on before running more than one.
`;

const MCP_SERVICE = "src/modules/mcp/services/mcp.ts";
const MCP_SIGN_IN = "src/modules/mcp/services/sign-in.ts";
const MCP_ROUTES = "src/modules/mcp/routes/connections.routes.ts";
const page = (path: string) =>
	({
		schema: `localDefault(z.url(), "http://localhost:5173/${path}")`,
		example: `http://localhost:5173/${path}`,
	}) as const;

export const mcp: Feature = {
	id: "mcp",
	kind: "addon",
	label: "AI products (Claude, ChatGPT) connect to the app",
	dependencies: [
		"@tatara/mcp",
		"@tatara/auth",
		"@better-auth/cimd",
		"@better-auth/mcp",
		"@better-auth/oauth-provider",
		"@modelcontextprotocol/server",
	],
	devDependencies: ["@modelcontextprotocol/client"],
	registries: [
		{ name: "mcpTools", glob: "src/modules/*/mcp-tools/*.ts", export: "tool", unique: "name" },
	],
	env: [
		{ key: "MCP_SIGN_IN_URL", ...page("sign-in"), comment: "Frontend page where people sign in" },
		{
			key: "MCP_CONSENT_URL",
			...page("connect"),
			comment: "Frontend page that asks whether an AI product may connect",
		},
		{
			key: "MCP_PICK_ORG_URL",
			...page("connect/organization"),
			comment: "Frontend page where people pick the organization (apps with organizations)",
		},
		{
			key: "MCP_ALLOW_DYNAMIC_REGISTRATION",
			schema: "z.stringbool().default(false)",
			example: "false",
			comment: "true lets any program register itself; Claude and ChatGPT don't need it",
		},
	],
	slots: [
		{
			file: "src/modules/users/services/auth.ts",
			slot: "imports",
			content: 'import { mcpSignIn } from "#modules/mcp/services/sign-in";',
		},
		{
			file: "src/modules/users/services/auth.ts",
			slot: "options",
			content: "disabledPaths: mcpSignIn.disabledPaths,",
		},
		{
			file: "src/modules/users/services/auth.ts",
			slot: "plugins",
			order: 90,
			content: "// AI products sign people in through these\n...mcpSignIn.plugins,",
		},
		{
			file: "src/modules/users/services/adapter.ts",
			slot: "imports",
			when: ["drizzle"],
			content: 'import * as mcpSchema from "#modules/mcp/db/mcp.schema";',
		},
		{
			file: "src/modules/users/services/adapter.ts",
			slot: "adapter-schema",
			when: ["drizzle"],
			content: [
				"jwks: mcpSchema.jwks,",
				"oauthClient: mcpSchema.oauthClients,",
				"oauthResource: mcpSchema.oauthResources,",
				"oauthClientResource: mcpSchema.oauthClientResources,",
				"oauthRefreshToken: mcpSchema.oauthRefreshTokens,",
				"oauthAccessToken: mcpSchema.oauthAccessTokens,",
				"oauthConsent: mcpSchema.oauthConsents,",
				"oauthClientAssertion: mcpSchema.oauthClientAssertions,",
			].join("\n"),
		},
		{
			file: "prisma/models/auth.prisma",
			slot: "user-relations",
			when: ["prisma"],
			content: [
				"oauthClients       OauthClient[]",
				"oauthRefreshTokens OauthRefreshToken[]",
				"oauthAccessTokens  OauthAccessToken[]",
				"oauthConsents      OauthConsent[]",
			].join("\n"),
		},
		{
			file: "prisma/models/auth.prisma",
			slot: "session-fields",
			when: ["prisma"],
			content: [
				"oauthRefreshTokens OauthRefreshToken[]",
				"oauthAccessTokens  OauthAccessToken[]",
			].join("\n"),
		},
		{
			file: "src/apps/http.ts",
			slot: "imports",
			content: 'import { mcp } from "#modules/mcp/services/mcp";',
		},
		{
			// each tool has its own limit
			file: "src/apps/http.ts",
			slot: "timeout-paths",
			content: '"/mcp": 10 * 60 * 1000,\n"/c/*": 10 * 60 * 1000,',
		},
		{
			file: "src/apps/http.ts",
			slot: "routes",
			order: 2,
			content: 'if (name === "api") mcp.mount(app);',
		},
		{
			file: MCP_SIGN_IN,
			slot: "options",
			when: ["auth-orgs"],
			content: 'orgs: { mode: "pick" },',
		},
		{
			file: MCP_SIGN_IN,
			slot: "options",
			unless: ["auth-orgs"],
			content: 'orgs: { mode: "none" },',
		},
		{
			file: MCP_SERVICE,
			slot: "imports",
			when: ["authz"],
			content:
				'import { checkPermission } from "#modules/authz/services/authz";\nimport type { PermissionKey } from "#generated/permissions";',
		},
		{
			file: MCP_SERVICE,
			slot: "options",
			when: ["authz"],
			content:
				"can: (principal, permission) => checkPermission(principal, permission as PermissionKey),",
		},
		{
			file: MCP_SERVICE,
			slot: "options",
			unless: ["authz"],
			content:
				"// no permission system: only tools with permission: null run\ncan: async () => false,",
		},
		{
			file: MCP_SERVICE,
			slot: "imports",
			when: ["entitlements"],
			content: 'import { type FeatureKey, hasFeature } from "#core/entitlements/index";',
		},
		{
			file: MCP_SERVICE,
			slot: "options",
			when: ["entitlements", "auth-orgs"],
			content:
				"hasFeature: async (orgId, feature) =>\n\torgId !== null && hasFeature(orgId, feature as FeatureKey),",
		},
		{
			file: MCP_SERVICE,
			slot: "options",
			when: ["entitlements"],
			unless: ["auth-orgs"],
			content:
				'hasFeature: (orgId, feature) => hasFeature(orgId ?? "default", feature as FeatureKey),',
		},
		{
			file: MCP_SERVICE,
			slot: "imports",
			when: ["cache"],
			content: 'import { cache } from "#core/cache/index";',
		},
		{
			file: MCP_SERVICE,
			slot: "options",
			when: ["cache"],
			content: "// one count for every process\ncounter: cache,",
		},
		{
			file: MCP_SERVICE,
			slot: "imports",
			when: ["audit"],
			content: 'import { audit } from "#core/audit/index";',
		},
		{
			file: MCP_SERVICE,
			slot: "options",
			when: ["audit"],
			content: [
				"onWrite: async ({ principal, tool, ...call }) => {",
				"\tawait audit({",
				'\t\torgId: principal.orgId ?? "default",',
				"\t\tactor: principal,",
				'\t\taction: "mcp.tool_called",',
				'\t\ttarget: { kind: "mcp_tool", id: tool },',
				"\t\tmeta: call,",
				"\t});",
				"},",
			].join("\n"),
		},
		{
			file: MCP_ROUTES,
			slot: "imports",
			when: ["auth-orgs"],
			content: 'import { requireOrg } from "#modules/users/services/auth";',
		},
		{ file: MCP_ROUTES, slot: "route-options", when: ["auth-orgs"], content: "org: requireOrg()," },
		{
			file: MCP_ROUTES,
			slot: "imports",
			when: ["auth-orgs", "authz"],
			content: 'import { requirePermission } from "#modules/authz/services/authz";',
		},
		{
			file: MCP_ROUTES,
			slot: "route-options",
			when: ["auth-orgs", "authz"],
			content: 'manage: requirePermission("mcp_connection:manage"),',
		},
		{
			file: MCP_ROUTES,
			slot: "imports",
			when: ["audit"],
			content: 'import { audit } from "#core/audit/index";',
		},
		{
			file: MCP_ROUTES,
			slot: "route-options",
			when: ["audit"],
			content: [
				"onDisconnect: async ({ id, clientId, userId }, by) => {",
				"\tawait audit({",
				'\t\torgId: by.orgId ?? "default",',
				"\t\tactor: by,",
				'\t\taction: "mcp.disconnected",',
				'\t\ttarget: { kind: "mcp_connection", id },',
				"\t\tmeta: { clientId, userId },",
				"\t});",
				"},",
			].join("\n"),
		},
		{ file: "AGENTS.md", slot: "sections", content: MCP_AGENTS },
		{ file: "AGENTS.md", slot: "sections", when: ["auth-orgs"], content: MCP_ORGS_AGENTS },
		{ file: "AGENTS.md", slot: "sections", unless: ["authz"], content: MCP_NO_AUTHZ_AGENTS },
		{ file: "AGENTS.md", slot: "sections", unless: ["cache"], content: MCP_NO_CACHE_AGENTS },
	],
};
