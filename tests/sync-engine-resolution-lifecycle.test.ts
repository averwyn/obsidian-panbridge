import { describe, expect, it } from 'vitest';
import type { ConflictState } from '../src/sync/conflict-record';
import { md5ArrayBuffer } from '../src/sync/content-hash';
import type { DeletionEvent } from '../src/sync/deletion-event';
import { SyncEngine } from '../src/sync/sync-engine';

const encode = (text: string) => new TextEncoder().encode(text).buffer;
const decode = (value: ArrayBuffer | null) => value && new TextDecoder().decode(value);

function makeHarness() {
	let local: ArrayBuffer | null = encode('loser');
	let remote = encode('winner');
	const winnerHash = md5ArrayBuffer(remote);
	const loserHash = md5ArrayBuffer(local);
	const conflictId = `conflict-${'1'.repeat(64)}`;
	const baseline: Record<string, string> = { 'note.md': md5ArrayBuffer(encode('base')) };
	const conflictResolutionCursor: Record<string, string> = {};
	const deletions: DeletionEvent[] = [];
	const resolution = {
		schemaVersion: 1 as const, eventId: 'resolve-device-a-1', conflictId,
		observedHeadHashes: [winnerHash, loserHash], decision: 'keep-remote' as const,
		resultHashes: [winnerHash], canonicalHash: winnerHash, deviceId: 'device-a', createdAt: 1,
	};
	const state: ConflictState = {
		manifest: {
			schemaVersion: 1, conflictId, path: 'note.md', kind: 'content-content',
			baseHash: baseline['note.md']!, initialHeadHashes: [winnerHash, loserHash],
		},
		heads: [], resolutions: [resolution], status: 'resolved',
		headHashes: [winnerHash, loserHash], resultHashes: [winnerHash], resolution,
	};
	const run = () => new SyncEngine({
		baseline, conflictResolutionCursor,
		deletionPropagation: { enabled: true, deviceId: 'device-a' },
		local: {
			list: async () => local === null ? [] : [{
				path: 'note.md', hash: md5ArrayBuffer(local), size: local.byteLength,
			}],
			read: async () => {
				if (local === null) throw new Error('missing local file');
				return local;
			},
			write: async (_path, value, expectedHash) => {
				expect(local === null ? null : md5ArrayBuffer(local)).toBe(expectedHash);
				local = value;
			},
			remove: async () => { local = null; },
		},
		remote: {
			list: async () => [{
				path: 'note.md', hash: md5ArrayBuffer(remote), size: remote.byteLength, fileId: '1',
			}],
			download: async () => remote,
			upload: async (_path, value) => { remote = value; },
			listDeletionEvents: async () => [...deletions],
			recordDeletionEvent: async (event) => { deletions.push(event); },
		},
		conflicts: {
			list: async () => [state],
			capture: async () => { throw new Error('ordinary follow-up changes must not reopen old conflicts'); },
		},
	}).run();
	return {
		run, baseline, conflictResolutionCursor, deletions,
		setLocal: (text: string | null) => { local = text === null ? null : encode(text); },
		setRemote: (text: string) => { remote = encode(text); },
		getLocal: () => decode(local), getRemote: () => decode(remote),
	};
}

describe('SyncEngine after a conflict resolution', () => {
	it('continues bidirectional editing across later runs after accepting the winner once', async () => {
		const harness = makeHarness();
		expect((await harness.run()).failed).toBe(0);
		expect(harness.getLocal()).toBe('winner');

		harness.setLocal('first local edit');
		expect(await harness.run()).toMatchObject({ uploaded: 1, conflicts: 0, failed: 0 });
		expect(harness.getRemote()).toBe('first local edit');

		harness.setRemote('later remote edit');
		expect(await harness.run()).toMatchObject({ downloaded: 1, conflicts: 0, failed: 0 });
		expect(harness.getLocal()).toBe('later remote edit');

		harness.setLocal('another local edit');
		expect(await harness.run()).toMatchObject({ uploaded: 1, conflicts: 0, failed: 0 });
		expect(harness.getRemote()).toBe('another local edit');
		expect(harness.baseline['note.md']).toBe(md5ArrayBuffer(encode('another local edit')));
	});

	it('propagates a later local deletion instead of restoring the historical winner', async () => {
		const harness = makeHarness();
		await harness.run();
		harness.setLocal(null);

		expect(await harness.run()).toMatchObject({ deleted: 1, downloaded: 0, conflicts: 0, failed: 0 });
		expect(harness.getLocal()).toBeNull();
		expect(harness.deletions).toHaveLength(1);
		expect(harness.deletions[0]?.contentHash).toBe(md5ArrayBuffer(encode('winner')));
	});
});
