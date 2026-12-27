/** OpenAI's Responses API: requests and replies. Its newer models take tools only here. */
import type OpenAI from "openai";
import { AIError, type AIErrorCode } from "./errors.ts";
import type { AIProviderResult, AIRequest, AIUsage } from "./types.ts";

export type ResponseParams = OpenAI.Responses.ResponseCreateParamsNonStreaming;
export type ResponseStreamParams = OpenAI.Responses.ResponseCreateParamsStreaming;
type Item = OpenAI.Responses.ResponseInputItem;

/** The part of a response the provider reads. */
export interface OpenAIResponse {
	output_text?: string;
	output?: readonly unknown[] | undefined;
	status?: string | undefined;
	error?: { code?: string | null; message?: string } | null | undefined;
	incomplete_details?: { reason?: string | undefined } | null | undefined;
	usage?:
		| {
				input_tokens: number;
				output_tokens: number;
				total_tokens: number;
				output_tokens_details?: { reasoning_tokens?: number } | undefined;
		  }
		| undefined;
}

export const TRUNCATED =
	"AI generation was truncated at the token limit. Increase maxTokens or shorten the prompt.";
export const FILTERED = "AI generation was blocked by content filters. Please revise your input.";

/** The model's arguments as JSON; the raw string when it sent invalid JSON (validation rejects it). */
export function parseArguments(text: string): unknown {
	try {
		return JSON.parse(text || "{}");
	} catch {
		return text;
	}
}

export function filePart(file: NonNullable<AIRequest["file"]>) {
	const dataUrl = `data:${file.mimeType};base64,${Buffer.from(file.data).toString("base64")}`;
	if (file.mimeType.startsWith("image/")) {
		return { type: "input_image" as const, image_url: dataUrl, detail: "auto" as const };
	}
	const ext = file.mimeType.split("/")[1] ?? "pdf";
	return { type: "input_file" as const, filename: `document.${ext}`, file_data: dataUrl };
}

export function responseUsage(u: OpenAIResponse["usage"]): AIUsage | undefined {
	if (!u) return undefined;
	const thoughtTokens = u.output_tokens_details?.reasoning_tokens;
	return {
		promptTokens: u.input_tokens,
		completionTokens: u.output_tokens,
		totalTokens: u.total_tokens,
		...(thoughtTokens === undefined ? {} : { thoughtTokens }),
	};
}

/** What a model itself writes; `providerData` can come back from a client, so nothing else is replayed. */
function writtenByModel(item: Item | null): boolean {
	if (item?.type === "message") return item.role === "assistant";
	return item?.type === "reasoning" || item?.type === "function_call";
}

function inputItems(request: AIRequest): Item[] {
	const items: Item[] = [
		{
			role: "user",
			content: [
				...(request.file ? [filePart(request.file)] : []),
				{ type: "input_text", text: request.prompt },
			],
		},
	];
	for (const m of request.messages ?? []) {
		if (m.role === "user") items.push({ role: "user", content: m.content });
		else if (m.role === "tool") {
			items.push({ type: "function_call_output", call_id: m.toolCallId, output: m.content });
		} else {
			const own = (m.providerData as { openai?: Item[] } | undefined)?.openai;
			if (Array.isArray(own)) {
				items.push(...own.filter(writtenByModel));
				continue;
			}
			if (m.content) items.push({ role: "assistant", content: m.content });
			for (const call of m.toolCalls ?? []) {
				items.push({
					type: "function_call",
					call_id: call.id,
					name: call.name,
					arguments: JSON.stringify(call.arguments ?? {}),
				});
			}
		}
	}
	return items;
}

export function responseParams(
	request: AIRequest,
	model: string,
	effort: OpenAI.ReasoningEffort | undefined,
): ResponseParams {
	const params: ResponseParams = {
		model,
		input: inputItems(request),
		// OpenAI keeps no copy, so the model's reasoning travels with the conversation
		store: false,
		include: ["reasoning.encrypted_content"],
	};
	if (effort) params.reasoning = { effort };
	if (request.system !== undefined) params.instructions = request.system;
	if (request.temperature !== undefined) params.temperature = request.temperature;
	if (request.maxTokens !== undefined) params.max_output_tokens = request.maxTokens;
	if (request.responseFormat) {
		const { name, schema, strict } = request.responseFormat;
		params.text = { format: { type: "json_schema", name, schema, strict } };
	} else if (request.jsonMode) params.text = { format: { type: "json_object" } };
	if (request.tools?.length) {
		params.tools = request.tools.map((t) => ({
			type: "function",
			name: t.name,
			...(t.description === undefined ? {} : { description: t.description }),
			parameters: t.parameters,
			strict: false,
		}));
		if (request.toolChoice) params.tool_choice = request.toolChoice;
	}
	return params;
}

const FAILURES: Record<string, [string, AIErrorCode]> = {
	rate_limit_exceeded: [
		"AI generation rate limit reached. Please try again in a moment.",
		"QUOTA_EXCEEDED",
	],
	server_error: ["OpenAI is temporarily unavailable. Please try again later.", "MODEL_UNAVAILABLE"],
};

export function responseResult(response: OpenAIResponse, model: string): AIProviderResult {
	const usage = responseUsage(response.usage);
	if (response.status === "failed") {
		const [message, code] = FAILURES[response.error?.code ?? ""] ?? [
			`AI generation failed: ${response.error?.message ?? "no reason given"}`,
			"AI_ERROR",
		];
		throw new AIError(message, code, { usage, cause: response.error });
	}
	const incomplete = response.incomplete_details?.reason;
	if (incomplete === "content_filter") throw new AIError(FILTERED, "SAFETY_FILTER", { usage });
	if (incomplete === "max_output_tokens") throw new AIError(TRUNCATED, "MAX_TOKENS", { usage });
	const output = (response.output ?? []) as OpenAI.Responses.ResponseOutputItem[];
	const toolCalls = output.flatMap((item) =>
		item.type === "function_call"
			? [{ id: item.call_id, name: item.name, arguments: parseArguments(item.arguments) }]
			: [],
	);
	return {
		text: response.output_text ?? "",
		model,
		...(usage ? { usage } : {}),
		...(response.status ? { finishReason: incomplete ?? response.status } : {}),
		...(toolCalls.length ? { toolCalls } : {}),
		providerData: { openai: output },
		raw: response,
	};
}
