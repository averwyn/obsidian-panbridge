import { md5ArrayBuffer } from '../sync/content-hash';
import {
	isDeletionEventPath,
	makeDeletionEventPath,
	MAX_DELETION_EVENT_BYTES,
	parseDeletionEvent,
	serializeDeletionEvent,
	type DeletionEvent,
} from '../sync/deletion-event';

export interface DeletionEventRemoteFile {
	path: string;
	fileId: string;
	size: number;
	md5: string | null;
}

export interface DeletionEventCacheEntry {
	fileId: string;
	size: number;
	md5: string | null;
	event: DeletionEvent;
	pendingUntil?: number;
}

export type DeletionEventCache = Record<string, DeletionEventCacheEntry>;

interface DeletionEventStoreOptions {
	remoteRoot: string;
	cache: DeletionEventCache;
	now?: () => number;
	download(fileId: string): Promise<ArrayBuffer>;
	append(
		path: string,
		bytes: ArrayBuffer,
		md5: string,
	): Promise<{ fileId: string }>;
}

export class DeletionEventStore {
	private readonly remoteRoot: string;

	constructor(private readonly options: DeletionEventStoreOptions) {
		this.remoteRoot = options.remoteRoot.replace(/\/+$/u, '');
	}

	async list(remoteFiles: DeletionEventRemoteFile[]): Promise<DeletionEvent[]> {
		const eventFiles = remoteFiles
			.map((file) => ({
				file,
				relativePath: this.relativePath(file.path),
			}))
			.filter((entry) =>
				entry.relativePath !== null &&
				isDeletionEventPath(entry.relativePath));
		const seen = new Set<string>();
		const events: DeletionEvent[] = [];

		for (const { file, relativePath } of eventFiles) {
			if (relativePath === null) continue;
			seen.add(relativePath);
			if (file.size > MAX_DELETION_EVENT_BYTES) {
				throw new Error('Deletion event file is too large.');
			}
			const cached = this.options.cache[relativePath];
			if (cached && this.cacheMatches(cached, file)) {
				try {
					serializeDeletionEvent(cached.event);
					if (makeDeletionEventPath(cached.event.eventId) !== relativePath) {
						throw new Error('Cached deletion event ID mismatch.');
					}
					delete cached.pendingUntil;
					events.push(cached.event);
					continue;
				} catch {
					// Invalid local data is replaced from the immutable remote event.
				}
			}

			const bytes = await this.options.download(file.fileId);
			if (
				bytes.byteLength > MAX_DELETION_EVENT_BYTES ||
				bytes.byteLength !== file.size
			) {
				throw new Error('Deletion event file has an invalid size.');
			}
			const parsed = parseDeletionEvent(
				new TextDecoder('utf-8', { fatal: true }).decode(bytes),
			);
			if (makeDeletionEventPath(parsed.eventId) !== relativePath) {
				throw new Error('Deletion event filename does not match its ID.');
			}
			this.options.cache[relativePath] = {
				fileId: file.fileId,
				size: file.size,
				md5: file.md5,
				event: parsed,
			};
			events.push(parsed);
		}

		for (const path of Object.keys(this.options.cache)) {
			if (seen.has(path)) continue;
			const cached = this.options.cache[path];
			if (
				typeof cached?.pendingUntil === 'number' &&
				Number.isSafeInteger(cached.pendingUntil) &&
				cached.pendingUntil >= (this.options.now?.() ?? Date.now())
			) {
				try {
					serializeDeletionEvent(cached.event);
					if (makeDeletionEventPath(cached.event.eventId) !== path) {
						throw new Error('Cached deletion event ID mismatch.');
					}
					events.push(cached.event);
				} catch {
					delete this.options.cache[path];
				}
			} else {
				delete this.options.cache[path];
			}
		}
		return events;
	}

	async append(event: DeletionEvent): Promise<void> {
		const relativePath = makeDeletionEventPath(event.eventId);
		const bytes = encodeUtf8(serializeDeletionEvent(event));
		const md5 = md5ArrayBuffer(bytes);
		const result = await this.options.append(
			`${this.remoteRoot}/${relativePath}`,
			bytes,
			md5,
		);
		this.options.cache[relativePath] = {
			fileId: result.fileId,
			size: bytes.byteLength,
			md5,
			event,
			pendingUntil: (this.options.now?.() ?? Date.now()) + 5 * 60 * 1000,
		};
	}

	private relativePath(absolutePath: string): string | null {
		const prefix = `${this.remoteRoot}/`;
		return absolutePath.startsWith(prefix)
			? absolutePath.slice(prefix.length)
			: null;
	}

	private cacheMatches(
		cached: DeletionEventCacheEntry,
		file: DeletionEventRemoteFile,
	): boolean {
		return (
			cached.fileId === file.fileId &&
			cached.size === file.size &&
			cached.md5 === file.md5
		);
	}
}

function encodeUtf8(value: string): ArrayBuffer {
	const encoded = new TextEncoder().encode(value);
	return encoded.buffer.slice(
		encoded.byteOffset,
		encoded.byteOffset + encoded.byteLength,
	);
}
