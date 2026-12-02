import { createHash } from "node:crypto";
import type { CoreLogger } from "@tatara/core";
import type { Context, MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import { AppError, ConflictError, ValidationError } from "./errors.ts";

/** Where keys live; `cache` from `@tatara/cache` is one (shared by every replica with Redis). */
export interface IdempotencyStore {
	/** sets only when absent; true when this call set it */
	add<T>(key: string, value: T, options: { ttlMs: number }): Promise<boolean>;
	get<T>(key: string): Promise<T | null>;
	set<T>(key: string, value: T, options: { ttlMs: number }): Promise<void>;
	del(...keys: string[]): Promise<void>;
}

type Pending = { state: "pending"; fingerprint: string };
type Done = {
	state: "done";
	fingerprint: string;
	status: number;
	headers: [string, string][];
	/** base64 */
	body: string;
};
type IdempotencyRecord = Pending | Done;

export interface IdempotencyOptions {
	store: IdempotencyStore;
	/**
	 * Whose key it is, e.g. the principal's id; the same key from two callers never meets. Null
	 * handles the request without idempotency.
	 */
	scope: (c: Context) => string | null | undefined | Promise<string | null | undefined>;
	/** how long a finished response is replayed (default 24 h) */
	ttlMs?: number;
	/** how long a request in flight holds its key, so a crashed one does not block it forever (default 60 s) */
	lockMs?: number;
	/** 400 without an Idempotency-Key header; by default such requests run as usual */
	required?: boolean;
	/** responses larger than this are not stored (default 1 MiB) */
	maxBodyBytes?: number;
	/** default "idempotency" */
	name?: string;
}

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const KEY = /^[\x21-\x7e]{1,255}$/;
// per-request headers that must not be replayed
const NOT_REPLAYED = new Set(["set-cookie", "x-request-id", "date", "content-length"]);

/** 409: a request with this key is still running. */
export class IdempotencyInFlightError extends ConflictError {
	constructor() {
		super("A request with this Idempotency-Key is still in progress", {
			code: "IDEMPOTENCY_IN_FLIGHT",
		});
	}
}

/** 422: the key was used before with a different request. */
export class IdempotencyMismatchError extends AppError {
	constructor() {
		super(
			422,
			"IDEMPOTENCY_KEY_REUSED",
			"This Idempotency-Key was used with a different request",
			undefined,
			true,
		);
	}
}

async function fingerprintOf(c: Context): Promise<string> {
	const body = new Uint8Array(await c.req.arrayBuffer());
	return createHash("sha256")
		.update(`${c.req.method} ${c.req.path}\n`)
		.update(body)
		.digest("base64url");
}

function replay(record: Done): Response {
	const headers = new Headers(record.headers);
	headers.set("idempotent-replayed", "true");
	const body = record.body === "" ? null : Buffer.from(record.body, "base64");
	return new Response(body, { status: record.status, headers });
}

/**
 * `Idempotency-Key` for POST/PUT/PATCH/DELETE: the first request with a key runs and its response
 * (status, headers, body) is kept for `ttlMs`; a retry with the same key and body gets that
 * response again (`Idempotent-Replayed: true`). The same key while the first still runs is 409
 * IDEMPOTENCY_IN_FLIGHT; with a different method, path or body, 422 IDEMPOTENCY_KEY_REUSED.
 * 5xx responses are not kept, so the request can be retried. A failing store lets the request run.
 */
export function idempotency(options: IdempotencyOptions): MiddlewareHandler {
	const ttlMs = options.ttlMs ?? 24 * 60 * 60 * 1000;
	const lockMs = options.lockMs ?? 60_000;
	const maxBodyBytes = options.maxBodyBytes ?? 1024 * 1024;
	const name = options.name ?? "idempotency";
	return createMiddleware(async (c, next) => {
		if (!UNSAFE.has(c.req.method)) return next();
		const key = c.req.header("idempotency-key");
		if (key === undefined) {
			if (options.required) throw new ValidationError("Idempotency-Key header is required");
			return next();
		}
		if (!KEY.test(key))
			throw new ValidationError("Idempotency-Key must be 1-255 visible characters");
		const who = await options.scope(c);
		if (!who) return next();
		const log = c.get("logger") as CoreLogger | undefined;
		// hashed as a JSON tuple: parts may contain ":", so plain joining could let callers' keys meet
		const storeKey = `${name}:${createHash("sha256")
			.update(JSON.stringify([name, who, key]))
			.digest("base64url")}`;
		const fingerprint = await fingerprintOf(c);

		let claimed: boolean;
		try {
			claimed = await claim(options.store, storeKey, fingerprint, lockMs);
		} catch (err) {
			if (err instanceof AppError) throw err;
			log?.warn({ err }, "idempotency store unavailable, handling the request without it");
			return next();
		}
		if (!claimed) {
			const record = await options.store.get<IdempotencyRecord>(storeKey);
			if (record && record.fingerprint !== fingerprint) throw new IdempotencyMismatchError();
			if (record?.state === "done") return replay(record);
			throw new IdempotencyInFlightError();
		}

		try {
			await next();
		} catch (err) {
			await options.store.del(storeKey).catch(() => undefined);
			throw err;
		}
		try {
			const res = c.res;
			const body = res.status < 500 ? await boundedBody(res, maxBodyBytes) : undefined;
			if (body === undefined) {
				await options.store.del(storeKey);
				return;
			}
			const headers = [...res.headers].filter(([h]) => !NOT_REPLAYED.has(h.toLowerCase()));
			const done: Done = {
				state: "done",
				fingerprint,
				status: res.status,
				headers,
				body: Buffer.from(body).toString("base64"),
			};
			await options.store.set(storeKey, done, { ttlMs });
		} catch (err) {
			log?.warn({ err }, "could not keep the idempotent response");
			await options.store.del(storeKey).catch(() => undefined);
		}
	});
}

/**
 * The response body when it fits in `max` bytes; undefined for larger ones (reading stops at the
 * cap) and for event streams, which never end on their own.
 */
async function boundedBody(res: Response, max: number): Promise<Uint8Array | undefined> {
	if (res.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream"))
		return undefined;
	const declared = Number(res.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > max) return undefined;
	if (!res.body) return new Uint8Array();
	const reader = res.clone().body?.getReader();
	if (!reader) return new Uint8Array();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > max) {
			// not awaited: a tee branch's cancel settles only once the response's own branch is read too
			reader.cancel().catch(() => undefined);
			return undefined;
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks);
}

/** True when this request holds the key now; throws when the stored record is another request's. */
async function claim(
	store: IdempotencyStore,
	key: string,
	fingerprint: string,
	lockMs: number,
): Promise<boolean> {
	const pending: Pending = { state: "pending", fingerprint };
	if (await store.add(key, pending, { ttlMs: lockMs })) return true;
	// the record may have expired between add and get: one more try
	if ((await store.get(key)) === null) return store.add(key, pending, { ttlMs: lockMs });
	return false;
}

/** An in-process store, for tests and single-instance apps. */
export function memoryIdempotencyStore(): IdempotencyStore {
	const entries = new Map<string, { value: string; expires: number }>();
	const live = (key: string) => {
		const entry = entries.get(key);
		if (entry && entry.expires <= Date.now()) entries.delete(key);
		return entries.get(key);
	};
	return {
		async add(key, value, { ttlMs }) {
			if (live(key)) return false;
			entries.set(key, { value: JSON.stringify(value), expires: Date.now() + ttlMs });
			return true;
		},
		async get(key) {
			const entry = live(key);
			return entry ? JSON.parse(entry.value) : null;
		},
		async set(key, value, { ttlMs }) {
			entries.set(key, { value: JSON.stringify(value), expires: Date.now() + ttlMs });
		},
		async del(...keys) {
			for (const key of keys) entries.delete(key);
		},
	};
}
