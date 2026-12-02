import { createNotificationPreferences } from "@tatara/notifications";
import { notifications } from "#generated/notifications";
import { notificationPreferenceStore } from "#modules/notifications/services/store";

/**
 * Each user's switches per category (`defineNotificationCategory`), quiet hours and digest. No
 * saved row reads as `defaults`; a function there decides per user, e.g. from their profile.
 */
export const notificationPreferences = createNotificationPreferences({
	notifications,
	store: notificationPreferenceStore,
	defaults: { timezone: "UTC", quietHours: null, digest: "off", digestHour: 8 },
});
