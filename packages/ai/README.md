# @tatara/ai

Part of [tatara](https://github.com/mohammed-bageri/tatara). `tatara new --addons ai` wires it up.

One AI client over Gemini, OpenAI and Claude: a default provider, a fallback when the default runs out,
streaming, tool calling, structured output, native PDF/image input, embeddings and per-call cost
estimates. The SDKs are optional
peers: install `@google/genai` for Gemini, `openai` for OpenAI and `@anthropic-ai/sdk` for Claude.

## Use

```ts
import { createAI } from "@tatara/ai";

export const ai = createAI({
	providers: {
		gemini: { apiKey: env.GEMINI_API_KEY }, // model, embeddingModel, embeddingDimensions, thinkingBudget, apiVersion, client
		openai: { apiKey: env.OPENAI_API_KEY }, // + fileModel, baseURL, api, effort
		claude: { apiKey: env.ANTHROPIC_API_KEY }, // + model, effort, baseURL
	},
	default: "gemini",
	fallback: "openai", // optional
	cooldownMs: 60_000, // default
	logger, // pino fits: logger.warn(obj, msg)
	pricing: { "gemini-2.5-pro": { inputPerMillion: 1.25, outputPerMillion: 10 } }, // merged over DEFAULT_PRICING
});

const res = await ai.generateText(prompt, {
	system, jsonMode, temperature, maxTokens,
	thinkingBudget: 0, // Gemini only, over the provider's; others ignore it
	model, // the first provider only; a fallback uses its own default
	provider: "openai", // start here instead of the default
	file: { data: buffer, mimeType: "application/pdf" },
});
res.text; res.provider; res.model; res.usage; res.costUsd; res.raw;

const { data } = await ai.generateJson(prompt, zodSchema); // JSON Schema output, tolerant parse, validate
const { embeddings, model } = await ai.embed(texts, { dimensions: 768 });
```

**Structured output.** `generateJson` sends a zod 4 schema's JSON Schema: OpenAI
`json_schema` (strict when every key is required and objects are closed, as strict mode needs),
Gemini `responseJsonSchema` (cut to the keywords Gemini accepts). A schema without a JSON Schema
(a transform, a bare `{ parse }`), `structured: false`, or a custom provider gets plain JSON mode.
The reply is validated by the schema either way.

**Streaming.** `ai.stream(prompt, options)` is an async iterable of text deltas; `await
stream.result` has the text, `usage`, `costUsd` and `finishReason`. Retries and the fallback apply
until the first delta. Cancel with `signal` or `stream.abort()`; breaking out of the loop cancels
the provider's request too. `sseResponse` turns a stream into a `text/event-stream` Response
(`delta`, then `done` or `error`), so a Hono route is one line:

```ts
app.post("/chat", (c) => {
	const signal = c.req.raw.signal; // a disconnect cancels the model call
	return sseResponse(ai.stream(prompt, { signal }), { signal, onDone: (r) => saveUsage(r) });
});
```

**Tools.** Define tools with zod and let `runTools` do the loop: it calls the model, runs the
tools it asks for (in parallel, each bounded by `toolTimeoutMs`, default 30s), feeds the results
back, and repeats up to `maxSteps` (default 5) model calls, the last with tools off so the model
must answer. Bad arguments, unknown tools, throws and timeouts go back to the model as
`{ "error": ... }` and are listed in `steps`. `usage` and `costUsd` are summed over every call.

```ts
const weather = defineTool({
	name: "weather",
	description: "Current weather in a city",
	parameters: z.object({ city: z.string() }),
	execute: async ({ city }, { signal }) => fetchWeather(city, signal),
});
const res = await ai.runTools("Is it hot in Riyadh?", { tools: [weather], maxSteps: 4 });
res.text; res.steps; res.messages; res.usage; res.costUsd;
```

`onEvent` reports the run as it happens, to show progress: `text`, `tool-start` and `tool-end`,
each with its `step`.

`generateText(prompt, { tools })` only returns the model's `toolCalls`, for your own loop; pass
the turns back in `messages` (with `providerData`, the model's own record of its turn, which Gemini and Claude need back).
OpenAI takes no tools with a file, unless `api` is `"responses"`.

**Newer OpenAI models.** gpt-6 models take tools only on OpenAI's Responses API: set
`openai: { apiKey, api: "responses", model: "gpt-6.2-sol", effort: "medium" }`. The default stays
`"chat"`, which OpenAI-compatible servers also offer.

**Claude.** The default is `claude-opus-5-6`, which needs 30-day data retention on the Anthropic
account; for zero retention set `model: "claude-opus-5-5"`. `effort` (default `"medium"`) decides how
hard it thinks; `temperature` and `thinkingBudget` are not sent, because current models refuse them.
It can't be forced to call a tool (`toolChoice: "required"` throws) and has no embeddings. `costUsd`
ignores cache discounts, so it is an upper limit.

**Retries and deadlines.** `retry` (per call, or `retryDelaysMs` on the client) takes a profile
from `RETRY_PROFILES`: `interactive` (one retry after 500 ms, for a user waiting), `batch` (1s, 2s,
4s, the default) or `none`, or your own delays. `deadlineMs` caps a whole call, retries and
fallback included, with an `AITimeoutError` (`TIMEOUT`, 504). The call is not cancelled: the
reply is billed anyway, so `error.late` settles with it to record its usage and cost.

```ts
try {
	return await ai.generateText(prompt, { retry: "interactive", deadlineMs: 12_000 });
} catch (error) {
	if (isTimeoutError(error)) error.late.then(storeLateReply, () => {});
	throw error;
}
```

**Embedding dimensions.** With `dimensions` (or the provider's `embeddingDimensions`), a vector
of another length is an `EmbeddingDimensionError` (`DIMENSION_MISMATCH`, with `expected`,
`actual` and the billed `usage`), never a stored mismatch. `cosineSimilarity` throws the same
error for vectors of different lengths.

**Files.** PDFs and images go to the model as raw bytes (Gemini `inlineData`, OpenAI Responses
`input_file` / `input_image` with `fileModel`, default `gpt-4o`). The model reads them natively,
which is the only approach that handles Arabic/RTL text and scanned documents. Don't extract
text first.

**Thinking.** On Gemini 2.5, thinking tokens are billed as output and count against
`maxTokens`, so a short `maxTokens` can come back truncated. Set `thinkingBudget` on the provider
or per call (0 turns thinking off on 2.5 Flash, -1 lets the model decide); unset sends no
`thinkingConfig` and the model uses its default. `usage.completionTokens` and `costUsd` include
thinking; `usage.thoughtTokens` is the thinking part when reported.

**Defaults.** Gemini `gemini-2.5-flash` and `gemini-embedding-001`; OpenAI `gpt-4o-mini`, `gpt-4o`
for files, `text-embedding-3-small`. Changing an embedding model invalidates stored vectors, and
`embed` never falls back for the same reason.

## Fallback and errors

Every failure is an `AIError` with a `code`, a `kind`, a `statusCode` and the `provider`:

| kind | codes | falls back |
|---|---|---|
| `exhaustion` | `QUOTA_EXCEEDED`, `BILLING_ERROR`, `MODEL_UNAVAILABLE` | yes |
| `safety` | `SAFETY_FILTER` | no |
| `auth` | `INVALID_API_KEY` (also: no key configured) | no |
| `other` | `INVALID_RESPONSE` (JSON), `MAX_TOKENS`, `TIMEOUT`, `DIMENSION_MISMATCH`, `AI_ERROR` | no |

Network errors and 5xx are retried on the same provider first (`retryDelaysMs`, default
1s/2s/4s). After an exhaustion error the provider goes to the back of the line for `cooldownMs`,
so later calls go straight to the fallback; it stays as the last resort. The state is per
instance and in memory. A fallback without an API key is skipped. Read `res.provider` to know
who answered.

## Your own provider

Any name in `providers` can take an `AIProvider`: `{ configured, generate(request), stream?,
embed?, embeddingModel?, embeddingDimensions?, classifyError?, label? }`. Without `stream`, a
stream is one `generate` reply. `geminiProvider`, `openaiProvider` and `claudeProvider` take a `client` to reuse or
fake the SDK.

Also exported: `parseAiJson`, `cosineSimilarity`, `toJsonSchema`, `estimateCostUsd`,
`DEFAULT_PRICING`, the classifiers (`classifyGeminiError`, `classifyOpenAIError`,
`classifyError`), `isAIError`, `isExhaustionError`, `isTransientError`, `isTimeoutError`.

## Fake provider

`@tatara/ai/testing` has a deterministic fake provider: rules matched by prompt substring,
pattern or predicate, replies as text, JSON, tool calls, errors or delays, word-by-word
streaming, and hashed bag-of-words embeddings (same text, same unit vector; `dimensions`
honoured). It records `calls` and `embedded`.

```ts
import { createFakeAI, fakeProvider } from "@tatara/ai/testing";

const { ai, provider } = createFakeAI({
	rules: [
		{ match: /<source key="S1"/, reply: { json: { answerable: true, citations: ["S1"] } } },
		{ match: "weather", reply: { toolCalls: [{ name: "weather", arguments: { city: "Riyadh" } }] } },
		{ match: "slow", reply: { text: "late", delayMs: 20_000 } },
	],
	fallback: { json: { answerable: false, citations: [] } },
	embeddingDimensions: 768,
});
// or as one provider among others: createAI({ providers: { fixture: fakeProvider({...}) }, ... })
```

## Tests

Unit tests use the fake provider and fake SDK clients. `TATARA_TEST_GEMINI_API_KEY`,
`TATARA_TEST_OPENAI_API_KEY` and `TATARA_TEST_CLAUDE_API_KEY` turn on `src/live.test.ts`, which calls the real APIs.
