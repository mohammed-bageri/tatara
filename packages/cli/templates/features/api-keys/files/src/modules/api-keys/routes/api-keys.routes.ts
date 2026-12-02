import { apiKeyRoutes } from "@tatara/auth";
import type { AppEnv } from "#core/http/context";
import { defineRoutes } from "#core/http/routes";
import { apiKeys } from "#modules/api-keys/services/api-keys";
import { authz, requirePermission } from "#modules/authz/services/authz";
// tatara:slot imports

export default defineRoutes({
	app: "api",
	basePath: "/api-keys",
	router: apiKeyRoutes<AppEnv>(apiKeys, {
		// tatara:slot route-options
		read: requirePermission("api_key:read"),
		manage: requirePermission("api_key:manage"),
		orgOf: authz.orgOf,
		// a key never manages keys or access, and gets nothing its creator lacks
		refusedScopes: (principal, scopes) =>
			authz.refusedScopes(principal, scopes, ["api_key:manage"]),
	}),
});
