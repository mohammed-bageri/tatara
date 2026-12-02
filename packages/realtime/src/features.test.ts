import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Redis } from "ioredis";
import { pino } from "pino";
import { io as connect, type Socket } from "socket.io-client";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
	type ChannelDefinition,
	createEnvelope,
	createRealtime,
	defineChannel,
	type PresenceAck,
	type PresenceEvent,
	type RealtimeEnvelope,
	type SocketIdentity,
	type SubscribeAck,
	type TicketStore,
	type UnsubscribedNotice,
} from "./index.ts";
import { memoryReplay } from "./stores.ts";

const logger = pino({ level: "silent" });
const REDIS_URL = process.env.TATARA_TEST_REDIS_URL;

function memoryTickets(): TicketStore {
	const map = new Map<string, SocketIdentity>();
	return {
		async add(key, value) {
			if (map.has(key)) return false;
			map.set(key, value);
			return true;
		},
		async take(key) {
			const value = map.get(key) ?? null;
			map.delete(key);
			return value;
		},
	};
}

/** who may follow which team; tests flip it to revoke access */
const members = new Map<string, Set<string>>();
const team = defineChannel({
	name: "team.{teamId}",
	description: "a team's room",
	events: { "note.added": z.object({ n: z.number() }) },
	presence: true,
	replay: true,
	authorize: (who, { teamId }) => members.get(teamId)?.has(who.userId) ?? false,
});
/** decides at once, answers when `gate` opens: a check that straddles a revoke */
let gate: Promise<void> = Promise.resolve();
const slow = defineChannel({
	name: "slow.{teamId}",
	description: "a slow row-level check",
	events: { ping: z.object({}) },
	authorize: async (who, { teamId }) => {
		const allowed = members.get(teamId)?.has(who.userId) ?? false;
		await gate;
		return allowed;
	},
});
const board = defineChannel({
	name: "board",
	description: "no presence, no replay",
	events: { moved: z.object({ n: z.number() }) },
});

const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
	for (const c of cleanups.splice(0).reverse()) await c();
	members.clear();
	gate = Promise.resolve();
});

type Options = Parameters<typeof createRealtime>[0];

async function serve(options: Partial<Options> = {}) {
	const realtime = createRealtime({
		driver: "socketio",
		adapter: { kind: "memory" },
		tickets: memoryTickets(),
		allowOrigin: () => true,
		logger,
		...options,
	});
	const server: Server = createServer();
	await realtime.attach(server, {
		// biome-ignore lint/suspicious/noExplicitAny: channels with any params and events
		channels: [team, slow, board] as ChannelDefinition<string, any>[],
	});
	await new Promise<void>((r) => server.listen(0, r));
	cleanups.push(() => new Promise((r) => server.close(r)));
	cleanups.push(() => realtime.close());
	return { realtime, url: `http://localhost:${(server.address() as AddressInfo).port}` };
}

type Served = Awaited<ReturnType<typeof serve>>;

async function socketOf({ realtime, url }: Served, who: SocketIdentity): Promise<Socket> {
	const { ticket } = await realtime.issueTicket(who);
	const socket = connect(url, {
		path: "/realtime",
		transports: ["websocket"],
		auth: { ticket },
		reconnection: false,
	});
	cleanups.push(() => socket.close());
	await new Promise<void>((resolve, reject) => {
		socket.on("connect", () => resolve());
		socket.on("connect_error", reject);
	});
	return socket;
}

const ask = <T>(socket: Socket, event: string, arg: unknown) =>
	new Promise<T>((resolve) => socket.emit(event, arg, resolve));
const subscribe = (socket: Socket, arg: unknown) => ask<SubscribeAck>(socket, "subscribe", arg);
/** every envelope the socket gets, from now on */
const collect = (socket: Socket) => {
	const got: RealtimeEnvelope[] = [];
	socket.on("rt", (envelope: RealtimeEnvelope) => got.push(envelope));
	return got;
};
const listen = <T>(socket: Socket, event: string) => {
	const got: T[] = [];
	socket.on(event, (payload: T) => got.push(payload));
	return got;
};
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));
/** waits for `done` (Redis round trips take what they take), up to 5 s */
const until = async (done: () => boolean) => {
	for (let waited = 0; !done() && waited < 5000; waited += 25) await settle(25);
};
const allow = (teamId: string, ...userIds: string[]) => members.set(teamId, new Set(userIds));
const note = (realtime: Served["realtime"], orgId: string, n: number) =>
	realtime.publishTo(team, {
		orgId,
		params: { teamId: "t1" },
		event: "note.added",
		payload: { n },
	});

describe("server access and leaveChannel", () => {
	it("exposes the attached socket.io server, and none before or after", async () => {
		const idle = createRealtime({
			driver: "socketio",
			adapter: { kind: "memory" },
			tickets: memoryTickets(),
			allowOrigin: () => true,
			logger,
		});
		expect(idle.server()).toBeUndefined();
		const served = await serve();
		await socketOf(served, { userId: "u1", orgId: "o1" });
		expect((await served.realtime.server()?.fetchSockets())?.length).toBe(1);
		await served.realtime.close();
		expect(served.realtime.server()).toBeUndefined();
	});

	it("takes a user's sockets out of one channel, leaving the rest, and lets them rejoin", async () => {
		const served = await serve();
		allow("t1", "u1");
		const a = await socketOf(served, { userId: "u1", orgId: "o1" });
		const b = await socketOf(served, { userId: "u1", orgId: "o1" });
		for (const s of [a, b]) {
			expect(await subscribe(s, "team.t1")).toMatchObject({ ok: true });
			expect(await subscribe(s, "board")).toMatchObject({ ok: true });
		}
		const notices = listen<UnsubscribedNotice>(a, "rt:unsubscribed");
		const got = collect(a);
		await served.realtime.leaveChannel({ userId: "u1", orgId: "o1" }, team, { teamId: "t1" });
		await settle();
		expect(notices).toEqual([{ channel: "team.t1" }]);
		await note(served.realtime, "o1", 1);
		await served.realtime.publishTo(board, {
			orgId: "o1",
			params: {},
			event: "moved",
			payload: { n: 2 },
		});
		await settle();
		expect(got.map((e) => e.ch)).toEqual(["board"]);
		// the server forgot the subscription too, so subscribing again joins again
		expect(await subscribe(a, "team.t1")).toMatchObject({ ok: true });
		await note(served.realtime, "o1", 3);
		await settle();
		expect(got.map((e) => e.ch)).toEqual(["board", "team.t1"]);
	});

	it("takes one socket out when given a socket from server()", async () => {
		const served = await serve();
		allow("t1", "u1");
		const a = await socketOf(served, { userId: "u1", orgId: "o1" });
		const b = await socketOf(served, { userId: "u1", orgId: "o1" });
		await subscribe(a, "team.t1");
		await subscribe(b, "team.t1");
		const [first] = (await served.realtime.server()?.fetchSockets()) ?? [];
		const target = first?.id === a.id ? a : b;
		const other = target === a ? b : a;
		await served.realtime.leaveChannel(first as never, team, { teamId: "t1" });
		const onTarget = collect(target);
		const onOther = collect(other);
		await note(served.realtime, "o1", 1);
		await settle();
		expect([onTarget.length, onOther.length]).toEqual([0, 1]);
	});

	it("never reaches another org's room of the same name", async () => {
		const served = await serve();
		allow("t1", "u1");
		const mine = await socketOf(served, { userId: "u1", orgId: "o1" });
		const theirs = await socketOf(served, { userId: "u1", orgId: "o2" });
		await subscribe(mine, "team.t1");
		await subscribe(theirs, "team.t1");
		await served.realtime.leaveChannel({ userId: "u1", orgId: "o2" }, team, { teamId: "t1" });
		const got = collect(mine);
		await note(served.realtime, "o1", 1);
		await settle();
		expect(got).toHaveLength(1);
	});
});

describe("presence", () => {
	it("announces a user's first join and last leave, and lists the members", async () => {
		const served = await serve();
		allow("t1", "u1", "u2");
		const watcher = await socketOf(served, { userId: "u1", orgId: "o1" });
		await subscribe(watcher, "team.t1");
		const events = listen<PresenceEvent>(watcher, "rt:presence");
		const u2a = await socketOf(served, { userId: "u2", orgId: "o1" });
		const u2b = await socketOf(served, { userId: "u2", orgId: "o1" });
		await subscribe(u2a, "team.t1");
		await subscribe(u2b, "team.t1");
		await settle();
		expect(events.map((e) => [e.ch, e.type, e.userId])).toEqual([["team.t1", "join", "u2"]]);
		const listed = await ask<PresenceAck>(watcher, "presence", "team.t1");
		expect(listed.ok).toBe(true);
		expect(listed.members?.sort()).toEqual(["u1", "u2"]);
		expect(
			(await served.realtime.presence(team, { orgId: "o1", params: { teamId: "t1" } })).sort(),
		).toEqual(["u1", "u2"]);
		// one of two sockets leaving keeps the user present
		await ask(u2a, "unsubscribe", "team.t1");
		await settle();
		expect(events).toHaveLength(1);
		u2b.disconnect();
		await settle();
		expect(events.map((e) => [e.type, e.userId])).toEqual([
			["join", "u2"],
			["leave", "u2"],
		]);
		expect(await served.realtime.presence(team, { orgId: "o1", params: { teamId: "t1" } })).toEqual(
			["u1"],
		);
	});

	it("answers presence only for a joined presence channel, and keeps orgs apart", async () => {
		const served = await serve();
		allow("t1", "u1", "u2");
		const a = await socketOf(served, { userId: "u1", orgId: "o1" });
		const b = await socketOf(served, { userId: "u2", orgId: "o2" });
		await subscribe(a, "team.t1");
		await subscribe(b, "team.t1");
		await subscribe(a, "board");
		expect(await ask<PresenceAck>(a, "presence", "board")).toMatchObject({
			ok: false,
			code: "NOT_SUBSCRIBED",
		});
		const fresh = await socketOf(served, { userId: "u1", orgId: "o1" });
		expect(await ask<PresenceAck>(fresh, "presence", "team.t1")).toMatchObject({ ok: false });
		expect((await ask<PresenceAck>(a, "presence", "team.t1")).members).toEqual(["u1"]);
		expect(await served.realtime.presence(board, { orgId: "o1", params: {} })).toEqual([]);
	});
});

describe("replay", () => {
	it("sends what a resubscribing client missed after its last envelope", async () => {
		const served = await serve({ replay: { size: 3 } });
		allow("t1", "u1");
		const first = await socketOf(served, { userId: "u1", orgId: "o1" });
		await subscribe(first, "team.t1");
		const seen = collect(first);
		await note(served.realtime, "o1", 1);
		await settle();
		first.disconnect();
		await note(served.realtime, "o1", 2);
		await note(served.realtime, "o1", 3);
		const again = await socketOf(served, { userId: "u1", orgId: "o1" });
		const got = collect(again);
		const ack = await subscribe(again, { channel: "team.t1", since: seen[0]?.id });
		expect(ack).toMatchObject({ ok: true, replayed: 2, gap: false });
		expect(got.map((e) => e.data)).toEqual([{ n: 2 }, { n: 3 }]);
		// older than the buffer: what there is, flagged as a gap
		await note(served.realtime, "o1", 4);
		await note(served.realtime, "o1", 5);
		const late = await socketOf(served, { userId: "u1", orgId: "o1" });
		const lateGot = collect(late);
		expect(await subscribe(late, { channel: "team.t1", since: seen[0]?.id })).toMatchObject({
			replayed: 3,
			gap: true,
		});
		expect(lateGot.map((e) => e.data)).toEqual([{ n: 3 }, { n: 4 }, { n: 5 }]);
	});

	it("replays the user channel when enabled, and nothing for channels without replay", async () => {
		const served = await serve({ replay: { user: true } });
		const first = await socketOf(served, { userId: "u1", orgId: "o1" });
		const seen = collect(first);
		await subscribe(first, "board");
		await served.realtime.publishToUser("o1", "u1", "ping", { n: 1 });
		await served.realtime.publishTo(board, {
			orgId: "o1",
			params: {},
			event: "moved",
			payload: { n: 1 },
		});
		await settle();
		first.disconnect();
		await served.realtime.publishToUser("o1", "u1", "ping", { n: 2 });
		await served.realtime.publishTo(board, {
			orgId: "o1",
			params: {},
			event: "moved",
			payload: { n: 2 },
		});
		const again = await socketOf(served, { userId: "u1", orgId: "o1" });
		const got = collect(again);
		const userSince = seen.find((e) => e.ch === "user:u1")?.id;
		expect(await ask(again, "replay", { channel: "user:u1", since: userSince })).toMatchObject({
			ok: true,
			replayed: 1,
		});
		expect(await subscribe(again, { channel: "board", since: seen[1]?.id })).toEqual({
			ok: true,
			channel: "board",
		});
		// another user's channel is not this socket's to read
		expect(await ask(again, "replay", { channel: "user:u2", since: userSince })).toMatchObject({
			ok: false,
			code: "NOT_SUBSCRIBED",
		});
		await settle();
		expect(got.map((e) => [e.ch, e.data])).toEqual([["user:u1", { n: 2 }]]);
	});
});

describe("memory replay buffers", () => {
	it("drops the buffers of rooms whose ttl passed", async () => {
		const store = memoryReplay();
		const envelope = createEnvelope("team.t1", "note.added", { n: 1 });
		for (let i = 0; i < 500; i++) await store.append(`room-${i}`, envelope, 10, 20);
		expect(store.rooms()).toBe(500);
		await settle(40);
		await store.append("fresh", envelope, 10, 20);
		expect(store.rooms()).toBe(1);
		await settle(40);
		expect(await store.since("fresh", envelope.id)).toEqual({ envelopes: [], gap: true });
		expect(store.rooms()).toBe(0);
	});
});

describe("recheck", () => {
	it("takes sockets out of channels they lost access to, on recheck", async () => {
		const served = await serve();
		allow("t1", "u1", "u2");
		const u1 = await socketOf(served, { userId: "u1", orgId: "o1" });
		const u2 = await socketOf(served, { userId: "u2", orgId: "o1" });
		await subscribe(u1, "team.t1");
		await subscribe(u2, "team.t1");
		const notices = listen<UnsubscribedNotice>(u1, "rt:unsubscribed");
		allow("t1", "u2");
		// another member's invalidation leaves u1 alone
		await served.realtime.recheck({ kind: "member", userId: "u2", orgId: "o1" });
		expect(notices).toEqual([]);
		await served.realtime.recheck({ kind: "member", userId: "u1", orgId: "o1" });
		await settle();
		expect(notices).toEqual([{ channel: "team.t1", code: "FORBIDDEN" }]);
		const [got1, got2] = [collect(u1), collect(u2)];
		await note(served.realtime, "o1", 1);
		await settle();
		expect([got1.length, got2.length]).toEqual([0, 1]);
	});

	it("denies a subscribe whose check was in flight when a recheck ran", async () => {
		const served = await serve();
		allow("t1", "u1");
		const u1 = await socketOf(served, { userId: "u1", orgId: "o1" });
		let open = () => {};
		gate = new Promise((resolve) => {
			open = resolve;
		});
		const pending = subscribe(u1, "slow.t1");
		await settle(50);
		members.clear();
		await served.realtime.recheck({ kind: "member", userId: "u1", orgId: "o1" });
		open();
		expect(await pending).toMatchObject({ ok: false, code: "FORBIDDEN" });
		const got = collect(u1);
		await served.realtime.publishTo(slow, {
			orgId: "o1",
			params: { teamId: "t1" },
			event: "ping",
			payload: {},
		});
		await settle();
		expect(got).toEqual([]);
	});

	it("rechecks on an interval without being asked", async () => {
		const served = await serve({ recheckIntervalMs: 100 });
		allow("t1", "u1");
		const u1 = await socketOf(served, { userId: "u1", orgId: "o1" });
		await subscribe(u1, "team.t1");
		const notices = listen<UnsubscribedNotice>(u1, "rt:unsubscribed");
		members.clear();
		await settle(300);
		expect(notices).toEqual([{ channel: "team.t1", code: "FORBIDDEN" }]);
	});
});

describe.skipIf(!REDIS_URL)("across processes (Redis)", { timeout: 20_000 }, () => {
	const redis = () => {
		const client = new Redis(REDIS_URL as string);
		cleanups.push(() => client.quit().catch(() => {}));
		return client;
	};
	const worker = (options: Partial<Options> = {}) => {
		const realtime = createRealtime({
			driver: "socketio",
			adapter: { kind: "redis", redis },
			tickets: memoryTickets(),
			allowOrigin: () => true,
			logger,
			keyPrefix,
			...options,
		});
		cleanups.push(() => realtime.close());
		return realtime;
	};
	let keyPrefix = "";
	// other test files share this Redis (and socket.io's channels): an org of our own keeps their
	// disconnects and publishes off these sockets
	const org = `org-${Math.random().toString(36).slice(2)}`;
	const twoApis = async (options: Partial<Options> = {}) => {
		keyPrefix = `test:${Math.random().toString(36).slice(2)}:`;
		const tickets = memoryTickets();
		const shared = { adapter: { kind: "redis" as const, redis }, tickets, keyPrefix, ...options };
		return [await serve(shared), await serve(shared)] as const;
	};

	it("leaves a channel on another api process, asked by a worker", async () => {
		const [a, b] = await twoApis();
		allow("t1", "u1");
		const onB = await socketOf(b, { userId: "u1", orgId: org });
		await subscribe(onB, "team.t1");
		const notices = listen<UnsubscribedNotice>(onB, "rt:unsubscribed");
		await settle(300);
		await worker().leaveChannel({ userId: "u1", orgId: org }, team, { teamId: "t1" });
		await until(() => notices.length > 0);
		expect(notices).toEqual([{ channel: "team.t1" }]);
		const got = collect(onB);
		await note(a.realtime, org, 1);
		await settle();
		expect(got).toEqual([]);
	});

	it("shares presence across api processes and reads it from a worker", async () => {
		const [a, b] = await twoApis();
		allow("t1", "u1", "u2");
		const onA = await socketOf(a, { userId: "u1", orgId: org });
		await subscribe(onA, "team.t1");
		// its own join comes back through Redis: let it pass before listening
		await settle(300);
		const events = listen<PresenceEvent>(onA, "rt:presence");
		const onB = await socketOf(b, { userId: "u2", orgId: org });
		await subscribe(onB, "team.t1");
		await until(() => events.length > 0);
		expect(events.map((e) => [e.type, e.userId])).toEqual([["join", "u2"]]);
		expect(
			(await worker().presence(team, { orgId: org, params: { teamId: "t1" } })).sort(),
		).toEqual(["u1", "u2"]);
		onB.disconnect();
		await until(() => events.length > 1);
		expect(events.map((e) => [e.type, e.userId])).toEqual([
			["join", "u2"],
			["leave", "u2"],
		]);
	});

	it("replays what a worker published, from any api process", async () => {
		const [a, b] = await twoApis();
		allow("t1", "u1");
		const publisher = worker();
		const first = await socketOf(a, { userId: "u1", orgId: org });
		await subscribe(first, "team.t1");
		const seen = collect(first);
		await settle(300);
		await note(publisher, org, 1);
		await settle();
		first.disconnect();
		await note(publisher, org, 2);
		const again = await socketOf(b, { userId: "u1", orgId: org });
		const got = collect(again);
		expect(await subscribe(again, { channel: "team.t1", since: seen[0]?.id })).toMatchObject({
			replayed: 1,
			gap: false,
		});
		expect(got.map((e) => e.data)).toEqual([{ n: 2 }]);
	});

	it("rechecks sockets on every api process, asked by a worker", async () => {
		const [, b] = await twoApis();
		allow("t1", "u1");
		const onB = await socketOf(b, { userId: "u1", orgId: org });
		await subscribe(onB, "team.t1");
		const notices = listen<UnsubscribedNotice>(onB, "rt:unsubscribed");
		await settle(300);
		members.clear();
		await worker().recheck({ kind: "member", userId: "u1" });
		await until(() => notices.length > 0);
		expect(notices).toEqual([{ channel: "team.t1", code: "FORBIDDEN" }]);
	});
});
