/**
 * The authz check path and `addRolesToMembers`: shared-cache commands per check, and store calls
 * per bulk role grant. Usage: pnpm bench:authz [--json]. With TATARA_BENCH_REDIS_URL (or
 * TATARA_TEST_REDIS_URL) the shared cache is a real Redis, so the timings include round trips.
 */
import { createRequire } from "node:module";
import { join } from "node:path";
import {
	type AuthzStore,
	authzPermissions,
	createAuthz,
	definePermissions,
	mergeCatalogs,
} from "../packages/authz/src/index.ts";
import { memoryAuthzStore } from "../packages/authz/src/testing.ts";
import { type CacheStore, createCache, memoryStore } from "../packages/cache/src/index.ts";
import { redisStore } from "../packages/cache/src/redis.ts";
import { median } from "./stats.ts";

const CHECKS = 5000;
const MEMBERS = 100;
const RUNS = 5;
const REDIS_URL = process.env.TATARA_BENCH_REDIS_URL ?? process.env.TATARA_TEST_REDIS_URL;

/** Counts every call made to `target`'s methods. */
function counted<T extends object>(
	target: T,
): { value: T; calls: () => number; reset: () => void } {
	let calls = 0;
	const value = new Proxy(target, {
		get(object, property, receiver) {
			const member = Reflect.get(object, property, receiver);
			if (typeof member !== "function") return member;
			return (...args: unknown[]) => {
				calls++;
				return member.apply(object, args);
			};
		},
	});
	const reset = () => {
		calls = 0;
	};
	return { value, calls: () => calls, reset };
}

const perms = definePermissions({
	resources: { report: { read: { scoped: true } } },
	roleGrants: { admin: [["report", "read", "org"]], member: [] },
});
const SYSTEM_ROLES = [
	{ key: "admin", name: "Admin", description: "Full access" },
	{ key: "member", name: "Member", description: "Everyone", heldBy: "members" },
] as const;

async function sharedStore(): Promise<{ store: CacheStore; close: () => Promise<void> }> {
	if (!REDIS_URL) return { store: memoryStore(), close: async () => {} };
	const require = createRequire(join(import.meta.dirname, "../packages/cache/package.json"));
	type Client = Exclude<Parameters<typeof redisStore>[0], () => unknown> & {
		quit(): Promise<unknown>;
	};
	const { Redis } = require("ioredis") as { Redis: new (url: string) => Client };
	const redis = new Redis(REDIS_URL);
	return { store: redisStore(redis), close: async () => void (await redis.quit()) };
}

async function setup(store: AuthzStore, cacheStore: CacheStore) {
	const authz = createAuthz({
		store,
		catalog: mergeCatalogs(authzPermissions, perms),
		systemRoles: SYSTEM_ROLES,
		sharedCache: createCache(cacheStore, { prefix: `bench-${process.pid}-${Date.now()}` }),
		// every check past the first misses the local layer: the shared-cache path is what is measured
		localCacheTtlMs: 1,
	});
	await authz.syncSystemRoles();
	return authz;
}

async function checkPath(cacheStore: CacheStore) {
	const cache = counted(cacheStore);
	const authz = await setup(memoryAuthzStore(), cache.value);
	const who = { userId: "u1", orgId: "org1", orgRole: "member", roles: [] };
	await authz.checkPermission(who as never, "report:read" as never);
	await new Promise((resolve) => setTimeout(resolve, 5));
	cache.reset();
	const samples: number[] = [];
	for (let run = 0; run < RUNS; run++) {
		const started = performance.now();
		for (let i = 0; i < CHECKS; i++)
			await authz.checkPermission(who as never, "report:read" as never);
		samples.push(((performance.now() - started) / CHECKS) * 1000);
	}
	return { checkUs: median(samples), cacheCallsPerCheck: cache.calls() / (CHECKS * RUNS) };
}

async function bulkGrant(cacheStore: CacheStore) {
	const store = counted(memoryAuthzStore());
	const authz = await setup(store.value, cacheStore);
	const role = await authz.createRole("actor", "org1", {
		key: "reader",
		name: "Reader",
		grants: [{ resource: "report", action: "read", scope: "org" }],
	});
	const users = Array.from({ length: MEMBERS }, (_, i) => `member-${i}`);
	store.reset();
	const started = performance.now();
	const result = await authz.addRolesToMembers("actor", "org1", users, [role.id]);
	const ms = performance.now() - started;
	if (result.updated !== MEMBERS) throw new Error(`updated ${result.updated} of ${MEMBERS}`);
	return { bulkGrantMs: ms, storeCallsPerBulkGrant: store.calls() };
}

const { store, close } = await sharedStore();
try {
	const result = {
		sharedCache: REDIS_URL ? "redis" : "memory",
		...(await checkPath(store)),
		members: MEMBERS,
		...(await bulkGrant(store)),
	};
	if (process.argv.includes("--json")) console.log(JSON.stringify(result));
	else {
		console.log(`shared cache: ${result.sharedCache}`);
		console.log(
			`check (shared-cache hit): ${result.checkUs.toFixed(1)} µs, ${result.cacheCallsPerCheck} cache store calls`,
		);
		console.log(
			`addRolesToMembers (${MEMBERS} members): ${result.bulkGrantMs.toFixed(1)} ms, ${result.storeCallsPerBulkGrant} authz store calls`,
		);
	}
} finally {
	await close();
}
