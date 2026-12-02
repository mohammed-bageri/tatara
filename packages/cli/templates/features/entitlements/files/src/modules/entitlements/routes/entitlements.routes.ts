import { entitlementRoutes } from "@tatara/entitlements";
import { entitlements } from "#core/entitlements/index";
import type { AppEnv } from "#core/http/context";
import { defineRoutes } from "#core/http/routes";
// tatara:slot imports

export default defineRoutes({
	app: "api",
	basePath: "/entitlements",
	router: entitlementRoutes<AppEnv>(entitlements, {
		// tatara:slot route-options
	}),
});
