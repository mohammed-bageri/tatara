import { definePermissions } from "@tatara/authz";

export default definePermissions({
	resources: {
		mcp_connection: {
			manage: { scoped: false },
		},
	},
	roleGrants: {
		admin: [["mcp_connection", "manage"]],
	},
});
