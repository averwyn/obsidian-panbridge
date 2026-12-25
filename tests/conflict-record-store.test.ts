import { describe, expect, it } from 'vitest';
import {
	ConflictRecordStore,
	type ConflictRecordCache,
	type ConflictRecordRemoteFile,
	type ConflictBlobCache,
} from '../src/netdisk/conflict-record-store';
import {
	makeConflictBlobPath,
	makeConflictHeadPath,
	makeConflictManifestPath,
	makeConflictResolutionPath,
	type ConflictHead,
	type ConflictManifest,
	type ConflictResolution,
} from '../src/sync/conflict-record';
import { md5ArrayBuffer } from '../src/sync/content-hash';

const hashA = '5d41402abc4b2a76b9719d911017c592';
const hashB = '7d793037a0760186574b0282f2f435e7';
const conflictId = `conflict-${'1'.repeat(64)}`;

const manifest: ConflictManifest = {
	schemaVersion: 1,
	conflictId,
	path: 'notes/example.md',
	kind: 'content-content',
	baseHash: '0'.repeat(32),
	initialHeadHashes: [hashA, hashB].sort(),
};

const head: ConflictHead = {
	schemaVersion: 1,
	eventId: 'head-event-device-a-0001',
	conflictId,
	contentHash: hashA,
	size: 5,
	source: 'local',
	deviceId: 'device-windows',
	createdAt: 100,
};

const resolution: ConflictResolution = {
	schemaVersion: 1,
	eventId: 'resolve-event-device-a-0001',
	conflictId,
	observedHeadHashes: [hashA, hashB].sort(),
	decision: 'keep-local',
	resultHashes: [hashA],
	canonicalHash: hashA,
	deviceId: 'device-windows',
	createdAt: 200,
};

function remoteRecord(
	relativePath: string,
	value: unknown,
	fileId: string,
): { file: ConflictRecordRemoteFile; bytes: ArrayBuffer } {
	const bytes = new TextEncoder().encode(JSON.stringify(value)).buffer;
	return {
		file: {
			path: `/apps/BaiduSyncPersonal/vault/${relativePath}`,
			fileId,
			size: bytes.byteLength,
			md5: md5ArrayBuffer(bytes),
		},
		bytes,
	};
}

function makeStore(options: {
	records?: ConflictRecordCache;
	blobs?: ConflictBlobCache;
	now?: () => number;
	downloads?: Map<string, ArrayBuffer>;
	appended?: Array<{ path: string; bytes: ArrayBuffer; md5: string }>;
}) {
	return new ConflictRecordStore({
		remoteRoot: '/apps/BaiduSyncPersonal/vault',
		recordCache: options.records ?? {},
		blobCache: options.blobs ?? {},
		now: options.now,
		download: async (fileId) => {
			const bytes = options.downloads?.get(fileId);
			if (!bytes) throw new Error(`missing ${fileId}`);
			return bytes;
		},
		append: async (path, bytes, md5) => {
			options.appended?.push({ path, bytes, md5 });
			return { fileId: `new-${options.appended?.length ?? 0}` };
		},
	});
}

describe('ConflictRecordStore', () => {
	it('downloads unseen records once and derives conflict state', async () => {
		const manifestRemote = remoteRecord(
			makeConflictManifestPath(conflictId),
			manifest,
			'manifest',
		);
		const headRemote = remoteRecord(
			makeConflictHeadPath(head),
			head,
			'head',
		);
		const records: ConflictRecordCache = {};
		const downloads = new Map([
			['manifest', manifestRemote.bytes],
			['head', headRemote.bytes],
		]);
		const store = makeStore({ records, downloads });

		await expect(store.list([
			manifestRemote.file,
			headRemote.file,
		])).resolves.toMatchObject([{
			manifest,
			status: 'open',
			headHashes: [hashA, hashB].sort(),
		}]);
		await store.list([manifestRemote.file, headRemote.file]);

		expect(records[makeConflictManifestPath(conflictId)]?.record)
			.toEqual(manifest);
		expect(records[makeConflictHeadPath(head)]?.record).toEqual(head);
	});

	it('appends records at validated immutable paths and keeps them pending', async () => {
		const appended: Array<{ path: string; bytes: ArrayBuffer; md5: string }> = [];
		const records: ConflictRecordCache = {};
		const store = makeStore({ records, appended, downloads: new Map() });

		await store.appendManifest(manifest);
		await store.appendHead(head);
		await store.appendResolution(resolution);
		await expect(store.list([])).resolves.toMatchObject([{
			manifest,
			status: 'resolved',
			resultHashes: [hashA],
		}]);

		expect(appended.map((entry) => entry.path)).toEqual([
			`/apps/BaiduSyncPersonal/vault/${makeConflictManifestPath(conflictId)}`,
			`/apps/BaiduSyncPersonal/vault/${makeConflictHeadPath(head)}`,
			`/apps/BaiduSyncPersonal/vault/${makeConflictResolutionPath(resolution)}`,
		]);
		expect(appended.every((entry) => entry.md5 === md5ArrayBuffer(entry.bytes)))
			.toBe(true);
	});

	it('stores a content-addressed blob once and verifies it on download', async () => {
		const bytes = new TextEncoder().encode('hello').buffer;
		const appended: Array<{ path: string; bytes: ArrayBuffer; md5: string }> = [];
		const blobs: ConflictBlobCache = {};
		const downloads = new Map<string, ArrayBuffer>();
		const store = makeStore({ blobs, appended, downloads });

		await store.putBlob(hashA, bytes);
		await store.putBlob(hashA, bytes);
		const cached = blobs[makeConflictBlobPath(hashA)];
		expect(appended).toHaveLength(1);
		expect(cached).toMatchObject({
			size: 5,
			md5: hashA,
		});

		downloads.set(cached!.fileId, bytes);
		await expect(store.downloadBlob(hashA)).resolves.toEqual(bytes);
	});

	it('reuses a validated blob already present in the remote listing', async () => {
		const bytes = new TextEncoder().encode('hello').buffer;
		const appended: Array<{ path: string; bytes: ArrayBuffer; md5: string }> = [];
		const store = makeStore({ appended, downloads: new Map() });
		await store.list([{
			path: `/apps/BaiduSyncPersonal/vault/${makeConflictBlobPath(hashA)}`,
			fileId: 'blob',
			size: bytes.byteLength,
			md5: hashA,
		}]);

		await store.putBlob(hashA, bytes);

		expect(appended).toEqual([]);
	});

	it('rejects blob bytes and metadata that do not match their address', async () => {
		const wrong = new TextEncoder().encode('world').buffer;
		const store = makeStore({
			appended: [],
			downloads: new Map([['blob', wrong]]),
			blobs: {
				[makeConflictBlobPath(hashA)]: {
					fileId: 'blob',
					size: wrong.byteLength,
					md5: hashA,
				},
			},
		});

		await expect(store.putBlob(hashA, wrong)).rejects.toThrow('hash');
		await expect(store.downloadBlob(hashA)).rejects.toThrow('hash');
	});

	it('rejects a record whose content does not match its remote path', async () => {
		const mismatched = remoteRecord(
			makeConflictManifestPath(conflictId),
			{ ...manifest, conflictId: `conflict-${'2'.repeat(64)}` },
			'bad',
		);
		const store = makeStore({
			downloads: new Map([['bad', mismatched.bytes]]),
		});

		await expect(store.list([mismatched.file]))
			.rejects.toThrow('path');
	});

	it('expires pending cache entries after remote list propagation timeout', async () => {
		let now = 1_000;
		const records: ConflictRecordCache = {};
		const blobs: ConflictBlobCache = {};
		const store = makeStore({
			records,
			blobs,
			now: () => now,
			appended: [],
			downloads: new Map(),
		});

		await store.appendManifest(manifest);
		await store.putBlob(
			hashA,
			new TextEncoder().encode('hello').buffer,
		);
		await expect(store.list([])).resolves.toHaveLength(1);

		now += 5 * 60 * 1000 + 1;
		await expect(store.list([])).resolves.toEqual([]);
		expect(records).toEqual({});
		expect(blobs).toEqual({});
	});

	it('derives a read-only cached view and prunes malformed local records', async () => {
		const records: ConflictRecordCache = {
			[makeConflictManifestPath(conflictId)]: {
				fileId: 'manifest',
				size: 10,
				md5: null,
				record: manifest,
			},
			[makeConflictHeadPath(head)]: {
				fileId: 'head',
				size: 10,
				md5: null,
				record: head,
			},
			'.baidu-sync/conflicts/manifests/bad.json': {
				fileId: 'bad',
				size: 10,
				md5: null,
				record: manifest,
			},
		};
		const store = makeStore({ records, downloads: new Map() });

		expect(store.getCachedStates()).toMatchObject([{
			manifest,
			status: 'open',
		}]);
		expect(records).not.toHaveProperty(
			'.baidu-sync/conflicts/manifests/bad.json',
		);
	});
});
