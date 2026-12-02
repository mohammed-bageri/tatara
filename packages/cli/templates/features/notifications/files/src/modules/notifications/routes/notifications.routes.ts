import { notificationRoutes } from "@tatara/notifications/routes";
import type { AppEnv } from "#core/http/context";
import { defineRoutes } from "#core/http/routes";
import { notificationPreferences } from "#modules/notifications/services/preferences";
import { notificationStore } from "#modules/notifications/services/store";
import { readerLanguage, translate } from "#modules/notifications/services/translate";
// tatara:slot imports

/** The caller's inbox, push devices and preferences (`@tatara/notifications/routes`). */
export default defineRoutes({
	app: "api",
	basePath: "/notifications",
	router: notificationRoutes<AppEnv>({
		store: notificationStore,
		preferences: notificationPreferences,
		translate,
		readerLanguage,
		use: [
			// tatara:slot guard
		],
	}),
});
