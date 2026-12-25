import { describe, expect, it } from 'vitest';
import type { DeletionEvent } from '../src/sync/deletion-event';
import { buildSyncPlan, MAX_SYNC_FILE_BYTES } from '../src/sync/sync-planner';

describe('buildSyncPlan', () => {
	it('plans first-run uploads and downloads without treating missing files as deletions', () => {
		const plan = buildSyncPlan(
			[{ path: 'local.md', hash: 'local', size: 10 }],
			[{ path: 'remote.md', hash: 'remote', size: 20, fileId: '2' }],
			{},
		);

		expect(plan).toEqual([
			{ action: 'upload', path: 'local.md', hash: 'local' },
			{ action: 'download', path: 'remote.md', hash: 'remote', fileId: '2', size: 20 },
		]);
	});

	it('reports a conflict when both sides changed from the baseline', () => {
		const plan = buildSyncPlan(
			[{ path: 'note.md', hash: 'local-new', size: 10 }],
			[{ path: 'note.md', hash: 'remote-new', size: 10, fileId: '3' }],
			{ 'note.md': 'old' },
		);

		expect(plan).toEqual([{ action: 'conflict', path: 'note.md', fileId: '3', size: 10 }]);
	});

	it('plans large files for multipart upload', () => {
		const plan = buildSyncPlan(
			[{ path: 'large.bin', hash: 'large', size: 8 * 1024 * 1024 }],
			[],
			{},
		);

		expect(plan).toEqual([{ action: 'upload', path: 'large.bin', hash: 'large' }]);
	});

	it('sorts paths deterministically', () => {
		const plan = buildSyncPlan(
			[
				{ path: 'z.md', hash: 'z', size: 1 },
				{ path: 'a.md', hash: 'a', size: 1 },
			],
			[],
			{},
		);
		expect(plan.map((item) => item.path)).toEqual(['a.md', 'z.md']);
	});

	it('keeps an Android memory guard for extremely large files', () => {
		const plan = buildSyncPlan(
			[{ path: 'huge.bin', hash: 'huge', size: MAX_SYNC_FILE_BYTES + 1 }],
			[],
			{},
		);
		expect(plan).toEqual([{ action: 'skip-too-large', path: 'huge.bin' }]);
	});

	it('records a tombstone instead of restoring an unchanged locally deleted file', () => {
		const plan = buildSyncPlan(
			[],
			[{ path: 'note.md', hash: 'a'.repeat(32), size: 10, fileId: '1' }],
			{ 'note.md': 'a'.repeat(32) },
			[],
			true,
		);

		expect(plan).toEqual([{
			action: 'record-delete',
			path: 'note.md',
			hash: 'a'.repeat(32),
			previousRevision: 0,
		}]);
	});

	it('applies an active deletion only to an unchanged local copy', () => {
		const event: DeletionEvent = {
			schemaVersion: 1,
			eventId: 'event-delete-0001',
			kind: 'delete',
			path: 'note.md',
			contentHash: 'a'.repeat(32),
			revision: 1,
			deviceId: 'device-windows',
			createdAt: 1,
		};

		expect(buildSyncPlan(
			[{ path: 'note.md', hash: 'a'.repeat(32), size: 10 }],
			[{ path: 'note.md', hash: 'a'.repeat(32), size: 10, fileId: '1' }],
			{ 'note.md': 'a'.repeat(32) },
			[event],
			true,
		)).toEqual([{ action: 'delete-local', path: 'note.md' }]);

		expect(buildSyncPlan(
			[{ path: 'note.md', hash: 'b'.repeat(32), size: 11 }],
			[{ path: 'note.md', hash: 'a'.repeat(32), size: 10, fileId: '1' }],
			{ 'note.md': 'a'.repeat(32) },
			[event],
			true,
		)).toEqual([{ action: 'delete-conflict', path: 'note.md' }]);
	});

	it('does not resurrect or delete a tombstoned file while propagation is disabled', () => {
		const event: DeletionEvent = {
			schemaVersion: 1,
			eventId: 'event-delete-0001',
			kind: 'delete',
			path: 'note.md',
			contentHash: 'a'.repeat(32),
			revision: 1,
			deviceId: 'device-windows',
			createdAt: 1,
		};

		expect(buildSyncPlan(
			[{ path: 'note.md', hash: 'a'.repeat(32), size: 10 }],
			[{ path: 'note.md', hash: 'a'.repeat(32), size: 10, fileId: '1' }],
			{ 'note.md': 'a'.repeat(32) },
			[event],
			false,
		)).toEqual([{ action: 'skip-delete-disabled', path: 'note.md' }]);
	});

	it('lets a later restore event make the retained remote body live again', () => {
		const events: DeletionEvent[] = [
			{
				schemaVersion: 1,
				eventId: 'event-delete-0001',
				kind: 'delete',
				path: 'note.md',
				contentHash: 'a'.repeat(32),
				revision: 1,
				deviceId: 'device-windows',
				createdAt: 1,
			},
			{
				schemaVersion: 1,
				eventId: 'event-restore-0002',
				kind: 'restore',
				path: 'note.md',
				contentHash: 'a'.repeat(32),
				revision: 2,
				deviceId: 'device-windows',
				createdAt: 2,
			},
		];

		expect(buildSyncPlan(
			[],
			[{ path: 'note.md', hash: 'a'.repeat(32), size: 10, fileId: '1' }],
			{ 'note.md': 'a'.repeat(32) },
			events,
			true,
		)).toEqual([{
			action: 'download',
			path: 'note.md',
			hash: 'a'.repeat(32),
			fileId: '1',
			size: 10,
		}]);
	});

	it('allows a new deletion after the restored generation has been observed', () => {
		const restored: DeletionEvent = {
			schemaVersion: 1,
			eventId: 'event-restore-0002',
			kind: 'restore',
			path: 'note.md',
			contentHash: 'a'.repeat(32),
			revision: 2,
			deviceId: 'device-windows',
			createdAt: 2,
		};

		expect(buildSyncPlan(
			[],
			[{ path: 'note.md', hash: 'a'.repeat(32), size: 10, fileId: '1' }],
			{ 'note.md': 'a'.repeat(32) },
			[restored],
			true,
			{ 'note.md': 2 },
		)).toEqual([{
			action: 'record-delete',
			path: 'note.md',
			hash: 'a'.repeat(32),
			previousRevision: 2,
		}]);
	});
});
