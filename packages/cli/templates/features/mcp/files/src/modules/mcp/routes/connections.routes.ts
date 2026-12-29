import { requireAuth } from "@tatara/auth";
import { connectionRoutes } from "@tatara/mcp";
import type { AppEnv } from "#core/http/context";
import { defineRoutes } from "#core/http/routes";
import { connections } from "#modules/mcp/services/mcp";
// tatara:slot imports

export default defineRoutes({
	app: "api",
	basePath: "/connections",
	router: connectionRoutes<AppEnv>(connections, {
		use: [requireAuth()],
		// tatara:slot route-options
	}),
});
