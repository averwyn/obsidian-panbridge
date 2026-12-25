import { describe, expect, it, vi } from 'vitest';
import type { TokenManager } from '../src/auth/token-manager';
import {
	NetdiskConflictController,
	type NetdiskConflictLocalPort,
} from '../src/netdisk/netdisk-conflict-controller';
import type { BaiduNetdiskClient } from '../src/netdisk/netdisk-client';
import type { BaiduSyncSettings } from '../src/settings';
import {
	makeConflictHeadPath,
	makeConflictManifestPath,
	type ConflictHead,
	type ConflictManifest,
} from '../src/sync/conflict-record';
import { makeDeletionScope } from '../src/sync/deletion-event';

vi.mock('obsidian', () => ({
	Notice: class {},
}));

const conflictId = `conflict-${'1'.repeat(64)}`;
const hash = 'a'.repeat(32);
const manifest: ConflictManifest = {
	schemaVersion: 1,
	conflictId,
	path: 'notes/example.md',
	kind: 'delete-modify',
	baseHash: 'b'.repeat(32),
	initialHeadHashes: [hash],
	deletionRevision: 1,
};
const head: ConflictHead = {
	schemaVersion: 1,
	eventId: 'head-event-device-a-0001',
	conflictId,
	contentHash: hash,
	size: 5,
	source: 'local',
	deviceId: 'device-a',
	createdAt: 1,
};

function makeHarness(syncing: boolean) {
	const remoteRoot = '/apps/BaiduSyncPersonal/vault';
	const settings = {
		accountId: 'account-42',
		remoteRoot,
		lastSyncAt: 100,
		conflictScope: makeDeletionScope('account-42', remoteRoot),
		conflictRecordCache: {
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
		},
		conflictBlobCache: {},
		conflictResolutionCursor: {},
		syncBaseline: {},
		deviceId: 'device-a',
	} as unknown as BaiduSyncSettings;
	const listFiles = vi.fn(async () => []);
	const client = {
		listFiles,
		ensureDirectory: async () => undefined,
		uploadFile: async () => ({ fileId: 'new-resolution' }),
	} as unknown as BaiduNetdiskClient;
	const tokenManager = {
		getAccessToken: vi.fn(async () => 'token'),
	} as unknown as TokenManager;
	const local: NetdiskConflictLocalPort = {
		snapshot: async () => null,
		write: async () => undefined,
		remove: async () => undefined,
		exists: async () => false,
	};
	const controller = new NetdiskConflictController(
		client,
		tokenManager,
		() => settings,
		async () => undefined,
		local,
		async () => undefined,
		() => syncing,
	);
	return { controller, listFiles, settings };
}

describe('NetdiskConflictController', () => {
	it('keeps excluded records out of the cache view, sync registry and manual resolution', async () => {
		const h = makeHarness(false);
		h.settings.excludedPatterns = ['notes/**'];
		for (const cached of Object.values(h.settings.conflictRecordCache)) {
			cached.pendingUntil = Date.now() + 60_000;
		}
		expect((await h.controller.listConflicts()).states).toEqual([]);
		const registry = h.controller.createRegistry('token', h.settings.remoteRoot, h.settings.conflictScope, h.listFiles);
		expect(await registry.list()).toEqual([]);
		await expect(h.controller.resolveAction(conflictId, {
			kind: 'accept-delete', label: 'Accept deletion',
		})).resolves.toBe(false);
		expect(h.settings.conflictResolutionCursor).toEqual({});
	});

	it('shows cached conflicts without network access during sync', async () => {
		const harness = makeHarness(true);

		await expect(harness.controller.listConflicts()).resolves
			.toMatchObject({
				readOnly: true,
				states: [{ manifest }],
			});
		expect(harness.listFiles).not.toHaveBeenCalled();
	});

	it('invalidates cached conflicts when account or remote root changes', async () => {
		const harness = makeHarness(true);
		harness.settings.conflictResolutionCursor[conflictId] = 'resolve-old-device';
		harness.settings.remoteRoot =
			'/apps/BaiduSyncPersonal/another-vault';

		await expect(harness.controller.listConflicts()).resolves
			.toMatchObject({ states: [] });
		expect(harness.settings.conflictRecordCache).toEqual({});
		expect(harness.settings.conflictResolutionCursor).toEqual({});
	});

	it('acknowledges a manually completed resolution before the next sync', async () => {
		const harness = makeHarness(false);
		for (const cached of Object.values(harness.settings.conflictRecordCache)) {
			cached.pendingUntil = Date.now() + 60_000;
		}

		await expect(harness.controller.resolveAction(conflictId, {
			kind: 'accept-delete', label: 'Accept deletion',
		})).resolves.toBe(true);

		expect(harness.settings.conflictResolutionCursor[conflictId]).toMatch(/^resolve-/u);
	});
});
