import { entitlementAdminRoutes } from "@tatara/entitlements";
import { entitlements } from "#core/entitlements/index";
import type { AppEnv } from "#core/http/context";
import { defineRoutes } from "#core/http/routes";

// the admin app already requires staff on every /api route
export default defineRoutes({
	app: "admin",
	basePath: "/entitlements",
	router: entitlementAdminRoutes<AppEnv>(entitlements),
});
