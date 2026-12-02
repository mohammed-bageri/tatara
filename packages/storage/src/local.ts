import type { Dirent, Stats } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { assertKey, type Storage, type StoredObject } from "./storage.ts";

const gone = (error: unknown) =>
	["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

/** Files on disk under `root`; for development and tests. URLs are `file://` paths. */
export function localStorage(root: string): Storage {
	const base = resolve(root);
	const path = (key: string) => {
		const full = resolve(base, assertKey(key));
		if (!full.startsWith(base + sep)) throw new Error(`Invalid storage key "${key}"`);
		return full;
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
		async list(prefix = "") {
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
		},
		async copy(fromKey, toKey) {
			await mkdir(dirname(path(toKey)), { recursive: true });
			await copyFile(path(fromKey), path(toKey));
		},
	};
}
