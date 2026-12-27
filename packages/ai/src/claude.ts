import type Anthropic from "@anthropic-ai/sdk";
import { AIError, classifyByStatus } from "./errors.ts";
import type {
	AIMessage,
	AIProvider,
	AIProviderResult,
	AIRequest,
	AIStreamChunk,
	AIUsage,
} from "./types.ts";

type Params = Anthropic.MessageStreamParams;
type Block = Anthropic.ContentBlockParam;
interface RequestOptions {
	signal?: AbortSignal;
	timeout?: number;
}

/** The part of the `Anthropic` client the provider calls; pass one as `client` to reuse or fake it. */
export interface ClaudeClient {
	messages: {
		stream(
			params: Params,
			options?: RequestOptions,
		): AsyncIterable<Anthropic.MessageStreamEvent> & { finalMessage(): Promise<Anthropic.Message> };
	};
}

export type ClaudeEffort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ClaudeOptions {
	/** Unset or empty: the provider counts as not configured */
	apiKey?: string | undefined;
	baseURL?: string;
	/** Default "claude-opus-5-6", which needs 30-day data retention on the Anthropic account */
	model?: string;
	/** How hard the model thinks. Default "medium"; null leaves it out, for models without it. */
	effort?: ClaudeEffort | null;
	client?: ClaudeClient;
}

const MAX_TOKENS = 64_000;
const JSON_ONLY = "Reply with one JSON value and nothing else.";
/** What a model itself writes; `providerData` can come back from a client, so nothing else is replayed. */
const WRITTEN_BY_MODEL = new Set(["text", "thinking", "redacted_thinking", "tool_use"]);

export function classifyClaudeError(error: unknown): AIError {
	const status = (error as { status?: unknown } | null)?.status;
	const message = error instanceof Error ? error.message : "";
	if (typeof status === "number" && /credit balance|billing/i.test(message)) {
		return new AIError(
			"AI generation is unavailable due to insufficient Claude credits. Please top up your account.",
			"BILLING_ERROR",
			{ cause: error },
		);
	}
	if (status === 404) {
		return new AIError(
			"AI model is currently unavailable. Please try again later.",
			"MODEL_UNAVAILABLE",
			{ cause: error },
		);
	}
	return classifyByStatus(error, "Claude");
}

function fileBlock(file: NonNullable<AIRequest["file"]>): Block {
	const data = Buffer.from(file.data).toString("base64");
	if (file.mimeType === "application/pdf") {
		return { type: "document", source: { type: "base64", media_type: "application/pdf", data } };
	}
	if (["image/jpeg", "image/png", "image/gif", "image/webp"].includes(file.mimeType)) {
		const media_type = file.mimeType as Anthropic.Base64ImageSource["media_type"];
		return { type: "image", source: { type: "base64", media_type, data } };
	}
	throw new AIError(`Claude reads PDFs and images, not ${file.mimeType}`, "AI_ERROR");
}

function assistantContent(m: Extract<AIMessage, { role: "assistant" }>): Block[] {
	const own = (m.providerData as { claude?: Block[] } | undefined)?.claude;
	// unchanged: Claude refuses a turn whose thinking was edited
	if (Array.isArray(own)) return own.filter((block) => WRITTEN_BY_MODEL.has(block?.type));
	return [
		...(m.content ? [{ type: "text" as const, text: m.content }] : []),
		...(m.toolCalls ?? []).map((call) => ({
			type: "tool_use" as const,
			id: call.id,
			name: call.name,
			input: call.arguments ?? {},
		})),
	];
}

function messages(request: AIRequest): Params["messages"] {
	const text = { type: "text" as const, text: request.prompt };
	const turns: { role: "user" | "assistant"; content: Block[] }[] = [
		{ role: "user", content: request.file ? [fileBlock(request.file), text] : [text] },
	];
	let results: Block[] | undefined;
	for (const m of request.messages ?? []) {
		if (m.role === "tool") {
			// Claude wants every result of a turn in one message
			if (!results) {
				results = [];
				turns.push({ role: "user", content: results });
			}
			results.push({ type: "tool_result", tool_use_id: m.toolCallId, content: m.content });
			continue;
		}
		results = undefined;
		if (m.role === "user")
			turns.push({ role: "user", content: [{ type: "text", text: m.content }] });
		else {
			const content = assistantContent(m);
			if (content.length) turns.push({ role: "assistant", content });
		}
	}
	return turns;
}

function usageOf(u: Anthropic.Usage): AIUsage {
	const promptTokens =
		u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
	const thoughtTokens = u.output_tokens_details?.thinking_tokens;
	return {
		promptTokens,
		completionTokens: u.output_tokens,
		totalTokens: promptTokens + u.output_tokens,
		...(thoughtTokens === undefined ? {} : { thoughtTokens }),
	};
}

function result(message: Anthropic.Message, model: string): AIProviderResult {
	const usage = usageOf(message.usage);
	const stop = message.stop_reason;
	if (stop === "max_tokens" || stop === "model_context_window_exceeded") {
		throw new AIError(
			"AI generation was truncated at the token limit. Increase maxTokens or shorten the prompt.",
			"MAX_TOKENS",
			{ usage },
		);
	}
	if (stop === "refusal") {
		throw new AIError("Claude declined this request. Please revise your input.", "SAFETY_FILTER", {
			usage,
		});
	}
	if (stop === "schema_enforcement_failed") {
		throw new AIError("Claude's reply did not match the schema.", "INVALID_RESPONSE", { usage });
	}
	// a call from a reply that stopped for another reason may be cut short
	const toolCalls =
		stop === "tool_use"
			? message.content.flatMap((b) =>
					b.type === "tool_use" ? [{ id: b.id, name: b.name, arguments: b.input }] : [],
				)
			: [];
	return {
		text: message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(""),
		model,
		usage,
		...(stop ? { finishReason: stop } : {}),
		...(toolCalls.length ? { toolCalls } : {}),
		providerData: { claude: message.content },
		raw: message,
	};
}

/**
 * Claude. `temperature` and `thinkingBudget` are not sent: current models refuse them, and `effort`
 * takes their place. No embeddings.
 */
export function claudeProvider(options: ClaudeOptions): AIProvider {
	const effort = options.effort === undefined ? "medium" : options.effort;
	let client: Promise<ClaudeClient> | undefined = options.client
		? Promise.resolve(options.client)
		: undefined;
	const getClient = () => {
		client ??= import("@anthropic-ai/sdk").then(
			({ default: AnthropicSdk }) =>
				new AnthropicSdk({
					apiKey: options.apiKey ?? null,
					...(options.baseURL ? { baseURL: options.baseURL } : {}),
					maxRetries: 0,
				}),
		);
		return client;
	};

	function params(request: AIRequest, model: string): Params {
		const { responseFormat, tools } = request;
		const askForJson = responseFormat ? !responseFormat.strict : request.jsonMode;
		const system = [request.system, askForJson ? JSON_ONLY : undefined]
			.filter(Boolean)
			.join("\n\n");
		const output: Anthropic.OutputConfig = {
			...(effort ? { effort } : {}),
			...(responseFormat?.strict
				? { format: { type: "json_schema", schema: responseFormat.schema } }
				: {}),
		};
		return {
			model,
			max_tokens: request.maxTokens ?? MAX_TOKENS,
			messages: messages(request),
			...(system ? { system } : {}),
			...(Object.keys(output).length ? { output_config: output } : {}),
			...(tools?.length
				? {
						tools: tools.map((t) => ({
							name: t.name,
							...(t.description === undefined ? {} : { description: t.description }),
							input_schema: t.parameters as Anthropic.Tool.InputSchema,
							eager_input_streaming: true,
						})),
						// each step of a tool loop sends the whole history again
						cache_control: { type: "ephemeral" as const },
						...(request.toolChoice === "none" ? { tool_choice: { type: "none" as const } } : {}),
					}
				: {}),
		};
	}

	async function start(request: AIRequest, model: string) {
		if (request.toolChoice === "required") {
			throw new AIError(
				"Claude can't be forced to call a tool; ask for it in the prompt",
				"AI_ERROR",
			);
		}
		const body = params(request, model);
		return (await getClient()).messages.stream(body, {
			...(request.signal ? { signal: request.signal } : {}),
			...(request.timeout === undefined ? {} : { timeout: request.timeout }),
		});
	}

	return {
		configured: Boolean(options.apiKey) || options.client !== undefined,
		label: "Claude",
		classifyError: classifyClaudeError,
		async generate(request) {
			const model = request.model ?? options.model ?? "claude-opus-5-6";
			// streamed even when nobody reads the stream: a long reply outlives a plain request
			return result(await (await start(request, model)).finalMessage(), model);
		},
		async *stream(request): AsyncIterable<AIStreamChunk> {
			const model = request.model ?? options.model ?? "claude-opus-5-6";
			const stream = await start(request, model);
			for await (const event of stream) {
				if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
					yield { type: "text", text: event.delta.text };
				}
			}
			const { text: _, ...rest } = result(await stream.finalMessage(), model);
			yield { type: "finish", ...rest };
		},
	};
}
