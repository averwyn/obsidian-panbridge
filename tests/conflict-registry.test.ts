import { describe, expect, it } from 'vitest';
import {
	ConflictRegistry,
	type ConflictRepository,
} from '../src/sync/conflict-registry';
import {
	buildConflictStates,
	type ConflictHead,
	type ConflictManifest,
	type ConflictResolution,
} from '../src/sync/conflict-record';

const localBytes = new TextEncoder().encode('local').buffer;
const remoteBytes = new TextEncoder().encode('remote').buffer;
const localHash = 'f5ddaf0ca7929578b408c909429f68f2';
const remoteHash = '2c18e486683a3db1e645ad8523223b72';

function makeRepository() {
	const operations: string[] = [];
	const manifests: ConflictManifest[] = [];
	const heads: ConflictHead[] = [];
	const resolutions: ConflictResolution[] = [];
	const blobs = new Map<string, ArrayBuffer>();
	const repository: ConflictRepository = {
		list: async () => buildConflictStates(manifests, heads, resolutions),
		putBlob: async (hash, bytes) => {
			operations.push(`blob:${hash}`);
			blobs.set(hash, bytes);
		},
		appendManifest: async (manifest) => {
			operations.push(`manifest:${manifest.conflictId}`);
			if (!manifests.some((entry) =>
				entry.conflictId === manifest.conflictId)) {
				manifests.push(manifest);
			}
		},
		appendHead: async (head) => {
			operations.push(`head:${head.contentHash}`);
			if (!heads.some((entry) => entry.eventId === head.eventId)) {
				heads.push(head);
			}
		},
	};
	return {
		repository,
		operations,
		manifests,
		heads,
		blobs,
	};
}

describe('ConflictRegistry', () => {
	it('stores branch bodies before publishing manifest and head events', async () => {
		const harness = makeRepository();
		let event = 0;
		const registry = new ConflictRegistry(harness.repository, {
			scope: 'account-and-root',
			deviceId: 'device-windows',
			now: () => 100,
			eventId: () => `head-event-windows-${++event}-0000`,
		});

		const state = await registry.capture({
			path: 'notes/example.md',
			kind: 'content-content',
			baseHash: '0'.repeat(32),
			branches: [
				{
					contentHash: localHash,
					size: localBytes.byteLength,
					bytes: localBytes,
					source: 'local',
				},
				{
					contentHash: remoteHash,
					size: remoteBytes.byteLength,
					bytes: remoteBytes,
					source: 'remote',
				},
			],
		});

		expect(state.status).toBe('open');
		expect(harness.operations.slice(0, 2)).toEqual([
			`blob:${localHash}`,
			`blob:${remoteHash}`,
		]);
		expect(harness.operations[2]).toMatch(/^manifest:conflict-/u);
		expect(harness.operations.slice(3)).toEqual([
			`head:${localHash}`,
			`head:${remoteHash}`,
		]);
	});

	it('reuses the same manifest and does not append duplicate heads', async () => {
		const harness = makeRepository();
		let event = 0;
		const registry = new ConflictRegistry(harness.repository, {
			scope: 'account-and-root',
			deviceId: 'device-windows',
			now: () => 100,
			eventId: () => `head-event-windows-${++event}-0000`,
		});
		const request = {
			path: 'notes/example.md',
			kind: 'content-content' as const,
			baseHash: '0'.repeat(32),
			branches: [
				{
					contentHash: localHash,
					size: localBytes.byteLength,
					bytes: localBytes,
					source: 'local' as const,
				},
				{
					contentHash: remoteHash,
					size: remoteBytes.byteLength,
					bytes: remoteBytes,
					source: 'remote' as const,
				},
			],
		};

		const first = await registry.capture(request);
		harness.operations.length = 0;
		const second = await registry.capture(request);

		expect(second.manifest.conflictId).toBe(first.manifest.conflictId);
		expect(harness.manifests).toHaveLength(1);
		expect(harness.heads).toHaveLength(2);
		expect(harness.operations).toEqual([
			`blob:${localHash}`,
			`blob:${remoteHash}`,
		]);
	});

	it('adds an unknown branch to an existing open conflict', async () => {
		const harness = makeRepository();
		let event = 0;
		const registry = new ConflictRegistry(harness.repository, {
			scope: 'account-and-root',
			deviceId: 'device-windows',
			now: () => 100,
			eventId: () => `head-event-windows-${++event}-0000`,
		});
		const first = await registry.capture({
			path: 'notes/example.md',
			kind: 'content-content',
			baseHash: '0'.repeat(32),
			branches: [
				{
					contentHash: localHash,
					size: localBytes.byteLength,
					bytes: localBytes,
					source: 'local',
				},
				{
					contentHash: remoteHash,
					size: remoteBytes.byteLength,
					bytes: remoteBytes,
					source: 'remote',
				},
			],
		});
		const thirdBytes = new TextEncoder().encode('third').buffer;
		const thirdHash = 'dd5c8bf51558ffcbe5007071908e9524';

		harness.operations.length = 0;
		const updated = await registry.capture({
			existingConflictId: first.manifest.conflictId,
			path: 'notes/example.md',
			kind: 'content-content',
			baseHash: '0'.repeat(32),
			branches: [{
				contentHash: thirdHash,
				size: thirdBytes.byteLength,
				bytes: thirdBytes,
				source: 'local',
			}],
		});

		expect(updated.manifest.conflictId).toBe(first.manifest.conflictId);
		expect(updated.headHashes).toContain(thirdHash);
		expect(harness.operations).toEqual([
			`blob:${thirdHash}`,
			`head:${thirdHash}`,
		]);
	});

	it('rejects a branch capture with a mismatched existing identity', async () => {
		const harness = makeRepository();
		let event = 0;
		const registry = new ConflictRegistry(harness.repository, {
			scope: 'account-and-root',
			deviceId: 'device-windows',
			eventId: () => `head-event-windows-${++event}-0000`,
		});
		const first = await registry.capture({
			path: 'notes/example.md',
			kind: 'content-content',
			baseHash: '0'.repeat(32),
			branches: [
				{
					contentHash: localHash,
					size: localBytes.byteLength,
					bytes: localBytes,
					source: 'local',
				},
				{
					contentHash: remoteHash,
					size: remoteBytes.byteLength,
					bytes: remoteBytes,
					source: 'remote',
				},
			],
		});
		harness.operations.length = 0;

		await expect(registry.capture({
			existingConflictId: first.manifest.conflictId,
			path: 'notes/example.md',
			kind: 'content-content',
			baseHash: '9'.repeat(32),
			branches: [{
				contentHash: localHash,
				size: localBytes.byteLength,
				bytes: localBytes,
				source: 'local',
			}],
		})).rejects.toThrow('does not match');
		expect(harness.operations).toEqual([]);
	});
});
