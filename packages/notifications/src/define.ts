import type { z } from "zod";

export const CHANNELS = ["in-app", "email", "sms", "push"] as const;
export type Channel = (typeof CHANNELS)[number];

/** Values for a translated string's `{name}` placeholders. */
export type NotificationParams = Record<string, string>;

/**
 * Turns a stored key into text in `language`; `fallback` is the stored text, or the key. With
 * `@tatara/i18n`: `(language, key, params, fallback) => t(language, key, fallback, params)`.
 */
export type Translate = (
	language: string,
	key: string,
	params: NotificationParams,
	fallback: string,
) => string;

/**
 * The inbox entry: rendered text (`title`, `body`), or keys and params (`titleKey`, `bodyKey`,
 * `params`) the inbox translates when it's read, in the reader's language. Give both and the
 * text is the fallback for a key with no translation.
 */
export type InAppContent = {
	/** where the app should take the user, e.g. "/invoices/123" */
	url?: string;
	bodyKey?: string;
	params?: NotificationParams;
} & (
	| { title: string; body?: string; titleKey?: string }
	| { titleKey: string; title?: string; body?: string }
);

export interface EmailContent {
	subject: string;
	text: string;
	html?: string;
}

export interface PushContent {
	title: string;
	body?: string;
	/** string pairs the mobile app receives with the push */
	data?: Record<string, string>;
	/** an image shown with it, where the platform supports one */
	imageUrl?: string;
	/** web push: the page a click opens */
	link?: string;
}

/** `urgent` goes out at once: quiet hours and digests never hold it back. */
export type Urgency = "normal" | "urgent";

/**
 * How a category's email meets the user's digest: `user` follows their digest setting, `never`
 * always sends one email each, `when-held` sends at once unless quiet hours hold it, and then
 * it waits for the digest sent when they end.
 */
export type DigestMode = "user" | "never" | "when-held";

/**
 * A group of notifications users switch on and off per channel, e.g. "billing". Declare one
 * where its module's notifications can import it; the notifications that name it make it known.
 */
export interface NotificationCategory<N extends string = string> {
	name: N;
	description: string;
	/** the channels that are on until the user changes them */
	channels: readonly Channel[];
	/** the urgency of its notifications unless one says otherwise (default "normal") */
	urgency?: Urgency;
	/** users can't switch its channels off (security notices); quiet hours still apply unless urgent */
	required?: boolean;
	digest?: DigestMode;
}

export function defineNotificationCategory<const N extends string>(
	category: NotificationCategory<N>,
): NotificationCategory<N> {
	return category;
}

export interface NotificationDefinition<
	N extends string = string,
	S extends z.ZodType = z.ZodType,
> {
	/** e.g. "billing.invoice-paid" */
	name: N;
	description: string;
	schema: S;
	/** the channels it goes out on unless `notify` names others */
	channels: readonly Channel[];
	/** where users set whether they get it; without one, only quiet hours and digests apply */
	category?: NotificationCategory;
	/** overrides the category's; a function decides per notification, e.g. from `data.urgent` */
	urgency?: Urgency | ((data: z.infer<S>) => Urgency);
	inApp?(data: z.infer<S>, language: string): InAppContent;
	email?(data: z.infer<S>, language: string): EmailContent;
	sms?(data: z.infer<S>, language: string): string;
	push?(data: z.infer<S>, language: string): PushContent;
}

const RENDERER = { "in-app": "inApp", email: "email", sms: "sms", push: "push" } as const;

/** Default export of every `notifications/*.ts`; each channel it lists needs its renderer. */
export function defineNotification<const N extends string, S extends z.ZodType>(
	definition: NotificationDefinition<N, S>,
): NotificationDefinition<N, S> {
	for (const channel of definition.channels)
		if (!definition[RENDERER[channel]])
			throw new Error(
				`Notification ${definition.name} lists ${channel} but has no ${RENDERER[channel]}()`,
			);
	return definition;
}

/** Renders one channel's content, or undefined when the notification has no renderer for it. */
export function renderChannel(
	// biome-ignore lint/suspicious/noExplicitAny: any notification, whatever its data
	definition: NotificationDefinition<string, any>,
	channel: Channel,
	data: unknown,
	language: string,
) {
	const render = definition[RENDERER[channel]] as
		| ((data: unknown, language: string) => unknown)
		| undefined;
	return render?.(data, language);
}

/** name → the data `notify` takes, from the app's notifications. */
export type NotificationsOf<C extends readonly NotificationDefinition<string, z.ZodType>[]> = {
	[K in C[number] as K["name"]]: z.input<K["schema"]>;
};

/** Who gets it: one user, a list, or everyone in the org with a role or permission. */
export type Recipients =
	| { user: string }
	| { users: readonly string[] }
	| { role: string }
	| { permission: string };
