import { describe, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import type { TokenManager } from '../src/auth/token-manager';
import type { BaiduSyncSettings } from '../src/settings';
import type {
	BaiduNetdiskClient,
	RemoteNetdiskFile,
} from '../src/netdisk/netdisk-client';
import { NetdiskDeletionController } from '../src/netdisk/netdisk-deletion-controller';
import type { DeletionEvent } from '../src/sync/deletion-event';

const noticeState = vi.hoisted(() => ({ messages: [] as string[] }));
vi.mock('obsidian', () => ({
	Notice: class {
		constructor(message: string) {
			noticeState.messages.push(message);
		}
	},
}));

const deleted: DeletionEvent = {
	schemaVersion: 1,
	eventId: 'event-delete-0001',
	kind: 'delete',
	path: 'notes/example.md',
	contentHash: 'a'.repeat(32),
	revision: 1,
	deviceId: 'device-windows',
	createdAt: 123,
};

function makeHarness(localExists: boolean) {
	const eventBytes = new TextEncoder().encode(JSON.stringify(deleted));
	const uploads: Array<{ path: string; bytes: ArrayBuffer }> = [];
	const prepareCalls: unknown[] = [];
	let commits = 0;
	let discards = 0;
	let saves = 0;
	const settings = {
		accountId: 'account-42',
		remoteRoot: '/apps/BaiduSyncPersonal/vault',
		deviceId: 'device-android',
		deletionScope: '["account-42","/apps/BaiduSyncPersonal/vault"]',
		deletionEventCache: {},
		deletionEventCursor: {},
		excludedPatterns: [],
		lastSyncAt: 456,
		syncBaseline: {},
	} as unknown as BaiduSyncSettings;
	const remoteFiles: RemoteNetdiskFile[] = [
		{
			path: `${settings.remoteRoot}/.baidu-sync/deletions/${deleted.eventId}.json`,
			fileId: '10',
			size: eventBytes.byteLength,
			md5: 'b'.repeat(32),
		},
		{
			path: `${settings.remoteRoot}/${deleted.path}`,
			fileId: '11',
			size: 10,
			md5: deleted.contentHash,
		},
	];
	const downloads = new Map([
		['10', eventBytes.buffer],
	]);
	const client = {
		listFiles: async () => remoteFiles,
		downloadFile: async (_token: string, fileId: string) =>
			downloads.get(fileId)!,
		ensureDirectory: async () => undefined,
		uploadFile: async (
			_accessToken: string,
			path: string,
			bytes: ArrayBuffer,
		) => {
			uploads.push({ path, bytes });
			const fileId = String(12 + uploads.length);
			downloads.set(fileId, bytes);
			remoteFiles.push({
				path,
				fileId,
				size: bytes.byteLength,
				md5: null,
			});
			return { fileId };
		},
	} as unknown as BaiduNetdiskClient;
	const tokenManager = {
		getAccessToken: async () => 'token',
	} as unknown as TokenManager;
	const app = {
		vault: {
			configDir: 'config-dir',
			getAbstractFileByPath: () => localExists ? {} : null,
		},
	};
	const controller = new NetdiskDeletionController(
		app as unknown as App,
		client,
		tokenManager,
		() => settings,
		async () => { saves += 1; },
		async (request) => {
			prepareCalls.push(request);
			return {
				hash: deleted.contentHash,
				size: 10,
				commit: async () => { commits += 1; },
				discard: async () => { discards += 1; },
			};
		},
	);
	return {
		controller,
		uploads,
		prepareCalls,
		commits: () => commits,
		discards: () => discards,
		settings,
		saves: () => saves,
	};
}

describe('NetdiskDeletionController', () => {
	it('rechecks the current exclusion rules when restoring an old selection', async () => {
		const h = makeHarness(false);
		h.settings.excludedPatterns = ['notes/**'];
		await expect(h.controller.restoreDeletedPath(deleted.path)).resolves.toBe(false);
		expect(h.uploads).toEqual([]);
		expect(h.prepareCalls).toEqual([]);
	});

	it('refuses to restore over a modified local file', async () => {
		const harness = makeHarness(true);

		await expect(harness.controller.restoreDeletedPath(deleted.path))
			.resolves.toBe(false);

		expect(harness.uploads).toEqual([]);
		expect(harness.saves()).toBe(0);
		expect(noticeState.messages.at(-1)).toContain('已有本地文件');
	});

	it('records a higher-revision restore event when the local path is empty', async () => {
		const harness = makeHarness(false);

		await expect(harness.controller.restoreDeletedPath(deleted.path))
			.resolves.toBe(true);

		expect(harness.prepareCalls).toEqual([{
			accessToken: 'token',
			path: deleted.path,
			fileId: '11',
			size: 10,
			expectedHash: deleted.contentHash,
		}]);
		expect(harness.commits()).toBe(1);
		expect(harness.discards()).toBe(0);
		expect(harness.uploads).toHaveLength(1);
		expect(harness.uploads[0]?.path).toContain('/.baidu-sync/deletions/');
		const restored = JSON.parse(
			new TextDecoder().decode(harness.uploads[0]?.bytes),
		) as DeletionEvent;
		expect(restored).toMatchObject({
			kind: 'restore',
			path: deleted.path,
			contentHash: deleted.contentHash,
			revision: 2,
			deviceId: 'device-android',
		});
		expect(harness.settings.syncBaseline[deleted.path]).toBe(deleted.contentHash);
		expect(harness.settings.deletionEventCursor[deleted.path]).toBe(2);
		expect(harness.saves()).toBe(1);
	});

	it('can record a restore event for conflict resolution without downloading', async () => {
		const harness = makeHarness(false);

		await expect(harness.controller.recordRestoreEvent(
			deleted.path,
			deleted.contentHash,
		)).resolves.toBeUndefined();

		expect(harness.prepareCalls).toEqual([]);
		expect(harness.uploads).toHaveLength(1);
		const restored = JSON.parse(
			new TextDecoder().decode(harness.uploads[0]?.bytes),
		) as DeletionEvent;
		expect(restored).toMatchObject({
			kind: 'restore',
			revision: 2,
			contentHash: deleted.contentHash,
		});
		expect(harness.settings.deletionEventCursor[deleted.path]).toBe(2);
		expect(harness.saves()).toBe(1);
	});

	it('treats the same already-recorded restore as an idempotent retry', async () => {
		const harness = makeHarness(false);

		await harness.controller.recordRestoreEvent(
			deleted.path,
			deleted.contentHash,
		);
		await expect(harness.controller.recordRestoreEvent(
			deleted.path,
			deleted.contentHash,
		)).resolves.toBeUndefined();

		expect(harness.uploads).toHaveLength(1);
	});

	it('returns a validated cached list without contacting baidu netdisk', () => {
		const harness = makeHarness(false);
		harness.settings.deletionEventCache = {
			'.baidu-sync/deletions/event-delete-0001.json': {
				fileId: '10',
				size: 10,
				md5: 'b'.repeat(32),
				event: deleted,
			},
		};

		expect(harness.controller.getCachedDeletedPaths()).toEqual([deleted.path]);
	});

	it('ignores a cached event whose filename does not match its event ID', () => {
		const harness = makeHarness(false);
		harness.settings.deletionEventCache = {
			'.baidu-sync/deletions/event-delete-wrong.json': {
				fileId: '10',
				size: 10,
				md5: 'b'.repeat(32),
				event: deleted,
			},
		};

		expect(harness.controller.getCachedDeletedPaths()).toEqual([]);
	});
});
