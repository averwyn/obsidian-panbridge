import { describe, expect, it } from 'vitest';
import {
	type ConflictCaptureRequest,
} from '../src/sync/conflict-registry';
import {
	type ConflictHead,
	type ConflictManifest,
	type ConflictResolution,
	type ConflictState,
} from '../src/sync/conflict-record';
import { md5ArrayBuffer } from '../src/sync/content-hash';
import type { DeletionEvent } from '../src/sync/deletion-event';
import { SyncEngine } from '../src/sync/sync-engine';

const baseHash = '0'.repeat(32);
const localBytes = new TextEncoder().encode('local').buffer;
const remoteBytes = new TextEncoder().encode('remote').buffer;
const thirdBytes = new TextEncoder().encode('third').buffer;
const localHash = md5ArrayBuffer(localBytes);
const remoteHash = md5ArrayBuffer(remoteBytes);
const thirdHash = md5ArrayBuffer(thirdBytes);
const conflictId = `conflict-${'1'.repeat(64)}`;

function makeManifest(
	kind: ConflictManifest['kind'] = 'content-content',
): ConflictManifest {
	return {
		schemaVersion: 1,
		conflictId,
		path: 'note.md',
		kind,
		baseHash,
		initialHeadHashes: kind === 'delete-modify'
			? [localHash]
			: [localHash, remoteHash].sort(),
		...(kind === 'delete-modify' ? { deletionRevision: 1 } : {}),
	};
}

function makeHead(
	contentHash: string,
	eventId: string,
): ConflictHead {
	return {
		schemaVersion: 1,
		eventId,
		conflictId,
		contentHash,
		size: 5,
		source: 'local',
		deviceId: 'device-windows',
		createdAt: 100,
	};
}

function makeOpenState(
	kind: ConflictManifest['kind'] = 'content-content',
): ConflictState {
	const manifest = makeManifest(kind);
	const hashes = manifest.initialHeadHashes;
	return {
		manifest,
		heads: hashes.map((hash, index) =>
			makeHead(hash, `head-event-device-${index}-0001`)),
		resolutions: [],
		status: 'open',
		headHashes: hashes,
		resultHashes: [],
		resolution: null,
	};
}

function makeResolvedState(
	canonicalHash: string | null,
	decision: ConflictResolution['decision'] = 'keep-remote',
	kind: ConflictManifest['kind'] = 'content-content',
): ConflictState {
	const open = makeOpenState(kind);
	const resolution: ConflictResolution = {
		schemaVersion: 1,
		eventId: 'resolve-event-device-a-0001',
		conflictId,
		observedHeadHashes: open.headHashes,
		decision,
		resultHashes: canonicalHash === null ? [] : [canonicalHash],
		canonicalHash,
		deviceId: 'device-windows',
		createdAt: 200,
	};
	return {
		...open,
		resolutions: [resolution],
		status: 'resolved',
		resultHashes: resolution.resultHashes,
		resolution,
	};
}

describe('SyncEngine managed conflicts', () => {
	it('archives both branches before replacing the original with the remote version', async () => {
		const events: string[] = [];
		const captures: ConflictCaptureRequest[] = [];
		const baseline = { 'note.md': baseHash };
		const engine = new SyncEngine({
			local: {
				list: async () => [{
					path: 'note.md',
					hash: localHash,
					size: localBytes.byteLength,
				}],
				read: async () => localBytes,
				write: async (path, bytes) => {
					events.push(`write:${path}:${md5ArrayBuffer(bytes)}`);
				},
			},
			remote: {
				list: async () => [{
					path: 'note.md',
					hash: remoteHash,
					size: remoteBytes.byteLength,
					fileId: 'remote',
				}],
				upload: async () => undefined,
				download: async () => remoteBytes,
			},
			baseline,
			conflicts: {
				list: async () => [],
				capture: async (request) => {
					events.push('capture');
					captures.push(request);
					return makeOpenState();
				},
			},
		});

		const summary = await engine.run();

		expect(events).toEqual([
			'capture',
			`write:note.md:${remoteHash}`,
		]);
		expect(captures[0]?.branches.map((branch) => branch.contentHash))
			.toEqual([localHash, remoteHash]);
		expect(baseline['note.md']).toBe(remoteHash);
		expect(summary).toMatchObject({ conflicts: 1, failed: 0 });
		expect(summary.details).toContain(`conflict-open note.md ${conflictId}`);
	});

	it('reports the same open conflict without creating another copy', async () => {
		let captures = 0;
		let writes = 0;
		const baseline = { 'note.md': remoteHash };
		const engine = new SyncEngine({
			local: {
				list: async () => [{
					path: 'note.md',
					hash: remoteHash,
					size: remoteBytes.byteLength,
				}],
				read: async () => remoteBytes,
				write: async () => { writes += 1; },
			},
			remote: {
				list: async () => [{
					path: 'note.md',
					hash: remoteHash,
					size: remoteBytes.byteLength,
					fileId: 'remote',
				}],
				upload: async () => undefined,
				download: async () => remoteBytes,
			},
			baseline,
			conflicts: {
				list: async () => [makeOpenState()],
				capture: async () => {
					captures += 1;
					return makeOpenState();
				},
			},
		});

		const summary = await engine.run();

		expect(captures).toBe(0);
		expect(writes).toBe(0);
		expect(summary).toMatchObject({ conflicts: 1, failed: 0 });
		expect(summary.details).toEqual([
			`conflict-open note.md ${conflictId}`,
		]);
	});

	it('applies a resolved winner on another device when local bytes are a known head', async () => {
		const writes: string[] = [];
		const baseline = { 'note.md': baseHash };
		const engine = new SyncEngine({
			local: {
				list: async () => [{
					path: 'note.md',
					hash: localHash,
					size: localBytes.byteLength,
				}],
				read: async () => localBytes,
				write: async (path, bytes) => {
					writes.push(`${path}:${md5ArrayBuffer(bytes)}`);
				},
			},
			remote: {
				list: async () => [{
					path: 'note.md',
					hash: remoteHash,
					size: remoteBytes.byteLength,
					fileId: 'winner',
				}],
				upload: async () => undefined,
				download: async () => remoteBytes,
			},
			baseline,
			conflicts: {
				list: async () => [makeResolvedState(remoteHash)],
				capture: async () => {
					throw new Error('known losing head must not be recaptured');
				},
			},
		});

		const summary = await engine.run();

		expect(writes).toEqual([`note.md:${remoteHash}`]);
		expect(baseline['note.md']).toBe(remoteHash);
		expect(summary.details).toContain(`conflict-resolved note.md ${conflictId}`);
		expect(summary.conflicts).toBe(0);
	});

	it('archives an unknown local edit before applying an earlier resolution', async () => {
		const events: string[] = [];
		const captures: ConflictCaptureRequest[] = [];
		const baseline = { 'note.md': baseHash };
		const engine = new SyncEngine({
			local: {
				list: async () => [{
					path: 'note.md',
					hash: thirdHash,
					size: thirdBytes.byteLength,
				}],
				read: async () => thirdBytes,
				write: async () => { events.push('write'); },
			},
			remote: {
				list: async () => [{
					path: 'note.md',
					hash: remoteHash,
					size: remoteBytes.byteLength,
					fileId: 'winner',
				}],
				upload: async () => undefined,
				download: async () => remoteBytes,
			},
			baseline,
			conflicts: {
				list: async () => [makeResolvedState(remoteHash)],
				capture: async (request) => {
					events.push('capture');
					captures.push(request);
					return {
						...makeOpenState(),
						headHashes: [localHash, remoteHash, thirdHash].sort(),
					};
				},
			},
		});

		const summary = await engine.run();

		expect(events).toEqual(['capture', 'write']);
		expect(captures[0]).toMatchObject({
			existingConflictId: conflictId,
			branches: [{ contentHash: thirdHash }],
		});
		expect(summary.conflicts).toBe(1);
	});

	it('archives a local modification before applying a deletion tombstone', async () => {
		const oldBytes = new TextEncoder().encode('old').buffer;
		const modifiedBytes = new TextEncoder().encode('modified').buffer;
		const oldHash = md5ArrayBuffer(oldBytes);
		const modifiedHash = md5ArrayBuffer(modifiedBytes);
		const deletion: DeletionEvent = {
			schemaVersion: 1,
			eventId: 'delete-event-device-a-0001',
			kind: 'delete',
			path: 'note.md',
			contentHash: oldHash,
			revision: 1,
			deviceId: 'device-windows',
			createdAt: 100,
		};
		const events: string[] = [];
		const captures: ConflictCaptureRequest[] = [];
		const engine = new SyncEngine({
			local: {
				list: async () => [{
					path: 'note.md',
					hash: modifiedHash,
					size: modifiedBytes.byteLength,
				}],
				read: async () => modifiedBytes,
				write: async () => undefined,
				remove: async () => { events.push('remove'); },
			},
			remote: {
				list: async () => [{
					path: 'note.md',
					hash: oldHash,
					size: oldBytes.byteLength,
					fileId: 'retained',
				}],
				upload: async () => undefined,
				download: async () => oldBytes,
				listDeletionEvents: async () => [deletion],
			},
			baseline: { 'note.md': oldHash },
			deletionPropagation: {
				enabled: true,
				deviceId: 'device-android',
			},
			conflicts: {
				list: async () => [],
				capture: async (request) => {
					events.push('capture');
					captures.push(request);
					return makeOpenState('delete-modify');
				},
			},
		});

		const summary = await engine.run();

		expect(events).toEqual(['capture', 'remove']);
		expect(captures[0]).toMatchObject({
			path: 'note.md',
			kind: 'delete-modify',
			deletionRevision: 1,
			branches: [{ contentHash: modifiedHash }],
		});
		expect(summary).toMatchObject({ deleted: 1, conflicts: 1, failed: 0 });
	});

	it('applies an accepted deletion to a known head on another device', async () => {
		const oldBytes = new TextEncoder().encode('old').buffer;
		const oldHash = md5ArrayBuffer(oldBytes);
		const deletion: DeletionEvent = {
			schemaVersion: 1,
			eventId: 'delete-event-device-a-0001',
			kind: 'delete',
			path: 'note.md',
			contentHash: oldHash,
			revision: 1,
			deviceId: 'device-windows',
			createdAt: 100,
		};
		let removed = 0;
		const resolved = makeResolvedState(
			null,
			'accept-delete',
			'delete-modify',
		);
		const engine = new SyncEngine({
			local: {
				list: async () => [{
					path: 'note.md',
					hash: localHash,
					size: localBytes.byteLength,
				}],
				read: async () => localBytes,
				write: async () => undefined,
				remove: async () => { removed += 1; },
			},
			remote: {
				list: async () => [{
					path: 'note.md',
					hash: oldHash,
					size: oldBytes.byteLength,
					fileId: 'retained',
				}],
				upload: async () => undefined,
				download: async () => oldBytes,
				listDeletionEvents: async () => [deletion],
			},
			baseline: { 'note.md': oldHash },
			deletionPropagation: {
				enabled: true,
				deviceId: 'device-android',
			},
			conflicts: {
				list: async () => [resolved],
				capture: async () => {
					throw new Error('accepted known head must not be recaptured');
				},
			},
		});

		const summary = await engine.run();

		expect(removed).toBe(1);
		expect(summary).toMatchObject({ deleted: 1, conflicts: 0, failed: 0 });
		expect(summary.details).toContain(`conflict-resolved note.md ${conflictId}`);
	});
});
