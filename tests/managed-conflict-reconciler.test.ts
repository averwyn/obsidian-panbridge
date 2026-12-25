import { describe, expect, it } from 'vitest';
import { reconcileManagedConflicts } from '../src/sync/managed-conflict-reconciler';
import type { ConflictState } from '../src/sync/conflict-record';
import type { DeletionEvent } from '../src/sync/deletion-event';

const hash = 'a'.repeat(32);

function makeState(
	path: string,
	conflictDigit: string,
	status: ConflictState['status'],
): ConflictState {
	const conflictId = `conflict-${conflictDigit.repeat(64)}`;
	const resolution = status === 'resolved'
		? {
			schemaVersion: 1 as const,
			eventId: `resolve-event-device-${conflictDigit}`,
			conflictId,
			observedHeadHashes: [hash],
			decision: 'accept-delete' as const,
			resultHashes: [],
			canonicalHash: null,
			deviceId: 'device-a',
			createdAt: 2,
		}
		: null;
	return {
		manifest: {
			schemaVersion: 1,
			conflictId,
			path,
			kind: status === 'resolved'
				? 'delete-modify'
				: 'content-content',
			baseHash: null,
			initialHeadHashes: status === 'resolved'
				? [hash]
				: [hash, 'b'.repeat(32)],
			...(status === 'resolved' ? { deletionRevision: 1 } : {}),
		},
		heads: [],
		resolutions: resolution ? [resolution] : [],
		status,
		headHashes: status === 'resolved'
			? [hash]
			: [hash, 'b'.repeat(32)],
		resultHashes: [],
		resolution,
	};
}

describe('reconcileManagedConflicts', () => {
	it('reports a resolved deletion independently of an earlier open path', async () => {
		const open = makeState('a.md', '1', 'open');
		const resolved = makeState('z.md', '2', 'resolved');
		const localByPath = new Map([
			['a.md', { path: 'a.md', hash, size: 1 }],
			['z.md', { path: 'z.md', hash, size: 1 }],
		]);
		const remoteByPath = new Map([
			['a.md', {
				path: 'a.md',
				hash,
				size: 1,
				fileId: 'a',
			}],
		]);

		const result = await reconcileManagedConflicts({
			states: [open, resolved],
			conflicts: {
				list: async () => [],
				capture: async () => open,
			},
			local: {
				read: async () => new ArrayBuffer(0),
				write: async () => undefined,
				remove: async () => undefined,
			},
			remote: {
				download: async () => new ArrayBuffer(0),
			},
			localByPath,
			remoteByPath,
			baseline: {},
			deletionEvents: new Map(),
			deletePropagationEnabled: true,
		});

		expect(result.details).toContain(
			`conflict-resolved z.md ${resolved.manifest.conflictId}`,
		);
	});

	it('does not reapply deletion after a restore event is visible', async () => {
		const open = makeState('z.md', '2', 'open');
		open.manifest.kind = 'delete-modify';
		open.manifest.initialHeadHashes = [hash];
		open.manifest.deletionRevision = 1;
		open.headHashes = [hash];
		const restored: DeletionEvent = {
			schemaVersion: 1,
			eventId: 'restore-event-device-a-0001',
			kind: 'restore',
			path: 'z.md',
			contentHash: hash,
			revision: 2,
			deviceId: 'device-a',
			createdAt: 3,
		};
		let removed = 0;

		await reconcileManagedConflicts({
			states: [open],
			conflicts: {
				list: async () => [],
				capture: async () => open,
			},
			local: {
				read: async () => new ArrayBuffer(0),
				write: async () => undefined,
				remove: async () => { removed += 1; },
			},
			remote: {
				download: async () => new ArrayBuffer(0),
			},
			localByPath: new Map([
				['z.md', { path: 'z.md', hash, size: 1 }],
			]),
			remoteByPath: new Map(),
			baseline: {},
			deletionEvents: new Map([['z.md', restored]]),
			deletePropagationEnabled: true,
		});

		expect(removed).toBe(0);
	});
});
