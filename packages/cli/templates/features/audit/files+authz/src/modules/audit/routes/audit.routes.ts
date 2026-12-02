import { auditRoutes } from "@tatara/audit";
import { auditLog } from "#core/audit/index";
import type { AppEnv } from "#core/http/context";
import { defineRoutes } from "#core/http/routes";
import { requirePermission } from "#modules/authz/services/authz";
// tatara:slot imports

// audit_log:read is authz's own permission: built-in roles grant it (admin), custom roles can't
export default defineRoutes({
	app: "api",
	basePath: "/audit",
	router: auditRoutes<AppEnv>(auditLog, {
		guard: requirePermission("audit_log:read"),
		// tatara:slot route-options
	}),
});
