import { defineNotificationCategory } from "@tatara/notifications";

/** What users switch on and off for the example's notifications (GET /api/notifications/preferences). */
export const accountCategory = defineNotificationCategory({
	name: "account",
	description: "News about your account",
	channels: ["in-app", "push"],
});
