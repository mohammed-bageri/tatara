import type { Codemod } from "../codemods.ts";

const ROUTES = "src/modules/notifications/routes/notifications.routes.ts";
const PREFERENCES = "src/modules/notifications/services/preferences.ts";

const SETUP =
	"Preferences (categories, quiet hours, digests) need services/preferences.ts (createNotificationPreferences), the notification_preferences and deferred_notifications tables with a preference store in services/store.ts, `preferences` and `release` in the notifier, consumers/digest.ts and schedules/release.ts: generate a new app with notifications to copy them, then pass `preferences: notificationPreferences` to notificationRoutes.";

/** The inbox routes moved into `notificationRoutes` from `@tatara/notifications/routes`. */
export const notificationRoutesFactory: Codemod = {
	version: "0.25.0",
	id: "notification-routes",
	description: "The notifications routes come from @tatara/notifications' router factory",
	async run(ctx) {
		if (!(ctx.project.config.addons as string[]).includes("notifications")) return;
		const text = await ctx.read(ROUTES).catch(() => undefined);
		if (text === undefined || text.includes("notificationRoutes")) return;
		if (!(await ctx.baseline.isUnchanged(ROUTES, text))) {
			ctx.report.notes.push(
				`${ROUTES} is customised, so it was kept. The inbox and push-token routes now ship as \`notificationRoutes<AppEnv>({ store, translate, readerLanguage, use })\` from @tatara/notifications/routes (\`use: [requireOrg()]\` with organizations). Mount it with defineRoutes and keep only your own routes here. ${SETUP}`,
			);
			return;
		}
		const current = await ctx.renderCurrent(ROUTES);
		if (current === undefined) return;
		if ((await ctx.read(PREFERENCES).catch(() => undefined)) !== undefined) {
			await ctx.write(ROUTES, current);
			return;
		}
		// the app has no preferences service yet: wire the inbox only
		await ctx.write(
			ROUTES,
			current
				.split("\n")
				.filter((line) => !line.includes("notificationPreferences"))
				.join("\n"),
		);
		ctx.report.notes.push(`${ROUTES} now mounts notificationRoutes. ${SETUP}`);
	},
};
