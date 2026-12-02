import { definePermissions } from "@tatara/authz";

export default definePermissions({
	resources: {
		api_key: {
			read: { scoped: false },
			manage: { scoped: false },
		},
	},
	roleGrants: {
		admin: [
			["api_key", "read"],
			["api_key", "manage"],
		],
	},
});
