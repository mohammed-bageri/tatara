import { randomBytes } from "node:crypto";
import type { Server as HttpServer } from "node:http";
import { type CoreLogger, onShutdown, withTimeout } from "@tatara/core";
import type { Redis } from "ioredis";
import { Server, type Socket } from "socket.io";
import type { z } from "zod";
import {
	type ChannelDefinition,
	type ChannelParams,
	channelName,
	channelRoom,
	createEnvelope,
	type DenyCode,
	type DisconnectReason,
	matchChannel,
	ORG_CHANNEL,
	orgRoom,
	type PresenceAck,
	type PresenceEvent,
	type SocketIdentity,
	type SubscribeAck,
	type UnsubscribedNotice,
	userChannel,
	userRoom,
	validateChannels,
	WIRE_CLOSED_EVENT,
	WIRE_EVENT,
	WIRE_PRESENCE_EVENT,
	WIRE_UNSUBSCRIBED_EVENT,
} from "./channels.ts";
import { createMetrics, type RealtimeMeter } from "./metrics.ts";
import { memoryPresence, memoryReplay, redisPresence, redisReplay } from "./stores.ts";

/** Where tickets live: `cache` from `@tatara/cache` is one (its add and take). */
export interface TicketStore {
	add(key: string, value: SocketIdentity, options: { ttlMs: number }): Promise<boolean>;
	take(key: string): Promise<SocketIdentity | null>;
}

export interface RealtimeOptions {
	/** "noop" turns every publish into nothing and attach into a no-op (tests, apps without sockets) */
	driver: "socketio" | "noop";
	/** "redis" shares rooms across api processes and lets other processes publish */
	adapter: { kind: "memory" } | { kind: "redis"; redis: () => Redis };
	tickets: TicketStore;
	ticketTtlMs?: number;
	path?: string;
	/** the same check the HTTP app's CORS makes (corsOrigin from @tatara/http) */
	allowOrigin(origin: string): boolean;
	/**
	 * Refuse a handshake with no Origin header (default false). Browsers always send one; mobile
	 * apps, scripts and server-side clients don't, and their ticket still authenticates them.
	 */
	requireOrigin?: boolean;
	/** default ["websocket"]; "polling" needs sticky sessions at the proxy with several processes */
	transports?: ("websocket" | "polling")[];
	/**
	 * Sockets one user may hold in one org on this process (default 10, 0: no cap). Past it the new
	 * socket gets `rt:closed { reason: "too_many_connections" }` and is closed.
	 */
	maxSocketsPerUser?: number;
	/** Largest frame a client may send (default 8 KB): clients only send subscribe/unsubscribe. */
	maxFrameBytes?: number;
	maxSubscriptionsPerSocket?: number;
	/**
	 * How long a socket lives before the server closes it (default 15 min ±10%, 0: forever). The
	 * client gets `rt:closed { reason: "session_invalid" }` and reconnects with a new ticket, so a
	 * user who lost access is checked again.
	 */
	maxSocketLifetimeMs?: number;
	/** Longest a publish waits for the adapter before giving up and logging (default 1000 ms). */
	publishTimeoutMs?: number;
	/** Checks a channel's `permission` on subscribe; required when a channel declares one. */
	checkPermission?(who: SocketIdentity, permission: string): Promise<boolean> | boolean;
	/** Checks a channel's `feature` against the org's plan; required when a channel declares one. */
	featureAllowed?(orgId: string, feature: string): Promise<boolean> | boolean;
	/** Records the counters on it too, e.g. `metrics.getMeter("app.realtime")` from @opentelemetry/api. */
	meter?: RealtimeMeter;
	/**
	 * How long a presence entry lives without a refresh (default 60 s; refreshed every third of it):
	 * the members a crashed process held drop out after this, without a leave event.
	 */
	presenceTtlMs?: number;
	/**
	 * Replay buffers: the last `size` events (default 100) of each channel declaring `replay: true`,
	 * kept `ttlMs` (default 5 min) after its last publish. `user` / `org` buffer the built-in
	 * channels too (a client asks with `emit("replay", { channel, since }, ack)`).
	 */
	replay?: { size?: number; ttlMs?: number; user?: boolean; org?: boolean };
	/**
	 * Re-runs every socket's subscription checks this often (default 0: only on `recheck`), so access
	 * lost without a `recheck` ends before the socket's lifetime does.
	 */
	recheckIntervalMs?: number;
	/** prefix of the presence and replay keys in Redis (default "tatara:rt:") */
	keyPrefix?: string;
	logger: CoreLogger;
}

/**
 * What `recheck` re-authorizes: the shape of `@tatara/authz`'s `onInvalidate` event, so
 * `onInvalidate: (event) => realtime.recheck(event)` wires it.
 */
export type RecheckScope =
	| { kind: "member"; userId: string; orgId?: string }
	| { kind: "org"; orgId: string }
	| { kind: "all" };

/** Whose sockets `leaveChannel` takes out: a user's in one org, or one socket (from `server()`). */
export type LeaveTarget = SocketIdentity | { id: string; data: { who?: SocketIdentity } };

export interface RealtimeHealth {
	/** "disabled" with the noop driver: off on purpose, not a readiness failure */
	status: "healthy" | "unhealthy" | "disabled";
	driver: "socketio" | "noop";
	adapter?: "redis" | "memory";
	/** sockets held by this process */
	connections?: number;
	detail?: { attached: boolean; closed: boolean };
	error?: string;
}

type Emitter = {
	to(room: string): { emit(event: string, payload: unknown): unknown };
	in(room: string): {
		disconnectSockets(close?: boolean): unknown;
		socketsLeave(room: string): unknown;
	};
	serverSideEmit(event: string, ...args: unknown[]): unknown;
};

const NOOP: Emitter = {
	to: () => ({ emit: () => true }),
	in: () => ({ disconnectSockets: () => undefined, socketsLeave: () => undefined }),
	serverSideEmit: () => undefined,
};

/** Sent between api processes (socket.io server-side events) to re-run their sockets' checks. */
const RECHECK_EVENT = "tatara:rt:recheck";

/**
 * `live` is false when the event goes nowhere (noop, closed, or detached without Redis); `redis` is
 * the connection that also serves presence and replay commands.
 */
type Target = { emitter: Emitter; flush: () => Promise<unknown>; live: boolean; redis?: Redis };

/** One socket on this process: who it is and the channels it joined (name → room). */
interface Session {
	socket: Socket;
	who: SocketIdentity;
	joined: Map<string, string>;
	/** set on "disconnecting": its rooms are being left because it is closing */
	closing: boolean;
	/** bumped when a recheck starts: a subscribe authorized across one authorizes again */
	generation: number;
}

/**
 * The emitter publishes and drops the promise: wrapped, a failed publish can't become an unhandled
 * rejection (the PING after it reports the failure instead).
 */
function quietPublish(client: Redis): Redis {
	return new Proxy(client, {
		get(target, key, receiver) {
			if (key === "publish")
				return (...args: Parameters<Redis["publish"]>) => {
					const sent = target.publish(...args);
					sent.catch(() => {});
					return sent;
				};
			const value = Reflect.get(target, key, receiver);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

// biome-ignore lint/suspicious/noExplicitAny: channels with any params and events
type AnyChannel = ChannelDefinition<string, any>;

/** The app's realtime: attach it to the api server; publish from anywhere. */
export function createRealtime(options: RealtimeOptions) {
	// the channel checks: from the options, or from attach() when only the api has them
	const checks = {
		checkPermission: options.checkPermission,
		featureAllowed: options.featureAllowed,
	};
	const ttlMs = options.ticketTtlMs ?? 60_000;
	const log = options.logger;
	const metrics = createMetrics(options.meter);
	let io: Server | undefined;
	let emitter: Promise<Target> | undefined;
	let channels: readonly AnyChannel[] = [];
	let closed = false;
	/** every Redis connection this instance opened, so close() and health() see them all */
	const redisClients: Redis[] = [];
	const socketsByUser = new Map<string, Set<string>>();
	const shutdownRegistered = { drain: false, close: false };
	// close() is idempotent, so an app that calls it in its own shutdown order can keep these hooks.
	// Attached, the sockets close in the drain phase, before the HTTP server waits on them; a
	// publish-only process keeps its Redis connection until the work that publishes has drained.
	const registerShutdown = (phase: "drain" | "close") => {
		if (shutdownRegistered[phase]) return;
		shutdownRegistered[phase] = true;
		onShutdown("realtime", close, { phase });
	};
	const redisClient = (factory: () => Redis) => {
		const client = factory();
		redisClients.push(client);
		return client;
	};

	const sessions = new Map<string, Session>();
	/** a room's channel, for presence: set when a socket here joins it, dropped with the room */
	const rooms = new Map<string, { channel: string; definition: AnyChannel }>();
	const timers = new Set<ReturnType<typeof setInterval>>();
	/** presence writes in flight: close() waits for them before it quits Redis */
	const inflight = new Set<Promise<unknown>>();
	const track = (work: Promise<unknown>) => {
		inflight.add(work);
		void work.finally(() => inflight.delete(work));
	};
	/** the attached server's command connection (the adapter's publisher) */
	let attachedRedis: Redis | undefined;
	const done = async () => {};
	const NOWHERE: Target = { emitter: NOOP, flush: done, live: false };
	/** where a publish goes: the attached server, else Redis (other processes), else nowhere */
	const target = (): Promise<Target> => {
		if (options.driver === "noop" || closed) return Promise.resolve(NOWHERE);
		if (io)
			return Promise.resolve({
				emitter: io as unknown as Emitter,
				flush: done,
				live: true,
				...(attachedRedis ? { redis: attachedRedis } : {}),
			});
		const adapter = options.adapter;
		if (adapter.kind !== "redis") return Promise.resolve(NOWHERE);
		if (emitter) return emitter;
		const created = import("@socket.io/redis-emitter").then(({ Emitter }) => {
			const client = redisClient(adapter.redis);
			registerShutdown("close");
			// the emitter publishes without waiting; a PING on the same connection answers only after
			// what came before it went out, so a process may exit once a publish resolves
			return {
				emitter: new Emitter(quietPublish(client)) as unknown as Emitter,
				flush: () => client.ping(),
				live: true,
				redis: client,
			};
		});
		emitter = created;
		// a failed import or connection is tried again on the next publish, not cached for good
		created.catch(() => {
			if (emitter === created) emitter = undefined;
		});
		return created;
	};
	const publishTimeoutMs = options.publishTimeoutMs ?? 1000;
	const keyPrefix = options.keyPrefix ?? "tatara:rt:";
	const redisCommands = async (): Promise<Redis> => {
		// the attached server's connection still serves the presence cleanup while close() runs
		if (attachedRedis) return attachedRedis;
		const t = await target();
		if (!t.redis) throw new Error("realtime has no Redis connection");
		return t.redis;
	};
	const shared = options.adapter.kind === "redis";
	const presenceStore = shared ? redisPresence(redisCommands, keyPrefix) : memoryPresence();
	const replayStore = shared ? redisReplay(redisCommands, keyPrefix) : memoryReplay();
	const presenceTtlMs = options.presenceTtlMs ?? 60_000;
	const replaySize = options.replay?.size ?? 100;
	const replayTtlMs = options.replay?.ttlMs ?? 5 * 60 * 1000;
	// never throws: a realtime failure must not fail the work that published
	const send = async (
		fn: (emitter: Emitter) => unknown,
		context: Record<string, unknown>,
	): Promise<"sent" | "failed" | "nowhere"> => {
		let t: Target;
		try {
			t = await target();
			if (!t.live) return "nowhere";
			fn(t.emitter);
		} catch (err) {
			log.error({ err, ...context }, "realtime publish failed");
			return "failed";
		}
		try {
			await withTimeout(t.flush(), publishTimeoutMs, () => new Error("publish flush timeout"));
		} catch (err) {
			log.warn({ err, ...context }, "realtime publish flush failed");
			return "failed";
		}
		return "sent";
	};
	const publish = async (
		orgId: string,
		room: string,
		ch: string,
		ev: string,
		data: unknown,
		replay = false,
	) => {
		const envelope = createEnvelope(ch, ev, data);
		const context = { orgId, channel: ch, event: ev };
		// buffered before it goes out: a client resuming right after sees it in one or the other
		if (replay && options.driver !== "noop" && !closed) {
			try {
				await withTimeout(
					replayStore.append(room, envelope, replaySize, replayTtlMs),
					publishTimeoutMs,
				);
			} catch (err) {
				log.warn({ err, ...context }, "realtime replay buffer write failed");
			}
		}
		const sent = await send((e) => e.to(room).emit(WIRE_EVENT, envelope), context);
		if (sent !== "nowhere") metrics.published(sent === "sent");
	};
	const disconnect = async (orgId: string, room: string, reason: DisconnectReason) => {
		const sent = await send(
			(e) => {
				e.to(room).emit(WIRE_CLOSED_EVENT, { reason });
				e.in(room).disconnectSockets(true);
			},
			{ orgId, reason },
		);
		if (sent === "sent") metrics.disconnected(reason);
	};

	async function issueTicket(
		who: SocketIdentity,
	): Promise<{ ticket: string; expiresInMs: number }> {
		const ticket = `rt_${randomBytes(24).toString("base64url")}`;
		await options.tickets.add(`realtime:ticket:${ticket}`, who, { ttlMs });
		return { ticket, expiresInMs: ttlMs };
	}

	async function redeem(ticket: unknown): Promise<SocketIdentity | null> {
		if (typeof ticket !== "string" || !ticket.startsWith("rt_")) return null;
		let who: Partial<SocketIdentity> | null;
		try {
			who = await options.tickets.take(`realtime:ticket:${ticket}`);
		} catch (err) {
			log.error({ err }, "realtime ticket lookup failed, refusing the socket");
			return null;
		}
		if (!who) return null;
		if (!who.userId || !who.orgId) {
			log.error("realtime ticket has no userId or orgId, refusing the socket");
			return null;
		}
		return who as SocketIdentity;
	}

	type Decision = { ok: true; room: string; pattern: string } | { ok: false; code: DenyCode };

	/** feature, then permission, then the channel's own check; an error denies */
	async function authorizeSubscribe(who: SocketIdentity, name: string): Promise<Decision> {
		let definition: AnyChannel | undefined;
		let params: Record<string, string> | null = null;
		for (const d of channels) {
			params = matchChannel(d.name, name);
			if (params) {
				definition = d;
				break;
			}
		}
		if (!definition || !params) return { ok: false, code: "CHANNEL_UNKNOWN" };
		try {
			if (
				definition.feature !== undefined &&
				!(await checks.featureAllowed?.(who.orgId, definition.feature))
			)
				return { ok: false, code: "ENTITLEMENT_DENIED" };
			if (
				definition.permission !== undefined &&
				!(await checks.checkPermission?.(who, definition.permission))
			)
				return { ok: false, code: "PERMISSION_DENIED" };
			if (definition.authorize && !(await definition.authorize(who, params)))
				return { ok: false, code: "FORBIDDEN" };
		} catch (err) {
			log.error(
				{ err, channel: name, userId: who.userId, orgId: who.orgId },
				"realtime subscribe check failed, denying",
			);
			return { ok: false, code: "FORBIDDEN" };
		}
		return {
			ok: true,
			room: channelRoom(who.orgId, definition.name, name),
			pattern: definition.name,
		};
	}

	const inScope = (who: SocketIdentity, scope: RecheckScope) =>
		scope.kind === "all" ||
		(scope.kind === "org" && who.orgId === scope.orgId) ||
		(scope.kind === "member" &&
			who.userId === scope.userId &&
			(scope.orgId === undefined || who.orgId === scope.orgId));

	/**
	 * Authorizes every channel of this process's sockets in `scope` again, one socket at a time, and
	 * takes each socket out of the ones now denied (`rt:unsubscribed { channel, code }`).
	 */
	async function recheckLocal(scope: RecheckScope): Promise<number> {
		let left = 0;
		const targets = [...sessions.values()].filter(
			(session) => !session.closing && inScope(session.who, scope),
		);
		// before any await: a subscribe already past its check sees the bump and checks again
		for (const session of targets) session.generation++;
		for (const session of targets) {
			for (const [name, room] of [...session.joined]) {
				const decision = await authorizeSubscribe(session.who, name);
				if (decision.ok || session.closing || session.joined.get(name) !== room) continue;
				session.joined.delete(name);
				session.socket.emit(WIRE_UNSUBSCRIBED_EVENT, {
					channel: name,
					code: decision.code,
				} satisfies UnsubscribedNotice);
				await session.socket.leave(room);
				left++;
			}
		}
		if (left > 0) log.info({ scope, left }, "realtime recheck left denied channels");
		return left;
	}

	const allowed = (origin: string | undefined) =>
		origin ? options.allowOrigin(origin) : !options.requireOrigin;

	async function attach(
		server: HttpServer,
		opts: {
			channels?: readonly AnyChannel[];
			/** the checks a channel's permission and feature need, when the app has them only here (its modules) */
			checkPermission?: RealtimeOptions["checkPermission"];
			featureAllowed?: RealtimeOptions["featureAllowed"];
		} = {},
	): Promise<void> {
		if (options.driver === "noop") return;
		if (io) throw new Error("realtime is already attached");
		if (closed) throw new Error("realtime is closed");
		if (opts.checkPermission) checks.checkPermission = opts.checkPermission;
		if (opts.featureAllowed) checks.featureAllowed = opts.featureAllowed;
		const list = opts.channels ?? [];
		validateChannels(list);
		for (const channel of list) {
			if (channel.permission !== undefined && !checks.checkPermission)
				throw new Error(`Channel "${channel.name}" has a permission but no checkPermission is set`);
			if (channel.feature !== undefined && !checks.featureAllowed)
				throw new Error(`Channel "${channel.name}" has a feature but no featureAllowed is set`);
		}
		channels = list;
		// everything that can fail or wait happens before the server listens for sockets: no socket
		// ever connects past the ticket check
		const adapter = await (options.adapter.kind === "redis"
			? (async (redis) => {
					const { createAdapter } = await import("@socket.io/redis-adapter");
					const pub = redisClient(redis);
					attachedRedis = pub;
					const sub = redisClient(() => pub.duplicate());
					return createAdapter(pub, sub);
				})(options.adapter.redis)
			: undefined);
		// after an await on purpose: @tatara/http registers its server's hook right after onServer
		// returns, and hooks run last-registered first, so the sockets close before the server waits
		// on them
		registerShutdown("drain");
		const path = options.path ?? "/realtime";
		const server_ = new Server(server, {
			path,
			transports: options.transports ?? ["websocket"],
			serveClient: false,
			perMessageDeflate: false,
			maxHttpBufferSize: options.maxFrameBytes ?? 8 * 1024,
			// browsers send Origin on the upgrade; CORS headers alone wouldn't stop it
			allowRequest: (req, cb) => {
				if (closed) return cb(null, false);
				const ok = allowed(req.headers.origin);
				if (!ok) metrics.rejected("origin");
				cb(null, ok);
			},
			cors: { origin: (origin, cb) => cb(null, allowed(origin)), credentials: true },
			...(adapter ? { adapter } : {}),
		});
		server_.use(async (socket, next) => {
			const ticket = (socket.handshake.auth as { ticket?: unknown } | undefined)?.ticket;
			if (typeof ticket !== "string" || ticket.length === 0) {
				metrics.rejected("no_ticket");
				return next(new Error("unauthorized"));
			}
			const who = await redeem(ticket);
			if (!who) {
				metrics.rejected("bad_ticket");
				return next(new Error("unauthorized"));
			}
			socket.data.who = who;
			next();
		});
		const maxSubscriptions = options.maxSubscriptionsPerSocket ?? 50;
		const lifetimeMs = options.maxSocketLifetimeMs ?? 15 * 60 * 1000;
		const maxSockets = options.maxSocketsPerUser ?? 10;
		const byPattern = new Map(list.map((channel) => [channel.name, channel]));
		const presenceEvent = (ch: string, type: PresenceEvent["type"], userId: string) =>
			({ ch, type, userId, ts: Date.now() }) satisfies PresenceEvent;
		// every way a socket enters or leaves a room passes the adapter: subscribe, unsubscribe,
		// disconnect, leaveChannel and recheck, from this process or (through Redis) another
		const roomsAdapter = server_.of("/").adapter;
		roomsAdapter.on("join-room", (room: string, id: string) => {
			const channel = rooms.get(room);
			const session = sessions.get(id);
			if (!channel?.definition.presence || !session) return;
			track(
				presenceStore
					.join(room, session.who.userId, id, presenceTtlMs)
					.then((first) => {
						if (first)
							server_
								.to(room)
								.emit(
									WIRE_PRESENCE_EVENT,
									presenceEvent(channel.channel, "join", session.who.userId),
								);
					})
					.catch((err: unknown) => log.warn({ err, room }, "realtime presence join failed")),
			);
		});
		roomsAdapter.on("leave-room", (room: string, id: string) => {
			const channel = rooms.get(room);
			const session = sessions.get(id);
			if (!channel || !session) return;
			// still listed: the server took it out (leaveChannel), not the client or a recheck
			if (session.joined.get(channel.channel) === room) {
				session.joined.delete(channel.channel);
				if (!session.closing)
					session.socket.emit(WIRE_UNSUBSCRIBED_EVENT, {
						channel: channel.channel,
					} satisfies UnsubscribedNotice);
			}
			if (!channel.definition.presence) return;
			track(
				presenceStore
					.leave(room, session.who.userId, id)
					.then((last) => {
						if (last)
							server_
								.to(room)
								.emit(
									WIRE_PRESENCE_EVENT,
									presenceEvent(channel.channel, "leave", session.who.userId),
								);
					})
					.catch((err: unknown) => log.warn({ err, room }, "realtime presence leave failed")),
			);
		});
		roomsAdapter.on("delete-room", (room: string) => {
			rooms.delete(room);
		});
		const presenceRefresh = setInterval(
			() => {
				const entries: { room: string; userId: string; socketId: string }[] = [];
				for (const [socketId, session] of sessions)
					for (const room of session.joined.values())
						if (rooms.get(room)?.definition.presence)
							entries.push({ room, userId: session.who.userId, socketId });
				presenceStore
					.refresh(entries, presenceTtlMs)
					.catch((err: unknown) => log.warn({ err }, "realtime presence refresh failed"));
			},
			Math.max(1000, Math.floor(presenceTtlMs / 3)),
		);
		presenceRefresh.unref?.();
		timers.add(presenceRefresh);
		const recheckEvery = options.recheckIntervalMs ?? 0;
		if (recheckEvery > 0) {
			let running = false;
			const timer = setInterval(() => {
				if (running) return;
				running = true;
				void recheckLocal({ kind: "all" }).finally(() => {
					running = false;
				});
			}, recheckEvery);
			timer.unref?.();
			timers.add(timer);
		}
		if (shared)
			server_.on(RECHECK_EVENT, (scope: RecheckScope) => {
				void recheckLocal(scope);
			});
		/** the room of a channel this socket may read: its own user channel, "org", or one it joined */
		const readable = (session: Session, name: string) => {
			if (name === userChannel(session.who.userId))
				return { room: userRoom(session.who), replay: options.replay?.user === true };
			if (name === ORG_CHANNEL)
				return { room: orgRoom(session.who.orgId), replay: options.replay?.org === true };
			const room = session.joined.get(name);
			const channel = room ? rooms.get(room) : undefined;
			return room ? { room, replay: channel?.definition.replay === true } : undefined;
		};
		/** sends what the socket missed after `since`, straight to it */
		const replayTo = async (session: Session, room: string, since: string) => {
			const { envelopes, gap } = await replayStore.since(room, since);
			for (const envelope of envelopes) session.socket.emit(WIRE_EVENT, envelope);
			return { replayed: envelopes.length, gap };
		};
		server_.on("connection", (socket) => {
			const who = socket.data.who as SocketIdentity;
			const key = userRoom(who);
			const open = socketsByUser.get(key) ?? new Set<string>();
			if (maxSockets > 0 && open.size >= maxSockets) {
				// per process: across n processes a user can hold n × the cap, still bounded
				log.warn(
					{ userId: who.userId, orgId: who.orgId, open: open.size },
					"realtime per-user socket cap reached, closing the new socket",
				);
				metrics.rejected("too_many_connections");
				socket.emit(WIRE_CLOSED_EVENT, { reason: "too_many_connections" });
				socket.disconnect(true);
				return;
			}
			open.add(socket.id);
			socketsByUser.set(key, open);
			metrics.opened();
			const joined = new Map<string, string>();
			const session: Session = { socket, who, joined, closing: false, generation: 0 };
			sessions.set(socket.id, session);
			socket.on("disconnecting", () => {
				session.closing = true;
			});
			socket.on("disconnect", () => {
				metrics.closed();
				sessions.delete(socket.id);
				open.delete(socket.id);
				if (open.size === 0 && socketsByUser.get(key) === open) socketsByUser.delete(key);
			});
			void socket.join([userRoom(who), orgRoom(who.orgId)]);
			if (lifetimeMs > 0) {
				// jittered so the sockets opened during a deploy don't all reconnect in one burst
				const jittered = lifetimeMs * (1 + 0.1 * (Math.random() * 2 - 1));
				const expire = setTimeout(() => {
					metrics.disconnected("session_invalid");
					socket.emit(WIRE_CLOSED_EVENT, { reason: "session_invalid" });
					socket.disconnect(true);
				}, jittered);
				socket.on("disconnect", () => clearTimeout(expire));
			}
			// subscriptions being authorized count toward the cap, so a burst can't pass it
			let pending = 0;
			socket.on("subscribe", async (input: unknown, ack?: (r: SubscribeAck) => void) => {
				const reply = (r: SubscribeAck) => {
					metrics.subscribed(r.ok ? "allowed" : (r.code ?? "FORBIDDEN"));
					if (typeof ack === "function") ack(r);
				};
				// a name, or { channel, since } to also get what was published after `since`
				const request =
					typeof input === "object" && input !== null
						? (input as { channel?: unknown; since?: unknown })
						: { channel: input };
				const name = typeof request.channel === "string" ? request.channel : "";
				const since =
					typeof request.since === "string" && request.since ? request.since : undefined;
				if (!name) return reply({ ok: false, channel: "", code: "CHANNEL_INVALID" });
				if (!joined.has(name)) {
					if (joined.size + pending >= maxSubscriptions)
						return reply({ ok: false, channel: name, code: "TOO_MANY_SUBSCRIPTIONS" });
					pending++;
					let decision: Decision = { ok: false, code: "FORBIDDEN" };
					try {
						// a recheck that ran meanwhile may have been for this very access: decide again
						for (let tries = 0; tries < 3; tries++) {
							const generation = session.generation;
							decision = await authorizeSubscribe(who, name);
							if (generation === session.generation) break;
							decision = { ok: false, code: "FORBIDDEN" };
						}
					} finally {
						pending--;
					}
					if (!decision.ok) return reply({ ok: false, channel: name, code: decision.code });
					if (!socket.connected) return;
					if (!joined.has(name)) {
						const definition = byPattern.get(decision.pattern) as AnyChannel;
						rooms.set(decision.room, { channel: name, definition });
						joined.set(name, decision.room);
						await socket.join(decision.room);
					}
				}
				const room = joined.get(name);
				if (!since || !room || !rooms.get(room)?.definition.replay)
					return reply({ ok: true, channel: name });
				try {
					reply({ ok: true, channel: name, ...(await replayTo(session, room, since)) });
				} catch (err) {
					log.warn({ err, channel: name }, "realtime replay read failed");
					reply({ ok: true, channel: name, replayed: 0, gap: true });
				}
			});
			socket.on("unsubscribe", async (channel: unknown, ack?: (r: SubscribeAck) => void) => {
				const name = typeof channel === "string" ? channel : "";
				const room = joined.get(name);
				if (room) {
					joined.delete(name);
					await socket.leave(room);
				}
				// leaving what you never joined is the state you asked for
				if (typeof ack === "function") ack({ ok: true, channel: name });
			});
			socket.on("replay", async (input: unknown, ack?: (r: SubscribeAck) => void) => {
				const request = (typeof input === "object" && input !== null ? input : {}) as {
					channel?: unknown;
					since?: unknown;
				};
				const name = typeof request.channel === "string" ? request.channel : "";
				const answer = (r: SubscribeAck) => {
					if (typeof ack === "function") ack(r);
				};
				const found = readable(session, name);
				if (!found) return answer({ ok: false, channel: name, code: "NOT_SUBSCRIBED" });
				if (!found.replay || typeof request.since !== "string" || !request.since)
					return answer({ ok: true, channel: name, replayed: 0 });
				try {
					answer({
						ok: true,
						channel: name,
						...(await replayTo(session, found.room, request.since)),
					});
				} catch (err) {
					log.warn({ err, channel: name }, "realtime replay read failed");
					answer({ ok: true, channel: name, replayed: 0, gap: true });
				}
			});
			socket.on("presence", async (channel: unknown, ack?: (r: PresenceAck) => void) => {
				const name = typeof channel === "string" ? channel : "";
				const answer = (r: PresenceAck) => {
					if (typeof ack === "function") ack(r);
				};
				const room = joined.get(name);
				if (!room || !rooms.get(room)?.definition.presence)
					return answer({ ok: false, channel: name, code: "NOT_SUBSCRIBED" });
				try {
					answer({ ok: true, channel: name, members: await presenceStore.members(room) });
				} catch (err) {
					log.warn({ err, channel: name }, "realtime presence read failed");
					answer({ ok: false, channel: name, code: "FORBIDDEN" });
				}
			});
		});
		io = server_;
		log.info({ path }, "realtime attached");
	}

	/**
	 * Closes this process's sockets and Redis connections, leaving the HTTP server it was attached
	 * to running (the app closes that, after). Idempotent; publishes after it are dropped.
	 */
	async function close(): Promise<void> {
		if (closed) return;
		closed = true;
		for (const timer of timers) clearInterval(timer);
		timers.clear();
		if (io) {
			// not io.close(): that closes the HTTP server too, which the app owns
			io.local.disconnectSockets(true);
			io.engine.close();
			io = undefined;
		}
		socketsByUser.clear();
		sessions.clear();
		rooms.clear();
		await Promise.allSettled([...inflight]);
		await Promise.all(
			redisClients.splice(0).map((client) =>
				client.quit().then(
					() => {},
					() => client.disconnect(),
				),
			),
		);
	}

	async function health(): Promise<RealtimeHealth> {
		if (options.driver === "noop") return { status: "disabled", driver: "noop" };
		const base = {
			driver: "socketio" as const,
			adapter: options.adapter.kind,
			connections: metrics.snapshot().connectionsOpen,
			detail: { attached: io !== undefined, closed },
		};
		if (closed) return { ...base, status: "unhealthy", error: "realtime is closed" };
		// a process that never attached publishes through Redis once it has, and is healthy before
		if (redisClients.some((client) => client.status !== "ready"))
			return { ...base, status: "unhealthy", error: "redis connection is not ready" };
		return { ...base, status: "healthy" };
	}

	return {
		issueTicket,
		attach,
		close,
		health,
		/** this process's counts since it started, e.g. for a readiness probe */
		metrics: metrics.snapshot,
		/**
		 * The socket.io server attached in this process; undefined before `attach`, after `close`, with
		 * the noop driver and in processes that only publish. Its adapter reaches every process.
		 */
		server: (): Server | undefined => io,
		/**
		 * Takes a user's sockets in the org (or one socket) out of one channel, leaving their other
		 * subscriptions alone; each gets `rt:unsubscribed { channel }`. Works from any process (through
		 * Redis when this one isn't attached). Never throws.
		 */
		async leaveChannel<P extends string>(
			target: LeaveTarget,
			channel: ChannelDefinition<P, Record<string, z.ZodType>>,
			params: ChannelParams<NoInfer<P>>,
		): Promise<void> {
			const who = "id" in target ? target.data.who : target;
			const context = { channel: channel.name, userId: who?.userId, orgId: who?.orgId };
			let room: string;
			try {
				if (!who?.orgId) throw new Error("the socket has no identity");
				const name = channelName(channel.name, (params ?? {}) as Record<string, string>);
				room = channelRoom(who.orgId, channel.name, name);
			} catch (err) {
				log.error({ err, ...context }, "realtime leaveChannel rejected");
				return;
			}
			const from = "id" in target ? target.id : userRoom(who);
			await send((e) => e.in(from).socketsLeave(room), context);
		},
		/**
		 * The users subscribed to a presence channel now, across every process. Empty with the noop
		 * driver, for a channel without `presence: true`, or when the store can't be read (logged).
		 */
		async presence<P extends string>(
			channel: ChannelDefinition<P, Record<string, z.ZodType>>,
			input: { orgId: string; params: ChannelParams<NoInfer<P>> },
		): Promise<string[]> {
			if (options.driver === "noop" || !channel.presence) return [];
			try {
				const name = channelName(channel.name, (input.params ?? {}) as Record<string, string>);
				return await withTimeout(
					presenceStore.members(channelRoom(input.orgId, channel.name, name)),
					publishTimeoutMs,
				);
			} catch (err) {
				log.warn(
					{ err, channel: channel.name, orgId: input.orgId },
					"realtime presence read failed",
				);
				return [];
			}
		},
		/**
		 * Authorizes the subscriptions of the sockets in `scope` again, on every api process, and takes
		 * them out of channels now denied. Pass it `@tatara/authz`'s `onInvalidate` events. Never throws.
		 */
		async recheck(scope: RecheckScope): Promise<void> {
			if (options.driver === "noop" || closed) return;
			if (io) {
				try {
					await recheckLocal(scope);
				} catch (err) {
					log.error({ err, scope }, "realtime recheck failed");
				}
			}
			// the other api processes, through Redis; with the memory adapter there are none
			if (shared) await send((e) => e.serverSideEmit(RECHECK_EVENT, scope), { scope });
		},
		/** every socket the user has open in the org; arrives on channel "user:<userId>" */
		async publishToUser(orgId: string, userId: string, event: string, payload: unknown) {
			await publish(
				orgId,
				userRoom({ orgId, userId }),
				userChannel(userId),
				event,
				payload,
				options.replay?.user === true,
			);
		},
		/** every socket in the org; arrives on channel "org" */
		async publishToOrg(orgId: string, event: string, payload: unknown) {
			await publish(
				orgId,
				orgRoom(orgId),
				ORG_CHANNEL,
				event,
				payload,
				options.replay?.org === true,
			);
		},
		/**
		 * Subscribers of one channel, typed by its definition. Never throws: a bad param, event or
		 * payload is logged and the event dropped.
		 */
		async publishTo<
			P extends string,
			E extends Record<string, z.ZodType>,
			Ev extends keyof E & string,
		>(
			channel: ChannelDefinition<P, E>,
			input: {
				orgId: string;
				params: ChannelParams<NoInfer<P>>;
				event: Ev;
				payload: z.input<E[Ev]>;
			},
		): Promise<void> {
			const context = { channel: channel.name, event: input.event, orgId: input.orgId };
			let name: string;
			let payload: unknown;
			try {
				if (!input.orgId) throw new Error("orgId is required");
				const schema = channel.events[input.event];
				if (!schema) throw new Error(`no event "${input.event}"`);
				const parsed = schema.safeParse(input.payload);
				if (!parsed.success) {
					if (options.driver !== "noop") metrics.published(false);
					log.error(
						{ ...context, issues: parsed.error.issues },
						"realtime payload does not match the channel's schema, event dropped",
					);
					return;
				}
				payload = parsed.data;
				name = channelName(channel.name, (input.params ?? {}) as Record<string, string>);
			} catch (err) {
				if (options.driver !== "noop") metrics.published(false);
				log.error({ err, ...context }, "realtime publish rejected, event dropped");
				return;
			}
			await publish(
				input.orgId,
				channelRoom(input.orgId, channel.name, name),
				name,
				input.event,
				payload,
				channel.replay === true,
			);
		},
		/** closes the user's sockets in the org after `rt:closed { reason }`; the client reconnects */
		async disconnectUser(orgId: string, userId: string, reason: DisconnectReason) {
			await disconnect(orgId, userRoom({ orgId, userId }), reason);
		},
		async disconnectOrg(orgId: string, reason: DisconnectReason) {
			await disconnect(orgId, orgRoom(orgId), reason);
		},
	};
}

export type Realtime = ReturnType<typeof createRealtime>;
