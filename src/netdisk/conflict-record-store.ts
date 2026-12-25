import {
	buildConflictStates,
	isConflictHeadPath,
	isConflictManifestPath,
	isConflictResolutionPath,
	makeConflictBlobPath,
	makeConflictHeadPath,
	makeConflictManifestPath,
	makeConflictResolutionPath,
	MAX_CONFLICT_RECORD_BYTES,
	parseConflictHead,
	parseConflictManifest,
	parseConflictResolution,
	readConflictBlobHash,
	serializeConflictHead,
	serializeConflictManifest,
	serializeConflictResolution,
	type ConflictHead,
	type ConflictManifest,
	type ConflictResolution,
	type ConflictState,
} from '../sync/conflict-record';
import { md5ArrayBuffer } from '../sync/content-hash';

export interface ConflictRecordRemoteFile {
	path: string;
	fileId: string;
	size: number;
	md5: string | null;
}

type ConflictRecord =
	| ConflictManifest
	| ConflictHead
	| ConflictResolution;

export interface ConflictRecordCacheEntry {
	fileId: string;
	size: number;
	md5: string | null;
	record: ConflictRecord;
	pendingUntil?: number;
}

export interface ConflictBlobCacheEntry {
	fileId: string;
	size: number;
	md5: string;
	pendingUntil?: number;
}

export type ConflictRecordCache =
	Record<string, ConflictRecordCacheEntry>;
export type ConflictBlobCache =
	Record<string, ConflictBlobCacheEntry>;

interface ConflictRecordStoreOptions {
	remoteRoot: string;
	recordCache: ConflictRecordCache;
	blobCache: ConflictBlobCache;
	now?: () => number;
	download(fileId: string): Promise<ArrayBuffer>;
	append(
		path: string,
		bytes: ArrayBuffer,
		md5: string,
	): Promise<{ fileId: string }>;
}

const PENDING_PROPAGATION_MS = 5 * 60 * 1000;

export class ConflictRecordStore {
	private readonly remoteRoot: string;
	private readonly seenBlobPaths = new Set<string>();

	constructor(private readonly options: ConflictRecordStoreOptions) {
		this.remoteRoot = options.remoteRoot.replace(/\/+$/u, '');
	}

	async list(
		remoteFiles: ConflictRecordRemoteFile[],
	): Promise<ConflictState[]> {
		const manifests: ConflictManifest[] = [];
		const heads: ConflictHead[] = [];
		const resolutions: ConflictResolution[] = [];
		const seenRecords = new Set<string>();
		const seenBlobs = new Set<string>();

		for (const file of remoteFiles) {
			const relativePath = this.relativePath(file.path);
			if (relativePath === null) continue;
			const blobHash = readConflictBlobHash(relativePath);
			if (blobHash !== null) {
				this.validateRemoteBlob(relativePath, blobHash, file);
				seenBlobs.add(relativePath);
				this.seenBlobPaths.add(relativePath);
				this.options.blobCache[relativePath] = {
					fileId: file.fileId,
					size: file.size,
					md5: blobHash,
				};
				continue;
			}
			if (!isConflictRecordPath(relativePath)) continue;
			seenRecords.add(relativePath);
			const record = await this.readRecord(relativePath, file);
			if (isManifest(record)) manifests.push(record);
			else if (isHead(record)) heads.push(record);
			else resolutions.push(record);
		}

		for (const path of Object.keys(this.options.recordCache)) {
			if (seenRecords.has(path)) continue;
			const cached = this.options.recordCache[path];
			if (cached && this.isPending(cached.pendingUntil)) {
				try {
					this.assertRecordPath(cached.record, path);
					if (isManifest(cached.record)) manifests.push(cached.record);
					else if (isHead(cached.record)) heads.push(cached.record);
					else resolutions.push(cached.record);
				} catch {
					delete this.options.recordCache[path];
				}
			} else {
				delete this.options.recordCache[path];
			}
		}

		for (const path of Object.keys(this.options.blobCache)) {
			if (seenBlobs.has(path)) continue;
			const cached = this.options.blobCache[path];
			const hash = readConflictBlobHash(path);
			if (
				!cached ||
				hash === null ||
				cached.md5 !== hash ||
				!Number.isSafeInteger(cached.size) ||
				cached.size < 0 ||
				!this.isPending(cached.pendingUntil)
			) {
				delete this.options.blobCache[path];
			}
		}

		return buildConflictStates(manifests, heads, resolutions);
	}

	getCachedStates(): ConflictState[] {
		const manifests: ConflictManifest[] = [];
		const heads: ConflictHead[] = [];
		const resolutions: ConflictResolution[] = [];

		for (const [path, cached] of Object.entries(
			this.options.recordCache,
		)) {
			try {
				this.assertRecordPath(cached.record, path);
				if (isManifest(cached.record)) manifests.push(cached.record);
				else if (isHead(cached.record)) heads.push(cached.record);
				else resolutions.push(cached.record);
			} catch {
				delete this.options.recordCache[path];
			}
		}

		return buildConflictStates(manifests, heads, resolutions);
	}

	async appendManifest(manifest: ConflictManifest): Promise<void> {
		await this.appendRecord(
			makeConflictManifestPath(manifest.conflictId),
			manifest,
			serializeConflictManifest(manifest),
		);
	}

	async appendHead(head: ConflictHead): Promise<void> {
		await this.appendRecord(
			makeConflictHeadPath(head),
			head,
			serializeConflictHead(head),
		);
	}

	async appendResolution(
		resolution: ConflictResolution,
	): Promise<void> {
		await this.appendRecord(
			makeConflictResolutionPath(resolution),
			resolution,
			serializeConflictResolution(resolution),
		);
	}

	async putBlob(contentHash: string, bytes: ArrayBuffer): Promise<void> {
		if (md5ArrayBuffer(bytes) !== contentHash) {
			throw new Error('Conflict blob hash does not match its content.');
		}
		const relativePath = makeConflictBlobPath(contentHash);
		const cached = this.options.blobCache[relativePath];
		if (
			cached &&
			cached.md5 === contentHash &&
			cached.size === bytes.byteLength &&
			(this.seenBlobPaths.has(relativePath) ||
				this.isPending(cached.pendingUntil))
		) {
			return;
		}
		const result = await this.options.append(
			`${this.remoteRoot}/${relativePath}`,
			bytes,
			contentHash,
		);
		this.options.blobCache[relativePath] = {
			fileId: result.fileId,
			size: bytes.byteLength,
			md5: contentHash,
			pendingUntil: this.now() + PENDING_PROPAGATION_MS,
		};
	}

	async downloadBlob(contentHash: string): Promise<ArrayBuffer> {
		const relativePath = makeConflictBlobPath(contentHash);
		const cached = this.options.blobCache[relativePath];
		if (!cached || cached.md5 !== contentHash) {
			throw new Error('Conflict blob is unavailable.');
		}
		const bytes = await this.options.download(cached.fileId);
		if (
			bytes.byteLength !== cached.size ||
			md5ArrayBuffer(bytes) !== contentHash
		) {
			throw new Error('Conflict blob hash does not match its content.');
		}
		return bytes;
	}

	private async readRecord(
		relativePath: string,
		file: ConflictRecordRemoteFile,
	): Promise<ConflictRecord> {
		if (
			!Number.isSafeInteger(file.size) ||
			file.size < 0 ||
			file.size > MAX_CONFLICT_RECORD_BYTES
		) {
			throw new Error('Conflict record file has an invalid size.');
		}
		const cached = this.options.recordCache[relativePath];
		if (cached && cacheMatches(cached, file)) {
			try {
				this.assertRecordPath(cached.record, relativePath);
				delete cached.pendingUntil;
				return cached.record;
			} catch {
				// Invalid local cache data is replaced from the immutable remote file.
			}
		}
		const bytes = await this.options.download(file.fileId);
		if (
			bytes.byteLength !== file.size ||
			bytes.byteLength > MAX_CONFLICT_RECORD_BYTES
		) {
			throw new Error('Conflict record file has an invalid size.');
		}
		const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
		const record = parseRecord(relativePath, json);
		this.assertRecordPath(record, relativePath);
		this.options.recordCache[relativePath] = {
			fileId: file.fileId,
			size: file.size,
			md5: file.md5,
			record,
		};
		return record;
	}

	private async appendRecord(
		relativePath: string,
		record: ConflictRecord,
		json: string,
	): Promise<void> {
		this.assertRecordPath(record, relativePath);
		const bytes = encodeUtf8(json);
		const md5 = md5ArrayBuffer(bytes);
		const result = await this.options.append(
			`${this.remoteRoot}/${relativePath}`,
			bytes,
			md5,
		);
		this.options.recordCache[relativePath] = {
			fileId: result.fileId,
			size: bytes.byteLength,
			md5,
			record,
			pendingUntil: this.now() + PENDING_PROPAGATION_MS,
		};
	}

	private assertRecordPath(
		record: ConflictRecord,
		relativePath: string,
	): void {
		const expected = isManifest(record)
			? makeConflictManifestPath(record.conflictId)
			: isHead(record)
				? makeConflictHeadPath(record)
				: makeConflictResolutionPath(record);
		if (expected !== relativePath) {
			throw new Error('Conflict record does not match its remote path.');
		}
		if (isManifest(record)) serializeConflictManifest(record);
		else if (isHead(record)) serializeConflictHead(record);
		else serializeConflictResolution(record);
	}

	private validateRemoteBlob(
		relativePath: string,
		hash: string,
		file: ConflictRecordRemoteFile,
	): void {
		if (
			!Number.isSafeInteger(file.size) ||
			file.size < 0 ||
			(file.md5 !== null && file.md5 !== hash)
		) {
			throw new Error(
				`Conflict blob metadata does not match its path: ${relativePath}`,
			);
		}
	}

	private relativePath(absolutePath: string): string | null {
		const prefix = `${this.remoteRoot}/`;
		return absolutePath.startsWith(prefix)
			? absolutePath.slice(prefix.length)
			: null;
	}

	private isPending(value: unknown): boolean {
		return (
			typeof value === 'number' &&
			Number.isSafeInteger(value) &&
			value >= this.now()
		);
	}

	private now(): number {
		return this.options.now?.() ?? Date.now();
	}
}

function parseRecord(relativePath: string, json: string): ConflictRecord {
	if (isConflictManifestPath(relativePath)) {
		return parseConflictManifest(json);
	}
	if (isConflictHeadPath(relativePath)) {
		return parseConflictHead(json);
	}
	if (isConflictResolutionPath(relativePath)) {
		return parseConflictResolution(json);
	}
	throw new Error('Invalid conflict record path.');
}

function isConflictRecordPath(path: string): boolean {
	return (
		isConflictManifestPath(path) ||
		isConflictHeadPath(path) ||
		isConflictResolutionPath(path)
	);
}

function isManifest(record: ConflictRecord): record is ConflictManifest {
	return 'initialHeadHashes' in record;
}

function isHead(record: ConflictRecord): record is ConflictHead {
	return 'contentHash' in record;
}

function cacheMatches(
	cached: ConflictRecordCacheEntry,
	file: ConflictRecordRemoteFile,
): boolean {
	return (
		cached.fileId === file.fileId &&
		cached.size === file.size &&
		cached.md5 === file.md5
	);
}

function encodeUtf8(value: string): ArrayBuffer {
	const encoded = new TextEncoder().encode(value);
	return encoded.buffer.slice(
		encoded.byteOffset,
		encoded.byteOffset + encoded.byteLength,
	);
}
