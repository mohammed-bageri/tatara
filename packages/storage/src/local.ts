import { createWriteStream, type Dirent, type Stats } from "node:fs";
import {
	copyFile,
	mkdir,
	open,
	readdir,
	readFile,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
	assertKey,
	chunksOf,
	DEFAULT_PAGE_SIZE,
	pagedObjects,
	type StoredObject,
	type StreamingStorage,
} from "./storage.ts";

const gone = (error: unknown) =>
	["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

/** Files on disk under `root`; for development and tests. URLs are `file://` paths. */
export function localStorage(root: string): StreamingStorage {
	const base = resolve(root);
	const path = (key: string) => {
		const full = resolve(base, assertKey(key));
		if (!full.startsWith(base + sep)) throw new Error(`Invalid storage key "${key}"`);
		return full;
	};
	async function walkPrefix(prefix: string): Promise<StoredObject[]> {
		// walk only the prefix's directory, and skip what a concurrent delete removes mid-walk
		const start = resolve(base, prefix.slice(0, prefix.lastIndexOf("/") + 1));
		if (start !== base && !start.startsWith(base + sep)) return [];
		const out: StoredObject[] = [];
		const walk = async (dir: string): Promise<void> => {
			let entries: Dirent[];
			try {
				entries = await readdir(dir, { withFileTypes: true });
			} catch (error) {
				if (gone(error)) return;
				throw error;
			}
			for (const entry of entries) {
				const full = join(dir, entry.name);
				const key = relative(base, full).split(sep).join("/");
				if (entry.isDirectory()) {
					if (`${key}/`.startsWith(prefix) || prefix.startsWith(`${key}/`)) await walk(full);
					continue;
				}
				if (!key.startsWith(prefix)) continue;
				let info: Stats;
				try {
					info = await stat(full);
				} catch (error) {
					if (gone(error)) continue;
					throw error;
				}
				if (info.isFile()) out.push({ key, lastModified: info.mtime, size: info.size });
			}
		};
		await walk(start);
		return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
	}

	const listPage: StreamingStorage["listPage"] = async (
		prefix = "",
		{ cursor, limit = DEFAULT_PAGE_SIZE } = {},
	) => {
		const all = await walkPrefix(prefix);
		const from = cursor ? all.findIndex((o) => o.key > cursor) : 0;
		const objects = from === -1 ? [] : all.slice(from, from + limit);
		const last = objects.at(-1);
		return last && from + limit < all.length ? { objects, cursor: last.key } : { objects };
	};

	return {
		async put(key, body) {
			await mkdir(dirname(path(key)), { recursive: true });
			await writeFile(path(key), body);
		},
		async get(key) {
			try {
				return new Uint8Array(await readFile(path(key)));
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
				throw error;
			}
		},
		async delete(key) {
			await rm(path(key), { force: true });
		},
		async url(key) {
			return `file://${path(key)}`;
		},
		async uploadUrl(key) {
			return `file://${path(key)}`;
		},
		list: (prefix = "") => walkPrefix(prefix),
		listPage,
		objects: (prefix, options) => pagedObjects(listPage, prefix, options),
		async stat(key) {
			try {
				const info = await stat(path(key));
				return info.isFile() ? { size: info.size, lastModified: info.mtime } : null;
			} catch (error) {
				if (gone(error)) return null;
				throw error;
			}
		},
		async getStream(key, range) {
			const file = path(key);
			// open first, so a missing file is null rather than a stream that errors later
			const handle = await open(file).catch((error) => {
				if (gone(error)) return null;
				throw error;
			});
			if (!handle) return null;
			const stream = handle.createReadStream({
				...(range?.start !== undefined ? { start: range.start } : {}),
				...(range?.end !== undefined ? { end: range.end } : {}),
			});
			return Readable.toWeb(stream) as ReadableStream<Uint8Array>;
		},
		async putStream(key, body) {
			const file = path(key);
			await mkdir(dirname(file), { recursive: true });
			// write beside the target and rename, so a failed stream never leaves half a file
			const partial = `${file}.${crypto.randomUUID()}.partial`;
			let size = 0;
			const count = new Transform({
				transform(chunk: Uint8Array, _encoding, done) {
					size += chunk.byteLength;
					done(null, chunk);
				},
			});
			try {
				await pipeline(Readable.from(chunksOf(body)), count, createWriteStream(partial));
				await rename(partial, file);
			} catch (error) {
				await rm(partial, { force: true });
				throw error;
			}
			return { size };
		},
		async copy(fromKey, toKey) {
			await mkdir(dirname(path(toKey)), { recursive: true });
			await copyFile(path(fromKey), path(toKey));
		},
	};
}
