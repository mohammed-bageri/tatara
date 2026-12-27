import { OrgRequiredError, type Principal } from "@tatara/auth";
import {
	BusinessRuleError,
	ConflictError,
	ForbiddenError,
	NotFoundError,
	UnauthorizedError,
} from "@tatara/http";
import type { Env, MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import {
	createPermissionCache,
	type PermissionCacheOptions,
	type PermissionSharedCache,
} from "./cache.ts";
import { assertGrantValid, type Catalog, InvalidGrantError, META_RESOURCES } from "./catalog.ts";
import {
	type AuditChangeType,
	type OverlayEffect,
	SCOPE_RANK,
	type Scope,
	SYSTEM_ACTOR,
	SYSTEM_ORG_ID,
} from "./constants.ts";
import {
	type AuditCursor,
	type AuditRow,
	type AuthzStore,
	type EffectivePermissions,
	grantKey,
	type PermissionGrant,
	type RoleLabels,
	type RoleRow,
} from "./types.ts";

type Who = Pick<Principal, "userId" | "orgId" | "roles"> & {
	orgRole?: string | null;
	scopes?: string[];
	limit?: string[];
};

// Re-exported for backward compatibility
export { OrgRequiredError };

export interface SystemRole {
	readonly key: string;
	readonly name: string;
	readonly description: string;
	readonly labels?: RoleLabels;
	/**
	 * Who holds it without an assignment: `"members"`, every member of the org the caller acts in;
	 * `"identity"`, anyone whose identity-provider roles include the key (staff, Keycloak roles).
	 * Otherwise only those it's assigned to.
	 */
	readonly heldBy?: "members" | "identity";
}

export interface AuthzOptions {
	store: AuthzStore;
	catalog: Catalog;
	/** built-in roles; every org has them */
	systemRoles: readonly SystemRole[];
	/** how long a resolved permission set is cached in-process (default 30 s) */
	cacheTtlMs?: number;
	/**
	 * Shared cache for permission sets. When provided, uses versioned keys so invalidation on one
	 * process is seen by all others. Without it, each process has its own cache (multi-replica
	 * deployments may see up to `cacheTtlMs` of stale permissions after a revocation).
	 */
	sharedCache?: PermissionSharedCache;
	/**
	 * TTL for the local in-memory layer when `sharedCache` is set (default 1 s). Ignored without
	 * a shared cache.
	 */
	localCacheTtlMs?: number;
	/** after every cache invalidation, e.g. to drop a revoked member's realtime connections */
	onInvalidate?: PermissionCacheOptions["onInvalidate"];
	/** a shared-cache failure; checks read the store instead, so log it */
	onCacheError?: PermissionCacheOptions["onError"];
	/**
	 * Single-tenant apps: the one org every check runs in. Without it, a check with no org is a
	 * 400 ORG_REQUIRED; nothing falls back to a default org.
	 */
	singleTenant?: string;
	/**
	 * Whether a user may hold roles or overlays in an org at all, checked by `setMemberRoles`,
	 * `addRolesToMembers` and `addOverlay`: return a reason to refuse (e.g. "Not a member").
	 */
	canHoldRoles?: (orgId: string, userId: string) => Promise<string | null> | string | null;
	/**
	 * The org's members, for `listUsersWithPermission` when a built-in role held by every member
	 * (`heldBy: "members"`) grants the permission; authz has no member list of its own.
	 */
	listMembers?: (orgId: string, executor?: unknown) => Promise<string[]>;
	/**
	 * After each change is written to authz's own log, e.g. to copy it into the app's audit log
	 * (`fromAuthzChange` in `@tatara/audit`). A rejection fails the call that made the change.
	 */
	onAudit?: (change: AuthzAuditChange) => Promise<void> | void;
}

/** One authorization change, as `onAudit` receives it. */
export type AuthzAuditChange = Omit<AuditRow, "id" | "at">;

export interface RoleInput {
	key: string;
	name: string;
	description?: string | null;
	labels?: RoleLabels;
	grants: { resource: string; action: string; scope?: string | null }[];
}

export interface OverlayInput {
	resource: string;
	action: string;
	scope?: Scope | null;
	effect: OverlayEffect;
	reason?: string | null;
	expiresAt?: Date | null;
}

/** The org a principal acts in; 400 ORG_REQUIRED when it acts in none. */
export function orgOf(principal: Pick<Principal, "orgId">): string {
	if (!principal.orgId) throw new OrgRequiredError();
	return principal.orgId;
}

const narrower = (a: Scope | null, b: Scope | null): Scope | null =>
	a === null || b === null ? null : SCOPE_RANK[a] < SCOPE_RANK[b] ? a : b;

/** Pure check against a resolved set: deny wins; scoped checks honour org > team > own. */
export function allows(
	permissions: EffectivePermissions,
	resource: string,
	action: string,
	scope?: Scope,
): boolean {
	if (permissions.denies.has(`${resource}:${action}:${scope ?? "*"}`)) return false;
	if (scope && permissions.denies.has(`${resource}:${action}:*`)) return false;
	// a denied grant can never satisfy a check, even a narrower one
	const live = permissions.grants.filter(
		(g) =>
			!permissions.denies.has(grantKey(g)) &&
			!permissions.denies.has(`${g.resource}:${g.action}:*`),
	);
	if (!scope) {
		return live.some((g) => g.resource === resource && g.action === action);
	}
	const required = SCOPE_RANK[scope];
	return live.some(
		(g) =>
			g.resource === resource &&
			g.action === action &&
			g.scope !== null &&
			SCOPE_RANK[g.scope] >= required,
	);
}

/**
 * Authorization for one app: its store, permission catalog and built-in roles.
 * `K` is the app's generated `PermissionKey`, so `requirePermission` only takes known keys.
 */
export function createAuthz<K extends string = string>(options: AuthzOptions) {
	const { store, catalog, systemRoles } = options;
	const systemRoleKeys: ReadonlySet<string> = new Set(systemRoles.map((r) => r.key));
	for (const role of Object.keys(catalog.roleGrants)) {
		if (!systemRoleKeys.has(role))
			throw new Error(`Permission files grant to "${role}", which is not a built-in role`);
	}
	const cache = createPermissionCache(options.cacheTtlMs ?? 30_000, {
		sharedCache: options.sharedCache,
		localTtlMs: options.localCacheTtlMs,
		onInvalidate: options.onInvalidate,
		onError: options.onCacheError,
	});
	const orgFor = (principal: Pick<Principal, "orgId">): string =>
		principal.orgId ?? options.singleTenant ?? orgOf(principal);

	const byMembers = systemRoles.filter((r) => r.heldBy === "members").map((r) => r.key);
	const byIdentity: ReadonlySet<string> = new Set(
		systemRoles.filter((r) => r.heldBy === "identity").map((r) => r.key),
	);
	/**
	 * Built-in roles held without an assignment (`SystemRole.heldBy`). better-auth's member role
	 * only says the caller is a member (`orgRole` set): its value grants nothing.
	 */
	const impliedRoles = (principal: Who) => [
		...new Set([
			...principal.roles.map((role) => role.trim()).filter((role) => byIdentity.has(role)),
			...(principal.orgRole != null ? byMembers : []),
		]),
	];

	/**
	 * Effective permissions = grants of the member's roles (assigned in the org, plus built-in
	 * roles implied by the identity provider) + active grant overlays − active deny overlays,
	 * narrowed to the principal's `limit`.
	 */
	async function effectivePermissions(principal: Who): Promise<EffectivePermissions> {
		const held = await heldPermissions(principal);
		if (!principal.limit) return held;
		const limit = scopeGrants(principal.limit);
		// denied grants go first: narrowing one would give it a key its denial no longer matches
		const live = held.grants.filter(
			(g) => !held.denies.has(grantKey(g)) && !held.denies.has(`${g.resource}:${g.action}:*`),
		);
		const grants = live.flatMap((g) =>
			limit
				.filter((l) => l.resource === g.resource && l.action === g.action)
				.map((l) => ({ ...g, scope: narrower(g.scope, l.scope) })),
		);
		return { ...held, grants };
	}

	async function heldPermissions(principal: Who): Promise<EffectivePermissions> {
		const orgId = orgFor(principal);
		// a credential limited to scopes (an API key) holds exactly those, never roles or overlays
		if (principal.scopes)
			return { grants: scopeGrants(principal.scopes), denies: new Set(), roles: [] };
		const implied = impliedRoles(principal);
		const cached = await cache.get(orgId, principal.userId, implied);
		if (cached.value) return cached.value;

		const [{ roles, grants }, overlays] = await Promise.all([
			store.roleGrants(orgId, principal.userId, implied),
			store.activeOverlays(orgId, principal.userId, new Date()),
		]);
		const all: PermissionGrant[] = [...grants];
		const denies = new Set<string>();
		for (const overlay of overlays) {
			const grant = { resource: overlay.resource, action: overlay.action, scope: overlay.scope };
			if (overlay.effect === "deny") denies.add(grantKey(grant));
			else all.push(grant);
		}
		const value = { grants: all, denies, roles };
		// Use the version from the cache check to avoid a race condition where a revoke lands
		// between the get() and set(), caching pre-revoke permissions under the post-revoke key
		await cache.set(orgId, principal.userId, implied, value, cached.version);
		return value;
	}

	/** "resource:action[:scope]" → grants; unknown and meta permissions grant nothing. */
	function scopeGrants(scopes: readonly string[]): PermissionGrant[] {
		const grants: PermissionGrant[] = [];
		for (const entry of scopes) {
			const [resource = "", action = "", scope] = entry.split(":");
			const spec = catalog.resources[resource]?.[action];
			if (!spec || META_RESOURCES.has(resource)) continue;
			if (!spec.scoped) grants.push({ resource, action, scope: null });
			else if (scope === undefined || scope in SCOPE_RANK)
				grants.push({ resource, action, scope: (scope as Scope | undefined) ?? "org" });
		}
		return grants;
	}

	/**
	 * The scopes `principal` may not put on an API key: unknown permissions, authorization's own,
	 * `except` (e.g. managing keys), and any the principal doesn't hold at that scope itself.
	 */
	async function refusedScopes(
		principal: Who,
		scopes: readonly string[],
		except: readonly string[] = [],
	): Promise<string[]> {
		const refused: string[] = [];
		for (const entry of scopes) {
			const [resource = "", action = "", scope, ...rest] = entry.split(":");
			const spec = catalog.resources[resource]?.[action];
			const badScope = scope !== undefined && (!spec?.scoped || !(scope in SCOPE_RANK));
			if (
				!spec ||
				rest.length > 0 ||
				badScope ||
				META_RESOURCES.has(resource) ||
				except.includes(`${resource}:${action}`) ||
				!(await checkPermission(
					principal,
					`${resource}:${action}` as K,
					spec.scoped ? ((scope as Scope | undefined) ?? "org") : undefined,
				))
			)
				refused.push(entry);
		}
		return refused;
	}

	async function checkPermission(principal: Who, permission: K, scope?: Scope): Promise<boolean> {
		const [resource = "", action = ""] = permission.split(":");
		return allows(await effectivePermissions(principal), resource, action, scope);
	}

	/**
	 * The widest scope the principal holds for a scoped action. Middleware proves the caller
	 * may act at some scope; services use this to decide which rows to return.
	 */
	async function resolveScope(principal: Who, permission: K): Promise<Scope | null> {
		const [resource = "", action = ""] = permission.split(":");
		const permissions = await effectivePermissions(principal);
		let best: Scope | null = null;
		for (const g of permissions.grants) {
			if (g.resource !== resource || g.action !== action || g.scope === null) continue;
			if (permissions.denies.has(grantKey(g))) continue;
			if (!best || SCOPE_RANK[g.scope] > SCOPE_RANK[best]) best = g.scope;
		}
		return best;
	}

	/**
	 * 401 without a principal, 403 unless it holds `resource:action` (at `scope` or wider).
	 * Pair with `security: [{ bearerAuth: ["resource:action"] }]` so the route documents it.
	 */
	function requirePermission(permission: K, scope?: Scope): MiddlewareHandler<Env> {
		const handler = createMiddleware<{ Variables: { principal: Principal | null } }>(
			async (c, next) => {
				const principal = c.get("principal");
				if (!principal) throw new UnauthorizedError();
				if (!(await checkPermission(principal, permission, scope))) {
					const missing = `${permission}${scope ? `:${scope}` : ""}`;
					// a code of its own, with what was missing, so clients can explain it
					throw new ForbiddenError(`Missing permission ${missing}`, {
						code: "PERMISSION_DENIED",
						details: { permission: missing },
					});
				}
				await next();
			},
		);
		// typed as adding nothing to the env, so routes keep the app's context types
		return handler as unknown as MiddlewareHandler<Env>;
	}

	/** Validates grants against the catalog; custom roles and overlays may not grant meta resources. */
	function validateGrants(
		grants: { resource: string; action: string; scope?: string | null }[],
		opts: { allowMeta: boolean },
	): PermissionGrant[] {
		return grants.map((grant) => {
			try {
				assertGrantValid(catalog, grant);
			} catch (error) {
				if (error instanceof InvalidGrantError) {
					throw new BusinessRuleError("INVALID_GRANT", error.message);
				}
				throw error;
			}
			if (!opts.allowMeta && META_RESOURCES.has(grant.resource)) {
				throw new BusinessRuleError(
					"META_GRANT_FORBIDDEN",
					`${grant.resource}:${grant.action} can only be granted by built-in roles`,
				);
			}
			return {
				resource: grant.resource,
				action: grant.action,
				scope: (grant.scope as Scope) ?? null,
			};
		});
	}

	async function audit(input: {
		orgId: string;
		actorId: string;
		targetUserId?: string | null;
		changeType: AuditChangeType;
		before?: unknown;
		after?: unknown;
	}): Promise<void> {
		const change: AuthzAuditChange = {
			orgId: input.orgId,
			actorId: input.actorId,
			targetUserId: input.targetUserId ?? null,
			changeType: input.changeType,
			before: input.before,
			after: input.after,
		};
		await store.writeAudit(change);
		await options.onAudit?.(change);
	}

	/** Newest first; pass the last entry of a page as `before` for the next one. */
	function listAudit(orgId: string, limit = 50, before?: AuditCursor) {
		return store.listAudit(orgId, limit, before);
	}

	function listRoles(orgId: string): Promise<RoleRow[]> {
		return store.listRoles(orgId);
	}

	async function customRole(orgId: string, roleId: string): Promise<RoleRow> {
		const role = await store.findRole(orgId, roleId);
		if (!role) throw new NotFoundError("Role not found");
		if (role.isSystem)
			throw new BusinessRuleError("SYSTEM_ROLE_IMMUTABLE", "Built-in roles cannot be changed");
		return role;
	}

	async function createRole(actorId: string, orgId: string, input: RoleInput): Promise<RoleRow> {
		if (systemRoleKeys.has(input.key)) {
			throw new ConflictError(`"${input.key}" is a built-in role key`);
		}
		if (await store.findRoleByKey(orgId, input.key))
			throw new ConflictError(`Role "${input.key}" exists`);
		const grants = validateGrants(input.grants, { allowMeta: false });
		const id = await store.createRole({
			orgId,
			key: input.key,
			name: input.name,
			description: input.description ?? null,
			...(input.labels ? { labels: input.labels } : {}),
			isSystem: false,
			grants,
		});
		const role = await store.findRole(orgId, id);
		if (!role) throw new NotFoundError("Role not found");
		await audit({ orgId, actorId, changeType: "role_created", after: role });
		return role;
	}

	async function updateRole(
		actorId: string,
		orgId: string,
		roleId: string,
		input: Partial<Omit<RoleInput, "key">>,
	): Promise<RoleRow> {
		const before = await customRole(orgId, roleId);
		await store.updateRole(roleId, {
			...(input.name === undefined ? {} : { name: input.name }),
			...(input.description === undefined ? {} : { description: input.description }),
			...(input.labels === undefined ? {} : { labels: input.labels }),
			...(input.grants ? { grants: validateGrants(input.grants, { allowMeta: false }) } : {}),
		});
		await cache.invalidateAll();
		const after = await customRole(orgId, roleId);
		await audit({ orgId, actorId, changeType: "role_updated", before, after });
		return after;
	}

	async function deleteRole(actorId: string, orgId: string, roleId: string): Promise<void> {
		const role = await customRole(orgId, roleId);
		if (role.memberCount > 0) {
			throw new ConflictError(`Role "${role.key}" is assigned to ${role.memberCount} member(s)`);
		}
		await store.deleteRole(roleId);
		await cache.invalidateAll();
		await audit({ orgId, actorId, changeType: "role_deleted", before: role });
	}

	async function getMember(orgId: string, userId: string) {
		const [roles, overlays] = await Promise.all([
			store.memberRoles(orgId, userId),
			store.listOverlays(orgId, userId),
		]);
		return { userId, orgId, roles, overlays };
	}

	async function assignRole(actorId: string | null, orgId: string, userId: string, roleId: string) {
		const role = await store.findRole(orgId, roleId);
		if (!role) throw new NotFoundError("Role not found");
		await refuseUnfitHolder(orgId, userId);
		const added = await store.assignRole(orgId, userId, roleId, actorId);
		await cache.invalidateMember(userId, orgId);
		if (added) {
			await audit({
				orgId,
				actorId: actorId ?? SYSTEM_ACTOR,
				targetUserId: userId,
				changeType: "member_role_assigned",
				after: { roleId, key: role.key },
			});
		}
		return added;
	}

	/** Gives a member a built-in role by key (e.g. "admin" to an org's creator); false if they had it. */
	async function grantSystemRole(
		orgId: string,
		userId: string,
		key: string,
		actorId: string | null = null,
	): Promise<boolean> {
		// built-in roles live in code; a database that hasn't synced them yet gets them now (another
		// request syncing at the same moment may win the insert: then the role is there)
		const find = () => store.findRoleByKey(SYSTEM_ORG_ID, key);
		let role = await find();
		if (!role && systemRoleKeys.has(key)) {
			await syncSystemRoles().catch(() => undefined);
			role = await find();
		}
		if (!role) throw new Error(`No built-in role "${key}" in system-roles`);
		return assignRole(actorId, orgId, userId, role.id);
	}

	async function revokeRole(actorId: string, orgId: string, userId: string, roleId: string) {
		const removed = await store.revokeRole(orgId, userId, roleId);
		if (!removed) throw new NotFoundError("Role assignment not found");
		await cache.invalidateMember(userId, orgId);
		await audit({
			orgId,
			actorId,
			targetUserId: userId,
			changeType: "member_role_revoked",
			before: { roleId },
		});
	}

	/** Removes all of a user's access in an org; called when they stop being a member. */
	async function removeMemberAccess(orgId: string, userId: string, actorId = SYSTEM_ACTOR) {
		const removed = await store.removeMember(orgId, userId);
		await cache.invalidateMember(userId, orgId);
		if (removed.roles + removed.overlays > 0) {
			await audit({
				orgId,
				actorId,
				targetUserId: userId,
				changeType: "member_removed",
				before: removed,
			});
		}
		return removed;
	}

	/** Per-user grant or deny, optionally expiring. Deny always wins over any grant. */
	async function addOverlay(
		actorId: string | null,
		orgId: string,
		userId: string,
		input: OverlayInput,
	) {
		const [grant] = validateGrants([input], { allowMeta: input.effect === "deny" });
		if (!grant) throw new NotFoundError("Permission not found");
		await refuseUnfitHolder(orgId, userId);
		const id = await store.addOverlay({
			orgId,
			userId,
			...grant,
			effect: input.effect,
			grantedBy: actorId,
			reason: input.reason ?? null,
			expiresAt: input.expiresAt ?? null,
		});
		await cache.invalidateMember(userId, orgId);
		await audit({
			orgId,
			actorId: actorId ?? SYSTEM_ACTOR,
			targetUserId: userId,
			changeType: "overlay_granted",
			after: { id, ...grant, effect: input.effect },
		});
		return id;
	}

	async function removeOverlay(actorId: string, orgId: string, userId: string, overlayId: string) {
		const removed = await store.removeOverlay(orgId, userId, overlayId);
		if (!removed) throw new NotFoundError("Overlay not found");
		await cache.invalidateMember(userId, orgId);
		await audit({
			orgId,
			actorId,
			targetUserId: userId,
			changeType: "overlay_revoked",
			before: removed,
		});
	}

	/** Refuses a role id that is neither built-in nor this org's own. */
	async function rolesInOrg(orgId: string, roleIds: string[]): Promise<RoleRow[]> {
		const roles = await Promise.all(roleIds.map((id) => store.findRole(orgId, id)));
		if (roles.some((r) => r === null))
			throw new ForbiddenError("One or more roles are unknown or belong to another organization");
		return roles as RoleRow[];
	}

	async function refuseUnfitHolder(orgId: string, userId: string) {
		const reason = await options.canHoldRoles?.(orgId, userId);
		if (reason) throw new ForbiddenError(reason);
	}

	/**
	 * Replaces a member's assigned roles with `roleIds`, writing (and auditing) only the
	 * difference, in one step. Returns the member as `getMember` does.
	 */
	async function setMemberRoles(actorId: string, orgId: string, userId: string, roleIds: string[]) {
		const wanted = [...new Set(roleIds)];
		await refuseUnfitHolder(orgId, userId);
		await rolesInOrg(orgId, wanted);
		const current = (await store.memberRoles(orgId, userId)).map((r) => r.id);
		const add = wanted.filter((id) => !current.includes(id));
		const remove = current.filter((id) => !wanted.includes(id));
		if (add.length || remove.length) {
			await store.replaceMemberRoles(orgId, userId, add, remove, actorId);
			await cache.invalidateMember(userId, orgId);
			await audit({
				orgId,
				actorId,
				targetUserId: userId,
				changeType: add.length ? "member_role_assigned" : "member_role_revoked",
				before: { roleIds: current },
				after: { roleIds: wanted },
			});
		}
		return getMember(orgId, userId);
	}

	/**
	 * Adds roles to many members; one that cannot take them is skipped with the reason. With the
	 * store's batch methods, the members are read and written in one step each.
	 */
	async function addRolesToMembers(
		actorId: string,
		orgId: string,
		userIds: string[],
		roleIds: string[],
	): Promise<{ updated: number; skipped: { userId: string; reason: string }[] }> {
		const result = { updated: 0, skipped: [] as { userId: string; reason: string }[] };
		const roles = [...new Set(roleIds)];
		if (roles.length === 0 || userIds.length === 0) return result;
		// a bad role id fails the whole batch, before anyone changes
		await rolesInOrg(orgId, roles);
		const skip = (userId: string, error: unknown) =>
			result.skipped.push({ userId, reason: error instanceof Error ? error.message : "unknown" });
		const one = async (userId: string) => {
			try {
				const current = (await store.memberRoles(orgId, userId)).map((r) => r.id);
				await setMemberRoles(actorId, orgId, userId, [...current, ...roles]);
				result.updated++;
			} catch (error) {
				skip(userId, error);
			}
		};
		const users = [...new Set(userIds)];
		if (!store.memberRoleIds || !store.addMemberRoles) {
			for (const userId of users) await one(userId);
			return result;
		}

		const fit: string[] = [];
		for (const userId of users) {
			try {
				await refuseUnfitHolder(orgId, userId);
				fit.push(userId);
			} catch (error) {
				skip(userId, error);
			}
		}
		const held = await store.memberRoleIds(orgId, fit);
		const changes = fit
			.map((userId) => {
				const current = held.get(userId) ?? [];
				return { userId, current, add: roles.filter((id) => !current.includes(id)) };
			})
			.filter((change) => change.add.length > 0);
		try {
			await store.addMemberRoles(
				orgId,
				changes.map(({ userId, add }) => ({ userId, roleIds: add })),
				actorId,
			);
		} catch {
			// nothing was written: member by member, so one bad member is skipped with its reason
			for (const userId of fit) await one(userId);
			return result;
		}
		result.updated += fit.length;
		for (const { userId } of changes) await cache.invalidateMember(userId, orgId);
		const entries = changes.map(({ userId, current }) => ({
			orgId,
			actorId,
			targetUserId: userId,
			changeType: "member_role_assigned" as const,
			before: { roleIds: current },
			after: { roleIds: [...new Set([...current, ...roles])] },
		}));
		if (store.writeAudits) {
			if (entries.length > 0) await store.writeAudits(entries);
		} else for (const entry of entries) await store.writeAudit(entry);
		return result;
	}

	/** A custom copy of a role (built-in or custom) under a new key. */
	async function duplicateRole(
		actorId: string,
		orgId: string,
		roleId: string,
		input: Omit<RoleInput, "grants">,
	): Promise<RoleRow> {
		const [source] = await rolesInOrg(orgId, [roleId]);
		if (!source) throw new NotFoundError("Role not found");
		const role = await createRole(actorId, orgId, {
			...input,
			// meta resources are never custom grants, even when a built-in role holds them
			grants: source.grants.filter((g) => !META_RESOURCES.has(g.resource)),
		});
		await audit({
			orgId,
			actorId,
			changeType: "role_duplicated",
			before: { roleId: source.id, key: source.key },
			after: { roleId: role.id, key: role.key },
		});
		return role;
	}

	/**
	 * Every user for whom `checkPermission` would pass in the org, read from the store at decision
	 * time (no cache). `executor` is the caller's transaction, so it sees its own writes. Roles
	 * held through the identity provider (`heldBy: "identity"`) cannot be listed.
	 */
	async function listUsersWithPermission(
		orgId: string,
		permission: K,
		scope?: Scope,
		listOptions: { executor?: unknown } = {},
	): Promise<string[]> {
		const [resource = "", action = ""] = permission.split(":");
		const now = new Date();
		const holders = await store.permissionHolders(
			orgId,
			resource,
			action,
			now,
			listOptions.executor,
		);
		const grantsBy = (keys: Iterable<string>) =>
			[...keys].flatMap((key) =>
				(catalog.roleGrants[key] ?? [])
					.filter(([r, a]) => r === resource && a === action)
					.map(([, , s]) => ({ resource, action, scope: s ?? null })),
			);
		if (grantsBy(byIdentity).length > 0 && grantsBy(byMembers).length === 0)
			throw new Error(
				`${permission} is held through identity-provider roles, which cannot be listed`,
			);
		const implied = grantsBy(byMembers);
		const perUser = new Map<string, EffectivePermissions>();
		const of = (userId: string) => {
			let eff = perUser.get(userId);
			if (!eff) {
				eff = { grants: [], denies: new Set(), roles: [] };
				perUser.set(userId, eff);
			}
			return eff;
		};
		if (implied.length > 0) {
			if (!options.listMembers)
				throw new Error(
					`${permission} is granted to every member: createAuthz needs listMembers to list them`,
				);
			for (const userId of await options.listMembers(orgId, listOptions.executor))
				of(userId).grants.push(...implied);
		}
		for (const a of holders.assignments)
			of(a.userId).grants.push({ resource, action, scope: a.scope });
		for (const o of holders.overlays) {
			const grant = { resource, action, scope: o.scope };
			if (o.effect === "deny") of(o.userId).denies.add(grantKey(grant));
			else of(o.userId).grants.push(grant);
		}
		return [...perUser.entries()]
			.filter(([, eff]) => allows(eff, resource, action, scope))
			.map(([userId]) => userId);
	}

	/**
	 * Creates or updates every built-in role so its grants match the code, and deletes the
	 * built-in roles the code no longer has. One still held by a member is kept (in `kept`):
	 * deleting it would silently take that access away; reassign its holders first. Idempotent.
	 */
	async function syncSystemRoles(): Promise<{
		created: string[];
		updated: string[];
		deleted: string[];
		kept: string[];
	}> {
		const created: string[] = [];
		const updated: string[] = [];
		const deleted: string[] = [];
		const kept: string[] = [];
		for (const meta of systemRoles) {
			const grants = validateGrants(
				(catalog.roleGrants[meta.key] ?? []).map(([resource, action, scope]) => ({
					resource,
					action,
					scope,
				})),
				{ allowMeta: true },
			);
			const existing = await store.findRoleByKey(SYSTEM_ORG_ID, meta.key);
			if (!existing) {
				await store.createRole({
					orgId: SYSTEM_ORG_ID,
					key: meta.key,
					name: meta.name,
					description: meta.description,
					...(meta.labels ? { labels: meta.labels } : {}),
					isSystem: true,
					grants,
				});
				created.push(meta.key);
				continue;
			}
			const want = new Set(grants.map(grantKey));
			const have = new Set(existing.grants.map(grantKey));
			const same = want.size === have.size && [...want].every((k) => have.has(k));
			const relabel = meta.labels !== undefined && !sameLabels(existing.labels, meta.labels);
			if (
				!same ||
				relabel ||
				existing.name !== meta.name ||
				existing.description !== meta.description
			) {
				await store.updateRole(existing.id, {
					name: meta.name,
					description: meta.description,
					...(meta.labels ? { labels: meta.labels } : {}),
					grants,
				});
				updated.push(meta.key);
			}
		}
		for (const stale of await store.listRoles(SYSTEM_ORG_ID)) {
			if (!stale.isSystem || systemRoleKeys.has(stale.key)) continue;
			if ((await store.roleAssignmentCount(stale.id)) > 0) {
				kept.push(stale.key);
				continue;
			}
			await store.deleteRole(stale.id);
			deleted.push(stale.key);
		}
		if (created.length || updated.length || deleted.length) await cache.invalidateAll();
		return { created, updated, deleted, kept };
	}

	return {
		store,
		catalog,
		systemRoleKeys,
		orgOf: orgFor,
		effectivePermissions,
		checkPermission,
		refusedScopes,
		resolveScope,
		requirePermission,
		validateGrants,
		listAudit,
		listRoles,
		createRole,
		updateRole,
		deleteRole,
		getMember,
		setMemberRoles,
		addRolesToMembers,
		duplicateRole,
		listUsersWithPermission,
		assignRole,
		grantSystemRole,
		revokeRole,
		removeMemberAccess,
		addOverlay,
		removeOverlay,
		syncSystemRoles,
		invalidateMember: cache.invalidateMember,
		invalidateAll: cache.invalidateAll,
	};
}

export type Authz<K extends string = string> = ReturnType<typeof createAuthz<K>>;

/**
 * Hooks for better-auth's organization plugin, so authz rows go with the membership; spread them
 * into the app's own `organization({ organizationHooks })`.
 * @deprecated use `authzPlugin` from `@tatara/authz/better-auth`, which also keeps member roles
 * to owner and member
 */
export function authzOrganizationHooks(
	authz: Pick<Authz, "removeMemberAccess" | "grantSystemRole">,
	options: {
		/** the built-in role whoever creates an org gets (e.g. "admin"); false gives none */
		creatorRole?: string | false;
	} = {},
) {
	const creatorRole = options.creatorRole ?? "admin";
	return {
		...(creatorRole
			? {
					afterCreateOrganization: async ({
						organization,
						member,
					}: {
						organization: { id: string };
						member: { userId: string };
					}) => {
						// self-assigned, so the audit log shows who it was
						await authz.grantSystemRole(organization.id, member.userId, creatorRole, member.userId);
					},
				}
			: {}),
		// authz rows outlive better-auth's member row; without this, re-adding restores old roles
		afterRemoveMember: async ({
			member,
		}: {
			member: { organizationId: string; userId: string };
		}) => {
			await authz.removeMemberAccess(member.organizationId, member.userId);
		},
	};
}

function sameLabels(a: RoleLabels, b: RoleLabels): boolean {
	const locales = new Set([...Object.keys(a), ...Object.keys(b)]);
	return [...locales].every(
		(l) => a[l]?.name === b[l]?.name && (a[l]?.description ?? null) === (b[l]?.description ?? null),
	);
}
