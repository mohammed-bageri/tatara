import { createRoute, z } from "@hono/zod-openapi";
import {
	createMailgunWebhook,
	createUnsubscribePage,
	escapeHtml,
	layoutLabels,
	textDirection,
} from "@tatara/email";
import { env } from "#core/config/env";
import { suppressions, unsubscribeTokens } from "#core/email/queue";
import { replayGuard } from "#core/email/replay";
import { emailStore } from "#core/email/store";
import { createRouter, defineRoutes } from "#core/http/routes";
import { logger } from "#core/logging/logger";

const unsubscribe = createUnsubscribePage({ tokens: unsubscribeTokens, store: emailStore, suppressions });

const mailgun = createMailgunWebhook({
	signingKey: env.MAILGUN_WEBHOOK_SIGNING_KEY,
	store: emailStore,
	suppressions,
	replay: replayGuard,
	logger,
});

function page(body: string, language = "en"): string {
	const lang = /^[a-z]{2,3}(-[a-z0-9]{1,8})*$/i.test(language) ? language : "en";
	return `<!doctype html><html lang="${lang}" dir="${textDirection(lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(layoutLabels(lang).unsubscribe)}</title></head><body style="font-family:sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem">${body}</body></html>`;
}

const INVALID = page("<p>This unsubscribe link is not valid.</p>");
const html = (description: string) => ({ content: { "text/html": { schema: z.string() } }, description });
const params = z.object({ token: z.string().min(1).max(300) });
const router = createRouter();

router.openapi(
	createRoute({
		method: "get",
		path: "/unsubscribe/{token}",
		tags: ["Email"],
		summary: "The unsubscribe page an email links to; it asks before unsubscribing",
		request: { params },
		responses: { 200: html("The page"), 404: html("Not a valid link") },
	}),
	async (c) => {
		const found = await unsubscribe.status(c.req.valid("param").token);
		if (!found) return c.html(INVALID, 404);
		const { language } = found.job;
		if (found.unsubscribed) return c.html(page("<p>You are unsubscribed.</p>", language), 200);
		const label = escapeHtml(layoutLabels(language).unsubscribe);
		return c.html(page(`<form method="post"><button type="submit">${label}</button></form>`, language), 200);
	},
);

router.openapi(
	createRoute({
		method: "post",
		path: "/unsubscribe/{token}",
		tags: ["Email"],
		summary: "Unsubscribes the address the email went to (the page's button, and RFC 8058 one-click)",
		request: { params },
		responses: { 200: html("Unsubscribed"), 404: html("Not a valid link") },
	}),
	async (c) => {
		const job = await unsubscribe.unsubscribe(c.req.valid("param").token);
		if (!job) return c.html(INVALID, 404);
		return c.html(page("<p>You are unsubscribed.</p>", job.language), 200);
	},
);

const webhookResult = z.object({ status: z.number(), outcome: z.string().optional(), reason: z.string().optional() });

router.openapi(
	createRoute({
		method: "post",
		path: "/webhooks/mailgun",
		tags: ["Email"],
		summary: "Mailgun delivery events: hard bounces, complaints and unsubscribes suppress the address",
		responses: {
			200: { content: { "application/json": { schema: webhookResult } }, description: "Recorded or ignored" },
			404: { content: { "application/json": { schema: webhookResult } }, description: "No signing key set" },
			406: { content: { "application/json": { schema: webhookResult } }, description: "Bad, stale or replayed signature" },
		},
	}),
	async (c) => {
		const result = await mailgun.handle(await c.req.json().catch(() => null));
		if (result.status === 200) return c.json(result, 200);
		if (result.status === 406) return c.json(result, 406);
		return c.json(result, 404);
	},
);

export default defineRoutes({ app: "api", basePath: "/email", router });
