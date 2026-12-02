import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { type AuthEnv, currentPrincipal, requireAuth } from "@tatara/auth";
import {
	BusinessRuleError,
	createRouter,
	cursorPage,
	cursorPageSchema,
	cursorQuerySchema,
	decodeCursor,
	errorResponses,
	type HttpEnv,
	jsonBody,
	jsonContent,
	success,
	successSchema,
} from "@tatara/http";
import type { Context, MiddlewareHandler } from "hono";
import { CHANNELS, type Translate } from "./define.ts";
import { localizeNotification } from "./localize.ts";
import {
	type NotificationPreferencesService,
	PreferencesError,
	type PreferencesPatch,
} from "./preferences.ts";
import type { NotificationStore } from "./store.ts";

interface RouterEnv extends HttpEnv {
	Variables: HttpEnv["Variables"] & AuthEnv["Variables"];
}

export interface NotificationRoutesOptions {
	store: NotificationStore;
	/** adds GET and PATCH /preferences */
	preferences?: NotificationPreferencesService;
	/** how stored keys become text in the inbox (default: the stored text, or the key) */
	translate?: Translate;
	/** the language the inbox is read in (default "en") */
	readerLanguage?(c: Context): string;
	/** runs after sign-in on every route, e.g. the app's `requireOrg()` */
	use?: MiddlewareHandler[];
}

/**
 * The caller's inbox, push devices and preferences. Mount with
 * `defineRoutes({ app: "api", basePath: "/notifications", router: notificationRoutes<AppEnv>({ store }) })`.
 */
export function notificationRoutes<E extends AuthEnv = AuthEnv>(
	options: NotificationRoutesOptions,
): OpenAPIHono<E> {
	return build(options) as unknown as OpenAPIHono<E>;
}

const notificationSchema = z
	.object({
		id: z.string(),
		name: z.string(),
		title: z.string(),
		body: z.string().nullable(),
		url: z.string().nullable(),
		readAt: z.string().nullable(),
		createdAt: z.string(),
	})
	.openapi("Notification");

const position = z.object({ createdAt: z.iso.datetime(), id: z.string() });
const tokenSchema = z.object({
	token: z.string().min(1).max(512),
	device: z.string().max(255).optional(),
});
const switchesSchema = z.partialRecord(z.enum(CHANNELS), z.boolean());
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM");
const quietHoursSchema = z.object({ start: hhmm, end: hhmm }).nullable();
const digestSchema = z.enum(["off", "hourly", "daily"]);

const preferencesSchema = z
	.object({
		categories: z.array(
			z.object({
				name: z.string(),
				description: z.string(),
				required: z.boolean(),
				channels: switchesSchema,
			}),
		),
		quietHours: quietHoursSchema,
		timezone: z.string(),
		digest: digestSchema,
		digestHour: z.number().int(),
	})
	.openapi("NotificationPreferences");

const patchSchema = z
	.object({
		channels: z.record(z.string(), switchesSchema),
		quietHours: quietHoursSchema,
		timezone: z.string().min(1).max(64),
		digest: digestSchema,
		digestHour: z.number().int().min(0).max(23),
	})
	.partial();

function build(options: NotificationRoutesOptions) {
	const { store } = options;
	const router = createRouter<RouterEnv>();
	const guard: MiddlewareHandler[] = [requireAuth(), ...(options.use ?? [])];
	const security = [{ bearerAuth: [] }];
	const tags = ["Notifications"];
	/** The org the inbox belongs to; apps without organizations have one, "default". */
	const inbox = (c: Context<RouterEnv>) => {
		const principal = currentPrincipal(c);
		return { orgId: principal.orgId ?? "default", userId: principal.userId };
	};

	router.openapi(
		createRoute({
			method: "get",
			path: "/",
			tags,
			summary: "The caller's notifications, newest first",
			middleware: guard,
			security,
			request: { query: cursorQuerySchema.extend({ unread: z.stringbool().optional() }) },
			responses: {
				200: jsonContent(cursorPageSchema(notificationSchema), "A page of notifications"),
				...errorResponses(400, 401),
			},
		}),
		async (c) => {
			const { cursor, limit, unread } = c.req.valid("query");
			const before = cursor ? decodeCursor(position, cursor) : undefined;
			const { orgId, userId } = inbox(c);
			const rows = await store.list(orgId, userId, {
				limit: limit + 1,
				unreadOnly: unread,
				...(before ? { before: { createdAt: new Date(before.createdAt), id: before.id } } : {}),
			});
			const page = cursorPage(rows, limit, (r) => ({
				createdAt: r.createdAt.toISOString(),
				id: r.id,
			}));
			// keys are translated now, in the reader's language, not the one it was sent in
			const language = options.readerLanguage?.(c) ?? "en";
			return c.json(
				{
					...page,
					data: page.data.map((row) => {
						const r = localizeNotification(row, language, options.translate);
						return {
							id: r.id,
							name: r.name,
							title: r.title,
							body: r.body,
							url: r.url,
							readAt: r.readAt?.toISOString() ?? null,
							createdAt: r.createdAt.toISOString(),
						};
					}),
				},
				200,
			);
		},
	);

	router.openapi(
		createRoute({
			method: "get",
			path: "/unread-count",
			tags,
			summary: "How many of the caller's notifications are unread",
			middleware: guard,
			security,
			responses: {
				200: jsonContent(successSchema(z.object({ count: z.number().int() })), "The unread count"),
				...errorResponses(401),
			},
		}),
		async (c) => {
			const { orgId, userId } = inbox(c);
			return c.json(success({ count: await store.unreadCount(orgId, userId) }), 200);
		},
	);

	router.openapi(
		createRoute({
			method: "post",
			path: "/read",
			tags,
			summary: "Mark the caller's notifications read: some, or all",
			middleware: guard,
			security,
			request: {
				body: jsonBody(
					z.union([
						z.object({ ids: z.array(z.string()).min(1).max(100) }),
						z.object({ all: z.literal(true) }),
					]),
					"Which to mark read",
				),
			},
			responses: {
				200: jsonContent(
					successSchema(z.object({ updated: z.number().int() })),
					"How many changed",
				),
				...errorResponses(400, 401),
			},
		}),
		async (c) => {
			const body = c.req.valid("json");
			const { orgId, userId } = inbox(c);
			const updated = await store.markRead(orgId, userId, "all" in body ? "all" : body.ids);
			return c.json(success({ updated }), 200);
		},
	);

	router.openapi(
		createRoute({
			method: "post",
			path: "/push-tokens",
			tags,
			summary: "Register this device for push",
			middleware: guard,
			security,
			request: { body: jsonBody(tokenSchema, "The device's FCM token") },
			responses: { 204: { description: "Registered" }, ...errorResponses(400, 401) },
		}),
		async (c) => {
			const { token, device } = c.req.valid("json");
			await store.addPushToken(inbox(c).userId, token, device ?? null);
			return c.body(null, 204);
		},
	);

	router.openapi(
		createRoute({
			method: "delete",
			path: "/push-tokens",
			tags,
			summary: "Stop push to this device (e.g. on sign-out)",
			middleware: guard,
			security,
			request: { body: jsonBody(tokenSchema.pick({ token: true }), "The device's FCM token") },
			responses: { 204: { description: "Removed" }, ...errorResponses(400, 401) },
		}),
		async (c) => {
			const { token } = c.req.valid("json");
			// only the caller's own device
			if ((await store.pushTokens(inbox(c).userId)).includes(token))
				await store.removePushTokens([token]);
			return c.body(null, 204);
		},
	);

	const { preferences } = options;
	if (!preferences) return router;

	router.openapi(
		createRoute({
			method: "get",
			path: "/preferences",
			tags,
			summary: "The caller's notification preferences, defaults filled in",
			middleware: guard,
			security,
			responses: {
				200: jsonContent(successSchema(preferencesSchema), "The caller's preferences"),
				...errorResponses(401),
			},
		}),
		async (c) => {
			const { orgId, userId } = inbox(c);
			return c.json(success(await preferences.view(orgId, userId)), 200);
		},
	);

	router.openapi(
		createRoute({
			method: "patch",
			path: "/preferences",
			tags,
			summary: "Change some of the caller's notification preferences",
			middleware: guard,
			security,
			request: { body: jsonBody(patchSchema, "What to change; the rest stays") },
			responses: {
				200: jsonContent(successSchema(preferencesSchema), "The preferences now"),
				...errorResponses(400, 401),
			},
		}),
		async (c) => {
			const { orgId, userId } = inbox(c);
			try {
				const saved = await preferences.update(
					orgId,
					userId,
					c.req.valid("json") as PreferencesPatch,
				);
				return c.json(success(saved), 200);
			} catch (error) {
				if (error instanceof PreferencesError)
					throw new BusinessRuleError(error.code, error.message);
				throw error;
			}
		},
	);

	return router;
}
