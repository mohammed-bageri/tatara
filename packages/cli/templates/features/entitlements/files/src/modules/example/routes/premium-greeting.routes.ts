import { createRoute } from "@hono/zod-openapi";
import { currentPrincipal } from "@tatara/auth";
import { errorResponses, jsonContent, success, successSchema } from "@tatara/http";
import { requireFeature } from "#core/entitlements/index";
import { createRouter, defineRoutes } from "#core/http/routes";
import { greet } from "#modules/example/services/greeting.service";
import { greetingSchema } from "#modules/example/validators/greeting.validators";
// tatara:slot imports

const router = createRouter();

router.openapi(
	createRoute({
		method: "get",
		path: "/",
		tags: ["Example"],
		summary: "A greeting for orgs whose plan includes premium_greetings",
		middleware: [
			// tatara:slot middleware
			requireFeature("premium_greetings"),
		] as const,
		security: [{ bearerAuth: [] }],
		responses: {
			200: jsonContent(successSchema(greetingSchema), "A greeting"),
			...errorResponses(400, 401, 403),
		},
	}),
	(c) => c.json(success(greet(`premium ${currentPrincipal(c).userId}`)), 200),
);

export default defineRoutes({ app: "api", basePath: "/premium-greetings", router });
