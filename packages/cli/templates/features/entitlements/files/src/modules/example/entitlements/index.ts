import { defineEntitlements } from "@tatara/entitlements";

/** The example module's features and limits; `tatara sync` merges every module's into the catalog. */
export default defineEntitlements({
	features: {
		premium_greetings: { label: "Premium greetings", description: "GET /api/premium-greetings" },
	},
	limits: {
		greetings_per_day: { label: "Greetings per day", default: null },
	},
});
