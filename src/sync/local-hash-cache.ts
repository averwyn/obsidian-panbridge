export interface LocalHashCacheEntry {
	hash: string;
	size: number;
	mtime: number;
}

export type LocalHashCache = Record<string, LocalHashCacheEntry>;

export function getCachedLocalHash(
	cache: LocalHashCache,
	path: string,
	size: number,
	mtime: number,
): string | null {
	const entry = cache[path];
	return entry && entry.size === size && entry.mtime === mtime ? entry.hash : null;
}
