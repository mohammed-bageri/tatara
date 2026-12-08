import { definePermissions } from "./catalog.ts";

/** Authorization's own resources; only built-in roles may grant them. */
export const authzPermissions = definePermissions({
	resources: {
		role: {
			read: { scoped: false },
			create: { scoped: false },
			update: { scoped: false },
			delete: { scoped: false },
		},
		member: {
			read: { scoped: false },
			update: { scoped: false },
			"assign-roles": { scoped: false },
			grant: { scoped: false },
		},
		audit_log: {
			read: { scoped: false },
		},
	},
	roleGrants: {
		admin: [
			["role", "read"],
			["role", "create"],
			["role", "update"],
			["role", "delete"],
			["member", "read"],
			["member", "update"],
			["member", "assign-roles"],
			["member", "grant"],
			["audit_log", "read"],
		],
	},
});
