import type { AIResponse } from "./client.ts";
import { isAIError } from "./errors.ts";

/** The whole streamed reply; `raw` is unset (there is no single provider response). */
export type AIStreamResult<N extends string = string> = AIResponse<N>;

/** Text deltas; read it once. */
export interface AIStream<N extends string = string> extends AsyncIterable<string> {
	/** Settles when the stream ends; reading it without iterating drains the stream */
	readonly result: Promise<AIStreamResult<N>>;
	/** Cancels the provider's request; iteration and `result` reject */
	abort(reason?: unknown): void;
}

export interface SSEOptions<N extends string = string> {
	/** The request's signal (`c.req.raw.signal` in Hono): a disconnect cancels the model call */
	signal?: AbortSignal;
	headers?: HeadersInit;
	/** Runs before `done` is sent, e.g. to store the reply and its cost */
	onDone?(result: AIStreamResult<N>): void | Promise<void>;
	onError?(error: unknown): void;
}

const encoder = new TextEncoder();
const event = (name: string, data: unknown) =>
	encoder.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);

/**
 * A `text/event-stream` Response for an AIStream: `delta` {text} per piece, then `done`
 * {text, provider, model, usage, costUsd, finishReason} or `error` {code, message}. Return it
 * from a Hono handler: `(c) => sseResponse(ai.stream(prompt, { signal: c.req.raw.signal }))`.
 */
export function sseResponse<N extends string>(
	stream: AIStream<N>,
	options: SSEOptions<N> = {},
): Response {
	const iterator = stream[Symbol.asyncIterator]();
	const onAbort = () => stream.abort(options.signal?.reason);
	options.signal?.addEventListener("abort", onAbort, { once: true });
	const body = new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const next = await iterator.next();
				if (!next.done) {
					controller.enqueue(event("delta", { text: next.value }));
					return;
				}
				const { raw: _, providerData: _p, ...result } = await stream.result;
				await options.onDone?.(result as AIStreamResult<N>);
				controller.enqueue(event("done", result));
			} catch (error) {
				options.onError?.(error);
				// classified AIError messages are written for users; AI_ERROR carries the provider's
				// own text, so it and anything else stay on the server
				controller.enqueue(
					event(
						"error",
						isAIError(error) && error.code !== "AI_ERROR"
							? { code: error.code, message: error.message }
							: { code: "AI_ERROR", message: "AI generation failed" },
					),
				);
			}
			options.signal?.removeEventListener("abort", onAbort);
			controller.close();
		},
		cancel(reason) {
			options.signal?.removeEventListener("abort", onAbort);
			stream.abort(reason);
			void iterator.return?.();
		},
	});
	return new Response(body, {
		headers: {
			"content-type": "text/event-stream; charset=utf-8",
			"cache-control": "no-cache",
			connection: "keep-alive",
			"x-accel-buffering": "no",
			...Object.fromEntries(new Headers(options.headers)),
		},
	});
}
