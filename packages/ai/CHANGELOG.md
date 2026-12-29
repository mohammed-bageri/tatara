# @tatara/ai

## 0.6.0

### Minor Changes

- 14581b9: Claude as a third AI provider (`claude`, `ANTHROPIC_API_KEY`), and `api: "responses"` for OpenAI, which gpt-6 models need for tools.
- 14581b9: `runTools` takes `onEvent`, called with the model's text and each tool's start and end as they happen.

## 0.5.0

### Minor Changes

- 79bbb32: Require `openai@^7` and `@google/genai@^3`. Gemini stays on the `v1beta` API that SDK 3 no longer defaults to (v1 lacks the `-latest` aliases, preview models and context caching); set the new `apiVersion` option or `GOOGLE_GENAI_API_VERSION` to change it.

### Patch Changes

- Updated dependencies [79bbb32]
  - @tatara/core@0.3.0

## 0.4.0

### Minor Changes

- 63f12a9: Streaming (`ai.stream`, with `sseResponse` for Hono routes), tool calling (`defineTool`, `tools` on `generateText`, the bounded `runTools` loop), JSON Schema structured output in `generateJson` (OpenAI `json_schema`, Gemini `responseJsonSchema`, JSON mode otherwise), retry profiles (`retry: "interactive" | "batch" | "none"`) and a per-call `deadlineMs` whose `AITimeoutError.late` still settles with the billed reply. `@tatara/ai/testing` exports a deterministic fake provider (`fakeProvider`, `createFakeAI`). `embed` throws `EmbeddingDimensionError` when a vector is not the requested (or the provider's `embeddingDimensions`) length, and `cosineSimilarity` throws it for vectors of different lengths instead of comparing a prefix.
- 63f12a9: - keycloak: optional `jwksUrl`; a token is a service account only with `client_id`/`clientId` and the matching `service-account-<client>` username; concurrent first requests create one user and one account, other database errors are thrown.
  - cache: `ttl(key)`. http: `rateLimit` sends the seconds left in the window as Retry-After when the counter has `ttl`.
  - ai: OpenAI SDK retries off; `finishReason`; `MAX_TOKENS` error; usage and cost kept on errors; embeddings report usage and cost, batch Gemini requests, and fail on missing vectors; `timeout` and `signal`. Custom providers' `embed` now returns `{ embeddings, usage? }`.
  - storage: `publicUrl` encodes keys; a failed bucket check is retried; S3 creates a bucket only when it is missing (404).
  - testing: `cleanDatabase` also restarts used sequences of empty tables.
  - email, notifications: Mailgun, Twilio and FCM requests time out (10s default).
  - cli: Postgres apps run `src/core/db/connection.ts` on every new connection; Temporal apps build on `node:24-slim`, others stay on Alpine; `KEYCLOAK_JWKS_URL`.

### Patch Changes

- 63f12a9: `sseResponse` no longer sends a provider's raw error text (`AI_ERROR`) to clients, and Gemini replays only text, function calls and thought fields from `providerData`.
- 63f12a9: `@tatara/core` holds the shared primitives: `withTimeout` and `TimeoutError`, `sleep`, `backoff` (jittered exponential, or listed delays) and `retry`, and `createLock`/`Lock` (renewal, and an AbortSignal when the lock is lost). The cache's `lock`, jobs' `withLock` (now with `renew`) and new `redisLock`, the events relay and realtime timeouts, and the email, AI and job retries use them. Job and event retries add up to 20% jitter. `backoffDelay` from `@tatara/jobs` is deprecated. `@tatara/cache` and `@tatara/ai` now peer on `@tatara/core`.
- Updated dependencies [63f12a9]
- Updated dependencies [63f12a9]
  - @tatara/core@0.2.3

## 0.3.0

### Minor Changes

- 3aff489: Gemini thinking budget: `geminiProvider({ thinkingBudget })` and `generateText`/`generateJson({ thinkingBudget })` (per call wins) send `thinkingConfig: { thinkingBudget }`; unset sends none. Thinking tokens (`thoughtsTokenCount`) now count in `usage.completionTokens` and `costUsd` at the output price, and are reported as `usage.thoughtTokens`. Before, Gemini 2.5 cost estimates left thinking out.

## 0.2.0

### Minor Changes

- cbe1757: Event definitions take an optional `label` (how a UI names the event). `isBlockedResponse(error)` from @tatara/ai tells a safety refusal from a failed request. `clientIp(c, { trustedHeader })` reads the address the app's own proxy sets (x-real-ip, cf-connecting-ip). More tests for the database error helpers.

## 0.1.1

### Patch Changes

- 9b9ac7f: The repository moved to github.com/mohammed-bageri/tatara (was tatara-cli); package metadata and docs point there.

## 0.1.0

### Minor Changes

- 855ba4f: `@tatara/ai`: one AI client over Gemini and OpenAI. `createAI({ providers, default, fallback, cooldownMs, logger, pricing })` with `generateText` (system, JSON mode, native PDF/image input, model, temperature, max tokens), `generateJson` (tolerant parse, optional schema) and `embed`. Falls back only on exhaustion errors (quota, billing, model unavailable) and tries an exhausted provider last for a cooldown window; reports who answered, usage and an estimated cost from an extensible pricing table. Typed `AIError` with `code` and `kind` (exhaustion, safety, auth, other). `@google/genai` and `openai` are optional peers. New `ai` add-on: `src/core/ai/index.ts` and the `AI_*`, `GEMINI_API_KEY` and `OPENAI_API_KEY` env vars.
