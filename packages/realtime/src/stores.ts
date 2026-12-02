/** Where presence and replay buffers live: this process (memory adapter) or Redis (shared by every process). */
import type { Redis } from "ioredis";
import type { RealtimeEnvelope } from "./channels.ts";

/** One socket of one user in one room; entries a crashed process left expire after `ttlMs`. */
export interface PresenceStore {
	/** true when it is the user's first live socket in the room */
	join(room: string, userId: string, socketId: string, ttlMs: number): Promise<boolean>;
	/** true when the user has no live socket left in the room */
	leave(room: string, userId: string, socketId: string): Promise<boolean>;
	/** the users with a live socket in the room */
	members(room: string): Promise<string[]>;
	/** keeps this process's entries alive */
	refresh(
		entries: { room: string; userId: string; socketId: string }[],
		ttlMs: number,
	): Promise<void>;
}

/** The last `size` envelopes per room, kept `ttlMs` after the last publish. */
export interface ReplayStore {
	append(room: string, envelope: RealtimeEnvelope, size: number, ttlMs: number): Promise<void>;
	/** what came after `id`; `gap` when `id` is no longer buffered (all that is, then) */
	since(room: string, id: string): Promise<{ envelopes: RealtimeEnvelope[]; gap: boolean }>;
}

const after = (envelopes: RealtimeEnvelope[], id: string) => {
	const at = envelopes.findIndex((envelope) => envelope.id === id);
	return at < 0 ? { envelopes, gap: true } : { envelopes: envelopes.slice(at + 1), gap: false };
};

export function memoryPresence(): PresenceStore {
	// room → socketId → { userId, expiresAt }
	const rooms = new Map<string, Map<string, { userId: string; expiresAt: number }>>();
	const live = (room: string) => {
		const entries = rooms.get(room);
		if (!entries) return undefined;
		const now = Date.now();
		for (const [id, entry] of entries) if (entry.expiresAt <= now) entries.delete(id);
		if (entries.size === 0) rooms.delete(room);
		return entries.size ? entries : undefined;
	};
	const hasUser = (room: string, userId: string) =>
		[...(live(room)?.values() ?? [])].some((entry) => entry.userId === userId);
	return {
		async join(room, userId, socketId, ttlMs) {
			const first = !hasUser(room, userId);
			const entries = rooms.get(room) ?? new Map();
			entries.set(socketId, { userId, expiresAt: Date.now() + ttlMs });
			rooms.set(room, entries);
			return first;
		},
		async leave(room, userId, socketId) {
			rooms.get(room)?.delete(socketId);
			return !hasUser(room, userId);
		},
		async members(room) {
			return [...new Set([...(live(room)?.values() ?? [])].map((entry) => entry.userId))];
		},
		async refresh(list, ttlMs) {
			for (const { room, socketId } of list) {
				const entry = rooms.get(room)?.get(socketId);
				if (entry) entry.expiresAt = Date.now() + ttlMs;
			}
		},
	};
}

/** In this process; a room's buffer goes once its ttl passes, so only recently published rooms stay. */
export function memoryReplay(): ReplayStore & { rooms(): number } {
	const rooms = new Map<string, { envelopes: RealtimeEnvelope[]; expiresAt: number }>();
	let sweptAt = Date.now();
	const sweep = (now: number, ttlMs: number) => {
		// at most once per ttl (and per minute): each sweep is a pass over every room
		if (now - sweptAt < Math.min(ttlMs, 60_000)) return;
		sweptAt = now;
		for (const [room, buffer] of rooms) if (buffer.expiresAt <= now) rooms.delete(room);
	};
	return {
		async append(room, envelope, size, ttlMs) {
			const now = Date.now();
			sweep(now, ttlMs);
			const buffer = rooms.get(room);
			const envelopes = buffer && buffer.expiresAt > now ? buffer.envelopes : [];
			envelopes.push(envelope);
			if (envelopes.length > size) envelopes.splice(0, envelopes.length - size);
			rooms.set(room, { envelopes, expiresAt: now + ttlMs });
		},
		async since(room, id) {
			const buffer = rooms.get(room);
			if (buffer && buffer.expiresAt <= Date.now()) rooms.delete(room);
			const envelopes = buffer && buffer.expiresAt > Date.now() ? [...buffer.envelopes] : [];
			return after(envelopes, id);
		},
		rooms: () => rooms.size,
	};
}

// members are "<socketId>|<userId>" scored by expiry; socket ids never hold "|"
const OTHERS = `local others = 0
for _, m in ipairs(redis.call("zrange", KEYS[1], 0, -1)) do
  local cut = string.find(m, "|", 1, true)
  if cut and m ~= ARGV[1] and string.sub(m, cut + 1) == ARGV[2] then others = others + 1 end
end
return others`;
const JOIN = `redis.call("zremrangebyscore", KEYS[1], "-inf", ARGV[3])
local function count()
${OTHERS}
end
local others = count()
redis.call("zadd", KEYS[1], ARGV[4], ARGV[1])
redis.call("pexpire", KEYS[1], ARGV[5])
return others`;
const LEAVE = `redis.call("zrem", KEYS[1], ARGV[1])
redis.call("zremrangebyscore", KEYS[1], "-inf", ARGV[3])
local function count()
${OTHERS}
end
return count()`;

export function redisPresence(client: () => Promise<Redis>, prefix: string): PresenceStore {
	const key = (room: string) => `${prefix}presence:${room}`;
	const member = (socketId: string, userId: string) => `${socketId}|${userId}`;
	return {
		async join(room, userId, socketId, ttlMs) {
			const now = Date.now();
			const others = await (await client()).eval(
				JOIN,
				1,
				key(room),
				member(socketId, userId),
				userId,
				now,
				now + ttlMs,
				ttlMs,
			);
			return Number(others) === 0;
		},
		async leave(room, userId, socketId) {
			const others = await (await client()).eval(
				LEAVE,
				1,
				key(room),
				member(socketId, userId),
				userId,
				Date.now(),
			);
			return Number(others) === 0;
		},
		async members(room) {
			const found = await (await client()).zrangebyscore(key(room), Date.now(), "+inf");
			return [...new Set(found.map((m) => m.slice(m.indexOf("|") + 1)))];
		},
		async refresh(list, ttlMs) {
			if (list.length === 0) return;
			const pipeline = (await client()).pipeline();
			const expiresAt = Date.now() + ttlMs;
			for (const { room, userId, socketId } of list) {
				pipeline.zadd(key(room), "XX", expiresAt, member(socketId, userId));
				pipeline.pexpire(key(room), ttlMs);
			}
			await pipeline.exec();
		},
	};
}

export function redisReplay(client: () => Promise<Redis>, prefix: string): ReplayStore {
	const key = (room: string) => `${prefix}replay:${room}`;
	return {
		async append(room, envelope, size, ttlMs) {
			await (await client())
				.multi()
				.rpush(key(room), JSON.stringify(envelope))
				.ltrim(key(room), -size, -1)
				.pexpire(key(room), ttlMs)
				.exec();
		},
		async since(room, id) {
			const raw = await (await client()).lrange(key(room), 0, -1);
			return after(
				raw.map((each) => JSON.parse(each) as RealtimeEnvelope),
				id,
			);
		},
	};
}
