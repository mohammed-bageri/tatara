/** Per-user notification preferences: channel switches per category, quiet hours and digests. */
import {
	CHANNELS,
	type Channel,
	type NotificationCategory,
	type NotificationDefinition,
	type Urgency,
} from "./define.ts";
import type {
	DigestFrequency,
	NotificationPreferenceStore,
	NotificationPreferences,
} from "./store.ts";

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timezone: string): Intl.DateTimeFormat {
	let found = formatters.get(timezone);
	if (!found) {
		found = new Intl.DateTimeFormat("en-US", {
			timeZone: timezone,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			hourCycle: "h23",
		});
		formatters.set(timezone, found);
	}
	return found;
}

/** True for a timezone `Intl` knows, e.g. "Europe/Berlin". */
export function isTimezone(timezone: string): boolean {
	try {
		formatter(timezone);
		return true;
	} catch {
		return false;
	}
}

/** The clock in `timezone` at `now`: the local date as a UTC day, and minutes past midnight. */
function wallClock(now: Date, timezone: string): { day: number; minutes: number } {
	const parts: Record<string, number> = {};
	for (const part of formatter(timezone).formatToParts(now)) parts[part.type] = Number(part.value);
	return {
		day: Date.UTC(parts.year ?? 1970, (parts.month ?? 1) - 1, parts.day ?? 1),
		minutes: (parts.hour ?? 0) * 60 + (parts.minute ?? 0),
	};
}

const DAY = 24 * 60 * 60 * 1000;

/** The instant the clock in `timezone` shows `minutes` past midnight on local `day` (DST-safe). */
function instant(day: number, minutes: number, timezone: string): Date {
	const naive = day + minutes * 60_000;
	const offset = (at: number) => {
		const clock = wallClock(new Date(at), timezone);
		return clock.day + clock.minutes * 60_000 - Math.floor(at / 60_000) * 60_000;
	};
	const guess = naive - offset(naive);
	return new Date(naive - offset(guess));
}

const minutesOf = (hhmm: string) => {
	const [h = "0", m = "0"] = hhmm.split(":");
	return Number(h) * 60 + Number(m);
};

/** The next instant after `now` the clock in `timezone` shows `minutes` past midnight. */
function nextAt(now: Date, minutes: number, timezone: string): Date {
	const clock = wallClock(now, timezone);
	const today = instant(clock.day, minutes, timezone);
	return today > now ? today : instant(clock.day + DAY, minutes, timezone);
}

/** True when `now` is in [start, end) on the clock in `timezone`; `start === end` is never quiet. */
export function inQuietHours(
	now: Date,
	quiet: { start: string; end: string },
	timezone: string,
): boolean {
	const at = wallClock(now, timezone).minutes;
	const from = minutesOf(quiet.start);
	const to = minutesOf(quiet.end);
	if (from === to) return false;
	return from < to ? at >= from && at < to : at >= from || at < to;
}

/** When the next digest of this frequency goes out after `now`. */
export function nextDigestAt(now: Date, preferences: NotificationPreferences): Date {
	if (preferences.digest === "hourly")
		return new Date((Math.floor(now.getTime() / 3600_000) + 1) * 3600_000);
	return nextAt(now, preferences.digestHour * 60, preferences.timezone);
}

/** `at`, or the end of the quiet hours it falls in. */
function afterQuietHours(at: Date, preferences: NotificationPreferences): Date {
	const quiet = preferences.quietHours;
	if (!quiet || !inQuietHours(at, quiet, preferences.timezone)) return at;
	return nextAt(at, minutesOf(quiet.end), preferences.timezone);
}

export type Decision =
	| { action: "send" }
	| { action: "skip" }
	| { action: "defer"; until: Date; digest: boolean };

/** What a user sees and changes: every category with each of its channels on or off. */
export interface PreferencesView {
	categories: {
		name: string;
		description: string;
		required: boolean;
		channels: Partial<Record<Channel, boolean>>;
	}[];
	quietHours: { start: string; end: string } | null;
	timezone: string;
	digest: DigestFrequency;
	digestHour: number;
}

export interface PreferencesPatch {
	channels?: Record<string, Partial<Record<Channel, boolean>>>;
	quietHours?: { start: string; end: string } | null;
	timezone?: string;
	digest?: DigestFrequency;
	digestHour?: number;
}

/** A change that names an unknown category or channel, switches off a required one, or a bad timezone. */
export class PreferencesError extends Error {
	readonly code: PreferencesErrorCode;
	constructor(code: PreferencesErrorCode, message: string) {
		super(message);
		this.name = "PreferencesError";
		this.code = code;
	}
}

export type PreferencesErrorCode =
	| "NOTIFICATION_CATEGORY_UNKNOWN"
	| "NOTIFICATION_CHANNEL_UNKNOWN"
	| "NOTIFICATION_CATEGORY_REQUIRED"
	| "NOTIFICATION_TIMEZONE_INVALID";

export type PreferenceDefaults = Partial<Omit<NotificationPreferences, "channels">>;

export interface NotificationPreferencesOptions {
	// biome-ignore lint/suspicious/noExplicitAny: every notification, whatever its data
	notifications: readonly NotificationDefinition<string, any>[];
	store: NotificationPreferenceStore;
	/** what a user has before they change anything; a function decides per user (e.g. their timezone) */
	defaults?:
		| PreferenceDefaults
		| ((orgId: string, userId: string) => PreferenceDefaults | Promise<PreferenceDefaults>);
}

const BASE: Omit<NotificationPreferences, "channels"> = {
	quietHours: null,
	timezone: "UTC",
	digest: "off",
	digestHour: 8,
};

/** Categories, preferences and the decision `notify` asks for each user and channel. */
export function createNotificationPreferences(options: NotificationPreferencesOptions) {
	const categories = new Map<string, NotificationCategory>();
	const channelsOf = new Map<string, Set<Channel>>();
	for (const n of options.notifications) {
		if (!n.category) continue;
		const known = categories.get(n.category.name);
		if (known && known !== n.category)
			throw new Error(`Two notification categories are named "${n.category.name}"`);
		categories.set(n.category.name, n.category);
		const channels = channelsOf.get(n.category.name) ?? new Set(n.category.channels);
		for (const c of n.channels) channels.add(c);
		channelsOf.set(n.category.name, channels);
	}
	const { store } = options;

	async function get(orgId: string, userId: string): Promise<NotificationPreferences> {
		const saved = await store.get(orgId, userId);
		if (saved) return saved;
		const defaults =
			typeof options.defaults === "function"
				? await options.defaults(orgId, userId)
				: options.defaults;
		return { ...BASE, ...defaults, channels: {} };
	}

	const enabled = (
		preferences: NotificationPreferences,
		category: NotificationCategory,
		channel: Channel,
	) =>
		category.required === true ||
		(preferences.channels[category.name]?.[channel] ?? category.channels.includes(channel));

	function view(preferences: NotificationPreferences): PreferencesView {
		return {
			categories: [...categories.values()].map((category) => ({
				name: category.name,
				description: category.description,
				required: category.required === true,
				channels: Object.fromEntries(
					CHANNELS.filter((c) => channelsOf.get(category.name)?.has(c)).map((c) => [
						c,
						enabled(preferences, category, c),
					]),
				),
			})),
			quietHours: preferences.quietHours,
			timezone: preferences.timezone,
			digest: preferences.digest,
			digestHour: preferences.digestHour,
		};
	}

	return {
		categories: [...categories.values()],
		store,
		/** the saved preferences, or the defaults */
		get,
		/** what the preferences routes return */
		async view(orgId: string, userId: string): Promise<PreferencesView> {
			return view(await get(orgId, userId));
		},
		/** changes what `patch` names and keeps the rest; checks every change before saving any */
		async update(orgId: string, userId: string, patch: PreferencesPatch): Promise<PreferencesView> {
			const current = await get(orgId, userId);
			const channels = { ...current.channels };
			for (const [name, switches] of Object.entries(patch.channels ?? {})) {
				const category = categories.get(name);
				if (!category)
					throw new PreferencesError(
						"NOTIFICATION_CATEGORY_UNKNOWN",
						`Unknown notification category "${name}"`,
					);
				for (const [channel, on] of Object.entries(switches)) {
					if (!channelsOf.get(name)?.has(channel as Channel))
						throw new PreferencesError(
							"NOTIFICATION_CHANNEL_UNKNOWN",
							`Notification category "${name}" has no ${channel} channel`,
						);
					if (category.required && on === false)
						throw new PreferencesError(
							"NOTIFICATION_CATEGORY_REQUIRED",
							`Notification category "${name}" can't be switched off`,
						);
				}
				channels[name] = { ...channels[name], ...switches };
			}
			if (patch.timezone !== undefined && !isTimezone(patch.timezone))
				throw new PreferencesError(
					"NOTIFICATION_TIMEZONE_INVALID",
					`Unknown timezone "${patch.timezone}"`,
				);
			const next: NotificationPreferences = {
				channels,
				quietHours: patch.quietHours === undefined ? current.quietHours : patch.quietHours,
				timezone: patch.timezone ?? current.timezone,
				digest: patch.digest ?? current.digest,
				digestHour: patch.digestHour ?? current.digestHour,
			};
			await store.set(orgId, userId, next);
			return view(next);
		},
		/**
		 * Whether one channel of one notification goes to this user now, later, or not at all: off
		 * when its category's channel is; in-app and urgent ones at once; non-urgent email into
		 * their digest; other non-urgent channels held until quiet hours end.
		 */
		decide(
			preferences: NotificationPreferences,
			input: {
				// biome-ignore lint/suspicious/noExplicitAny: any notification
				definition: NotificationDefinition<string, any>;
				channel: Channel;
				data: unknown;
				now: Date;
			},
		): Decision {
			const { definition: def, channel, now } = input;
			const category = def.category;
			if (category && !enabled(preferences, category, channel)) return { action: "skip" };
			if (channel === "in-app") return { action: "send" };
			const urgency: Urgency =
				(typeof def.urgency === "function" ? def.urgency(input.data) : def.urgency) ??
				category?.urgency ??
				"normal";
			if (urgency === "urgent") return { action: "send" };
			const mode = category?.digest ?? "user";
			const quiet =
				preferences.quietHours !== null &&
				inQuietHours(now, preferences.quietHours, preferences.timezone);
			if (channel === "email" && mode === "user" && preferences.digest !== "off")
				return {
					action: "defer",
					until: afterQuietHours(nextDigestAt(now, preferences), preferences),
					digest: true,
				};
			if (!quiet) return { action: "send" };
			return {
				action: "defer",
				until: afterQuietHours(now, preferences),
				digest: channel === "email" && mode === "when-held",
			};
		},
	};
}

export type NotificationPreferencesService = ReturnType<typeof createNotificationPreferences>;
