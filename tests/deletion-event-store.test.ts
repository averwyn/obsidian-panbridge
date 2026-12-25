import { describe, expect, it } from 'vitest';
import type { DeletionEvent } from '../src/sync/deletion-event';
import {
	DeletionEventStore,
	type DeletionEventCache,
	type DeletionEventRemoteFile,
} from '../src/netdisk/deletion-event-store';

const event: DeletionEvent = {
	schemaVersion: 1,
	eventId: 'event-delete-0001',
	kind: 'delete',
	path: 'notes/example.md',
	contentHash: 'a'.repeat(32),
	revision: 1,
	deviceId: 'device-windows',
	createdAt: 123,
};

const file: DeletionEventRemoteFile = {
	path: '/apps/BaiduSyncPersonal/vault/.baidu-sync/deletions/event-delete-0001.json',
	fileId: '10',
	size: JSON.stringify(event).length,
	md5: 'b'.repeat(32),
};

describe('DeletionEventStore', () => {
	it('downloads unseen events once and then reuses the validated local cache', async () => {
		const downloads: string[] = [];
		const cache: DeletionEventCache = {};
		const store = new DeletionEventStore({
			remoteRoot: '/apps/BaiduSyncPersonal/vault',
			cache,
			download: async (fileId) => {
				downloads.push(fileId);
				return new TextEncoder().encode(JSON.stringify(event)).buffer;
			},
			append: async () => ({ fileId: 'unused' }),
		});

		await expect(store.list([file])).resolves.toEqual([event]);
		await expect(store.list([file])).resolves.toEqual([event]);

		expect(downloads).toEqual(['10']);
		expect(cache['.baidu-sync/deletions/event-delete-0001.json']?.event).toEqual(event);
	});

	it('redownloads a cached event when the remote file signature changes', async () => {
		const downloads: string[] = [];
		const cache: DeletionEventCache = {
			'.baidu-sync/deletions/event-delete-0001.json': {
				fileId: 'old',
				size: file.size,
				md5: file.md5,
				event,
			},
		};
		const store = new DeletionEventStore({
			remoteRoot: '/apps/BaiduSyncPersonal/vault',
			cache,
			download: async (fileId) => {
				downloads.push(fileId);
				return new TextEncoder().encode(JSON.stringify(event)).buffer;
			},
			append: async () => ({ fileId: 'unused' }),
		});

		await store.list([file]);

		expect(downloads).toEqual(['10']);
	});

	it('redownloads a cache entry whose event ID does not match the remote filename', async () => {
		const downloads: string[] = [];
		const cache: DeletionEventCache = {
			'.baidu-sync/deletions/event-delete-0001.json': {
				fileId: file.fileId,
				size: file.size,
				md5: file.md5,
				event: { ...event, eventId: 'event-delete-9999' },
			},
		};
		const store = new DeletionEventStore({
			remoteRoot: '/apps/BaiduSyncPersonal/vault',
			cache,
			download: async (fileId) => {
				downloads.push(fileId);
				return new TextEncoder().encode(JSON.stringify(event)).buffer;
			},
			append: async () => ({ fileId: 'unused' }),
		});

		await expect(store.list([file])).resolves.toEqual([event]);
		expect(downloads).toEqual(['10']);
	});

	it('rejects oversized metadata and an event whose ID does not match its filename', async () => {
		const store = new DeletionEventStore({
			remoteRoot: '/apps/BaiduSyncPersonal/vault',
			cache: {},
			download: async () => new TextEncoder().encode(JSON.stringify({
				...event,
				eventId: 'event-delete-9999',
			})).buffer,
			append: async () => ({ fileId: 'unused' }),
		});

		await expect(store.list([{ ...file, size: 20_000 }]))
			.rejects.toThrow('Deletion event file is too large');
		await expect(store.list([file]))
			.rejects.toThrow('Deletion event filename does not match its ID');
	});

	it('appends immutable event JSON and caches the returned remote signature', async () => {
		const appended: Array<{ path: string; bytes: ArrayBuffer; md5: string }> = [];
		const cache: DeletionEventCache = {};
		const store = new DeletionEventStore({
			remoteRoot: '/apps/BaiduSyncPersonal/vault/',
			cache,
			download: async () => new ArrayBuffer(0),
			append: async (path, bytes, md5) => {
				appended.push({ path, bytes, md5 });
				return { fileId: '20' };
			},
		});

		await store.append(event);

		expect(appended).toHaveLength(1);
		expect(appended[0]?.path).toBe(
			'/apps/BaiduSyncPersonal/vault/.baidu-sync/deletions/event-delete-0001.json',
		);
		expect(appended[0]?.md5).toMatch(/^[0-9a-f]{32}$/u);
		expect(JSON.parse(new TextDecoder().decode(appended[0]?.bytes))).toEqual(event);
		expect(cache['.baidu-sync/deletions/event-delete-0001.json'])
			.toMatchObject({ fileId: '20', event });
	});

	it('keeps a newly appended event authoritative during remote list propagation delay', async () => {
		let now = 1_000;
		const cache: DeletionEventCache = {};
		const store = new DeletionEventStore({
			remoteRoot: '/apps/BaiduSyncPersonal/vault',
			cache,
			now: () => now,
			download: async () => new ArrayBuffer(0),
			append: async () => ({ fileId: '20' }),
		});

		await store.append(event);
		await expect(store.list([])).resolves.toEqual([event]);

		now += 5 * 60 * 1000 + 1;
		await expect(store.list([])).resolves.toEqual([]);
		expect(cache).toEqual({});
	});

	it('prunes cached events that no longer exist remotely', async () => {
		const cache: DeletionEventCache = {
			'.baidu-sync/deletions/event-delete-0001.json': {
				fileId: file.fileId,
				size: file.size,
				md5: file.md5,
				event,
			},
		};
		const store = new DeletionEventStore({
			remoteRoot: '/apps/BaiduSyncPersonal/vault',
			cache,
			download: async () => new ArrayBuffer(0),
			append: async () => ({ fileId: 'unused' }),
		});

		await expect(store.list([])).resolves.toEqual([]);
		expect(cache).toEqual({});
	});

	it('never trusts malformed pending metadata loaded from local settings', async () => {
		const cache = {
			'.baidu-sync/deletions/event-delete-0001.json': {
				fileId: file.fileId,
				size: file.size,
				md5: file.md5,
				pendingUntil: 10_000,
				event: { ...event, path: '../escape.md' },
			},
		} as DeletionEventCache;
		const store = new DeletionEventStore({
			remoteRoot: '/apps/BaiduSyncPersonal/vault',
			cache,
			now: () => 1_000,
			download: async () => new ArrayBuffer(0),
			append: async () => ({ fileId: 'unused' }),
		});

		await expect(store.list([])).resolves.toEqual([]);
		expect(cache).toEqual({});
	});
});
