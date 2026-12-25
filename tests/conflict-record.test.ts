import { describe, expect, it } from 'vitest';
import {
	buildConflictStates,
	createConflictEventId,
	createConflictId,
	makeConflictBlobPath,
	makeConflictHeadPath,
	makeConflictManifestPath,
	makeConflictResolutionPath,
	parseConflictHead,
	parseConflictManifest,
	parseConflictResolution,
	serializeConflictHead,
	serializeConflictManifest,
	serializeConflictResolution,
	type ConflictHead,
	type ConflictManifest,
	type ConflictResolution,
} from '../src/sync/conflict-record';

const hashA = 'a'.repeat(32);
const hashB = 'b'.repeat(32);
const hashC = 'c'.repeat(32);

const manifest: ConflictManifest = {
	schemaVersion: 1,
	conflictId: `conflict-${'1'.repeat(64)}`,
	path: 'notes/example.md',
	kind: 'content-content',
	baseHash: '0'.repeat(32),
	initialHeadHashes: [hashA, hashB],
};

const headA: ConflictHead = {
	schemaVersion: 1,
	eventId: 'head-event-device-a-0001',
	conflictId: manifest.conflictId,
	contentHash: hashA,
	size: 10,
	source: 'local',
	deviceId: 'device-windows',
	createdAt: 100,
};

const headB: ConflictHead = {
	...headA,
	eventId: 'head-event-device-b-0001',
	contentHash: hashB,
	source: 'remote',
	deviceId: 'device-android',
	createdAt: 101,
};

describe('conflict record protocol', () => {
	it('creates the same conflict ID regardless of head order', async () => {
		const first = await createConflictId({
			scope: 'account-and-root',
			path: manifest.path,
			kind: manifest.kind,
			baseHash: manifest.baseHash,
			headHashes: [hashA, hashB],
		});
		const second = await createConflictId({
			scope: 'account-and-root',
			path: manifest.path,
			kind: manifest.kind,
			baseHash: manifest.baseHash,
			headHashes: [hashB, hashA, hashA],
		});

		expect(first).toBe(second);
		expect(first).toMatch(/^conflict-[0-9a-f]{64}$/u);
	});

	it('creates safe unique event IDs for immutable conflict events', () => {
		const eventId = createConflictEventId(
			'head',
			'device-windows',
			100,
			() => 0.123456789,
		);

		expect(eventId).toMatch(/^head-[A-Za-z0-9_-]{8,123}$/u);
	});

	it('includes deletion revision in delete-modify identity', async () => {
		const first = await createConflictId({
			scope: 'account-and-root',
			path: manifest.path,
			kind: 'delete-modify',
			baseHash: manifest.baseHash,
			headHashes: [hashA],
			deletionRevision: 1,
		});
		const second = await createConflictId({
			scope: 'account-and-root',
			path: manifest.path,
			kind: 'delete-modify',
			baseHash: manifest.baseHash,
			headHashes: [hashA],
			deletionRevision: 2,
		});

		expect(first).not.toBe(second);
	});

	it('round-trips strictly validated immutable records', () => {
		const resolution: ConflictResolution = {
			schemaVersion: 1,
			eventId: 'resolve-event-device-a-0001',
			conflictId: manifest.conflictId,
			observedHeadHashes: [hashA, hashB],
			decision: 'keep-local',
			resultHashes: [hashA],
			canonicalHash: hashA,
			deviceId: 'device-windows',
			createdAt: 200,
		};

		expect(parseConflictManifest(serializeConflictManifest(manifest)))
			.toEqual(manifest);
		expect(parseConflictHead(serializeConflictHead(headA))).toEqual(headA);
		expect(parseConflictResolution(serializeConflictResolution(resolution)))
			.toEqual(resolution);
		expect(() => parseConflictManifest(JSON.stringify({
			...manifest,
			path: '../escape.md',
		}))).toThrow('Invalid conflict manifest');
		expect(() => parseConflictResolution(JSON.stringify({
			...resolution,
			resultHashes: [hashC, hashC],
		}))).toThrow('Invalid conflict resolution');
	});

	it('derives open and resolved state without mutable status files', () => {
		const resolution: ConflictResolution = {
			schemaVersion: 1,
			eventId: 'resolve-event-device-a-0001',
			conflictId: manifest.conflictId,
			observedHeadHashes: [hashA, hashB],
			decision: 'keep-local',
			resultHashes: [hashA],
			canonicalHash: hashA,
			deviceId: 'device-windows',
			createdAt: 200,
		};

		expect(buildConflictStates([manifest], [headA, headB], [])[0])
			.toMatchObject({
				status: 'open',
				headHashes: [hashA, hashB],
			});
		expect(buildConflictStates(
			[manifest],
			[headA, headB],
			[resolution],
		)[0]).toMatchObject({
			status: 'resolved',
			resultHashes: [hashA],
		});
	});

	it('reopens a resolved conflict when a new unknown head appears', () => {
		const resolution: ConflictResolution = {
			schemaVersion: 1,
			eventId: 'resolve-event-device-a-0001',
			conflictId: manifest.conflictId,
			observedHeadHashes: [hashA, hashB],
			decision: 'keep-local',
			resultHashes: [hashA],
			canonicalHash: hashA,
			deviceId: 'device-windows',
			createdAt: 200,
		};
		const newHead: ConflictHead = {
			...headA,
			eventId: 'head-event-device-c-0001',
			contentHash: hashC,
			size: 11,
			createdAt: 300,
		};

		expect(buildConflictStates(
			[manifest],
			[headA, headB, newHead],
			[resolution],
		)[0]).toMatchObject({
			status: 'open',
			headHashes: [hashA, hashB, hashC],
		});
	});

	it('keeps concurrent resolutions open when they choose different results', () => {
		const resolutionA: ConflictResolution = {
			schemaVersion: 1,
			eventId: 'resolve-event-device-a-0001',
			conflictId: manifest.conflictId,
			observedHeadHashes: [hashA, hashB],
			decision: 'keep-local',
			resultHashes: [hashA],
			canonicalHash: hashA,
			deviceId: 'device-windows',
			createdAt: 200,
		};
		const resolutionB: ConflictResolution = {
			...resolutionA,
			eventId: 'resolve-event-device-b-0001',
			decision: 'keep-remote',
			resultHashes: [hashB],
			canonicalHash: hashB,
			deviceId: 'device-android',
			createdAt: 201,
		};

		expect(buildConflictStates(
			[manifest],
			[headA, headB],
			[resolutionA, resolutionB],
		)[0]).toMatchObject({
			status: 'open',
			headHashes: [hashA, hashB],
			resultHashes: [hashA, hashB],
		});
	});

	it('requires an alternate path when both versions are kept', () => {
		const keepBoth: ConflictResolution = {
			schemaVersion: 1,
			eventId: 'resolve-event-device-a-0001',
			conflictId: manifest.conflictId,
			observedHeadHashes: [hashA, hashB],
			decision: 'keep-both',
			resultHashes: [hashA, hashB],
			canonicalHash: hashA,
			alternatePath: 'notes/example (device copy).md',
			deviceId: 'device-windows',
			createdAt: 200,
		};

		expect(parseConflictResolution(serializeConflictResolution(keepBoth)))
			.toEqual(keepBoth);
		expect(() => serializeConflictResolution({
			...keepBoth,
			alternatePath: undefined,
		})).toThrow('Invalid conflict resolution');
	});

	it('accepts a save-as resolution without a canonical original', () => {
		const saveAs: ConflictResolution = {
			schemaVersion: 1,
			eventId: 'resolve-event-device-a-save-as',
			conflictId: manifest.conflictId,
			observedHeadHashes: [hashA],
			decision: 'save-modification-as',
			resultHashes: [hashA],
			canonicalHash: null,
			alternatePath: 'notes/example saved.md',
			deviceId: 'device-windows',
			createdAt: 201,
		};

		expect(parseConflictResolution(serializeConflictResolution(saveAs)))
			.toEqual(saveAs);
	});

	it('uses deterministic metadata and blob paths', () => {
		expect(makeConflictManifestPath(manifest.conflictId)).toBe(
			`.baidu-sync/conflicts/manifests/${manifest.conflictId}.json`,
		);
		expect(makeConflictHeadPath(headA)).toBe(
			`.baidu-sync/conflicts/heads/${manifest.conflictId}/${hashA}/${headA.eventId}.json`,
		);
		expect(makeConflictResolutionPath({
			eventId: 'resolve-event-device-a-0001',
			conflictId: manifest.conflictId,
		})).toBe(
			`.baidu-sync/conflicts/resolutions/${manifest.conflictId}/resolve-event-device-a-0001.json`,
		);
		expect(makeConflictBlobPath(hashA)).toBe(
			`.baidu-sync/conflicts/blobs/md5/aa/${hashA}`,
		);
	});
});
