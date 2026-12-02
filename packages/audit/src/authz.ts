import type { AuditEntry } from "./audit.ts";
import { SYSTEM_ACTOR } from "./audit.ts";
import { defineAuditActions } from "./catalog.ts";

/** The changes `@tatara/authz` reports through its `onAudit` option. */
export const authzAuditActions = defineAuditActions({
	"authz.role_created": { label: "Role created", target: "role" },
	"authz.role_updated": { label: "Role updated", target: "role" },
	"authz.role_duplicated": { label: "Role duplicated", target: "role" },
	"authz.role_deleted": { label: "Role deleted", target: "role" },
	"authz.member_role_assigned": { label: "Role assigned to a member", target: "user" },
	"authz.member_role_revoked": { label: "Role revoked from a member", target: "user" },
	"authz.overlay_granted": { label: "Permission granted to a member", target: "user" },
	"authz.overlay_revoked": { label: "Permission override removed", target: "user" },
	"authz.member_removed": { label: "Member's access removed", target: "user" },
});

export type AuthzAuditAction = keyof typeof authzAuditActions;

/** What authz passes to `onAudit` (structurally: audit does not depend on authz). */
export interface AuthzChange {
	orgId: string;
	actorId: string;
	targetUserId: string | null;
	changeType: string;
	before?: unknown;
	after?: unknown;
}

function idOf(value: unknown): string | null {
	const id = (value as { id?: unknown } | null | undefined)?.id;
	return typeof id === "string" ? id : null;
}

/** An authz change as an audit entry: `authz.<changeType>`, the member or role as target. */
export function fromAuthzChange(change: AuthzChange): AuditEntry<AuthzAuditAction> {
	const roleId = idOf(change.after) ?? idOf(change.before);
	const target = change.targetUserId
		? { kind: "user", id: change.targetUserId }
		: roleId
			? { kind: "role", id: roleId }
			: null;
	return {
		orgId: change.orgId,
		// authz records "system" for changes nobody made (org hooks, commands)
		actor: change.actorId === "system" ? SYSTEM_ACTOR : { kind: "user", id: change.actorId },
		// authz reports only the change types listed above
		action: `authz.${change.changeType}` as AuthzAuditAction,
		target,
		meta: {
			...(change.before !== undefined && { before: change.before }),
			...(change.after !== undefined && { after: change.after }),
		},
	};
}
