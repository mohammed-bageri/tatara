import type { Principal } from "@tatara/auth";
import { beforeEach, expect, it } from "vitest";
import {
	authzPermissions,
	createAuthz,
	definePermissions,
	mergeCatalogs,
	type PermissionKeysOf,
	type Scope,
} from "./index.ts";
import { memoryAuthzStore } from "./testing.ts";

const docs = definePermissions({
	resources: {
		doc: { read: { scoped: true }, delete: { scoped: true }, publish: { scoped: false } },
	},
	roleGrants: { admin: [["doc", "read", "org"]] },
});
type Key = PermissionKeysOf<typeof authzPermissions> | PermissionKeysOf<typeof docs>;

const ORG = "org-1";
let authz: ReturnType<typeof createAuthz<Key>>;
beforeEach(async () => {
	authz = createAuthz<Key>({
		store: memoryAuthzStore(),
		catalog: mergeCatalogs(authzPermissions, docs),
		systemRoles: [{ key: "admin", name: "Admin", description: "Full access" }],
	});
	await authz.syncSystemRoles();
});

const grant = (entry: string) => {
	const [resource = "", action = "", scope] = entry.split(":");
	return { resource, action, scope: (scope as Scope | undefined) ?? null };
};

let seq = 0;
async function member(input: {
	roleGrants?: string[];
	denies?: string[];
	limit?: string[];
	admin?: boolean;
}): Promise<Principal> {
	const userId = `user-${++seq}`;
	if (input.admin) await authz.grantSystemRole(ORG, userId, "admin");
	if (input.roleGrants?.length) {
		const role = await authz.createRole("test", ORG, {
			key: `role-${seq}`,
			name: "Role",
			grants: input.roleGrants.map(grant),
		});
		await authz.assignRole("test", ORG, userId, role.id);
	}
	for (const entry of input.denies ?? []) {
		await authz.addOverlay("test", ORG, userId, { ...grant(entry), effect: "deny" });
	}
	return {
		userId,
		orgId: ORG,
		roles: [],
		kind: "user",
		claims: {},
		...(input.limit ? { limit: input.limit } : {}),
	};
}

it("never exceeds the role", async () => {
	const p = await member({ roleGrants: ["doc:read:team"], limit: ["doc:read:org", "doc:delete"] });
	expect(await authz.resolveScope(p, "doc:read")).toBe("team");
	expect(await authz.checkPermission(p, "doc:read", "org")).toBe(false);
	expect(await authz.checkPermission(p, "doc:delete")).toBe(false);
});

it("never exceeds the limit", async () => {
	const p = await member({
		roleGrants: ["doc:read:org", "doc:delete:org", "doc:publish"],
		limit: ["doc:read:own"],
	});
	expect(await authz.resolveScope(p, "doc:read")).toBe("own");
	expect(await authz.checkPermission(p, "doc:delete")).toBe(false);
	expect(await authz.checkPermission(p, "doc:publish")).toBe(false);
	expect(await authz.checkPermission({ ...p, limit: ["doc:publish"] }, "doc:publish")).toBe(true);
});

it("allows nothing with an empty limit", async () => {
	const p = await member({ roleGrants: ["doc:read:org"], limit: [] });
	expect(await authz.checkPermission(p, "doc:read")).toBe(false);
});

it("keeps a denial", async () => {
	const p = await member({
		roleGrants: ["doc:read:org"],
		denies: ["doc:read:org"],
		limit: ["doc:read:own"],
	});
	expect(await authz.checkPermission(p, "doc:read")).toBe(false);
});

it("never allows managing access", async () => {
	const p = await member({ admin: true });
	expect(await authz.checkPermission(p, "role:create")).toBe(true);
	expect(await authz.checkPermission({ ...p, limit: ["role:create"] }, "role:create")).toBe(false);
});

it("does not leak into the cached permissions", async () => {
	const p = await member({ roleGrants: ["doc:delete:org"] });
	expect(await authz.checkPermission({ ...p, limit: ["doc:read"] }, "doc:delete")).toBe(false);
	expect(await authz.checkPermission(p, "doc:delete")).toBe(true);
	expect(await authz.checkPermission({ ...p, limit: ["doc:read"] }, "doc:delete")).toBe(false);
});

it("leaves API keys as they are, and limits them when asked", async () => {
	const key = { ...(await member({})), scopes: ["doc:read", "doc:delete"] };
	expect(await authz.checkPermission(key, "doc:read")).toBe(true);
	const limited = { ...key, limit: ["doc:read"] };
	expect(await authz.checkPermission(limited, "doc:read")).toBe(true);
	expect(await authz.checkPermission(limited, "doc:delete")).toBe(false);
});
