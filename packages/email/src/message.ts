/** Pre-rendered messages through the queue: the job's variables carry the subject and body. */
import { layoutLabels } from "./layout.ts";
import { escapeHtml } from "./placeholders.ts";
import type { EmailJob, QueuedContent } from "./queue.ts";

const KEY = "$message";

export interface QueuedMessage {
	subject: string;
	text?: string;
	html?: string;
	headers?: Record<string, string>;
	tags?: string[];
	priority?: boolean;
}

/** The job variables carrying `message`; `renderMessage` reads it back. */
export function messageVariables(message: QueuedMessage): Record<string, unknown> {
	const { subject, text, html, headers, tags, priority } = message;
	return {
		[KEY]: {
			subject,
			...(text ? { text } : {}),
			...(html ? { html } : {}),
			...(headers && Object.keys(headers).length ? { headers } : {}),
			...(tags?.length ? { tags } : {}),
			...(priority ? { priority } : {}),
		},
	};
}

/**
 * The job's message, with the unsubscribe link at the end of its html (the queue adds it to the
 * text); null for a job queued from a template.
 */
export function renderMessage(
	job: EmailJob,
	context: { unsubscribeUrl?: string } = {},
): QueuedContent | null {
	const message = job.variables[KEY] as QueuedMessage | undefined;
	if (!message || typeof message !== "object" || typeof message.subject !== "string") return null;
	const { unsubscribeUrl } = context;
	let html = message.html;
	if (html && unsubscribeUrl) {
		const label = escapeHtml(layoutLabels(job.language).unsubscribe);
		const footer = `<p style="font-size:12px"><a href="${escapeHtml(unsubscribeUrl)}">${label}</a></p>`;
		html = /<\/body>/i.test(html)
			? html.replace(/<\/body>/i, `${footer}</body>`)
			: `${html}\n${footer}`;
	}
	return {
		subject: message.subject,
		...(message.text ? { text: message.text } : {}),
		...(html ? { html } : {}),
		...(message.headers ? { headers: message.headers } : {}),
		...(message.tags ? { tags: message.tags } : {}),
		...(message.priority ? { priority: true } : {}),
	};
}
