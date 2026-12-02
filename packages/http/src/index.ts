/** @tatara/http: plain Hono/OpenAPIHono setup, errors, the response envelope and docs. */
export {
	type CorsOriginOptions,
	type CreateAppOptions,
	type CreateRouterOptions,
	codeTranslator,
	corsOrigin,
	createApp,
	createRouter,
	defineRoutes,
	type ErrorMapper,
	type HandleErrorsOptions,
	type HttpEnv,
	handleErrors,
	mountRoutes,
	type RouteDefinition,
	requestContext,
	serveOpenApi,
} from "./app.ts";
export {
	type ClientIpOptions,
	clientIp,
	trustedClientIp,
	trustedProxyOptions,
	trustProxy,
	withClientIp,
} from "./client-ip.ts";
export { type CrossSiteOptions, rejectCrossSite } from "./cross-site.ts";
export * from "./cursor.ts";
export * from "./errors.ts";
export { type ConditionalOptions, etagMatches, jsonWithEtag, weakEtag } from "./etag.ts";
export {
	IdempotencyInFlightError,
	IdempotencyMismatchError,
	type IdempotencyOptions,
	type IdempotencyStore,
	idempotency,
	memoryIdempotencyStore,
} from "./idempotency.ts";
export { matchesSecret, type OriginSecretOptions, requireOriginSecret } from "./origin.ts";
export { idParamSchema, isUuid, uuidParams, uuidSchema } from "./params.ts";
export { type RateLimitCounter, type RateLimitOptions, rateLimit } from "./rate-limit.ts";
export { redactSecretPaths, type SecretPath } from "./redact.ts";
export * from "./response.ts";
export { startServer } from "./server.ts";
export { requestTimeout, type TimeoutOptions } from "./timeout.ts";
export {
	createValidationHook,
	type IssueLike,
	type ValidationHookOptions,
	validationError,
	validationHook,
} from "./validation.ts";
