import { describe, expect, it } from 'vitest';
import {
	ConflictResolver,
	makeConflictAlternatePath,
	type ConflictResolutionRepository,
	type ConflictResolverLocalPort,
	type ConflictResolverRemotePort,
} from '../src/sync/conflict-resolver';
import {
	buildConflictStates,
	type ConflictHead,
	type ConflictManifest,
	type ConflictResolution,
} from '../src/sync/conflict-record';
import { md5ArrayBuffer } from '../src/sync/content-hash';

const localBytes = new TextEncoder().encode('local').buffer;
const remoteBytes = new TextEncoder().encode('remote').buffer;
const unknownBytes = new TextEncoder().encode('unknown').buffer;
const localHash = md5ArrayBuffer(localBytes);
const remoteHash = md5ArrayBuffer(remoteBytes);
const unknownHash = md5ArrayBuffer(unknownBytes);
const conflictId = `conflict-${'1'.repeat(64)}`;

function makeHarness(kind: ConflictManifest['kind'] = 'content-content') {
	const manifest: ConflictManifest = {
		schemaVersion: 1,
		conflictId,
		path: 'notes/example.md',
		kind,
		baseHash: kind === 'delete-modify' ? remoteHash : '0'.repeat(32),
		initialHeadHashes: kind === 'delete-modify'
			? [localHash]
			: [localHash, remoteHash].sort(),
		...(kind === 'delete-modify' ? { deletionRevision: 1 } : {}),
	};
	const heads: ConflictHead[] = manifest.initialHeadHashes.map(
		(hash, index) => ({
			schemaVersion: 1,
			eventId: `head-event-device-${index}-0001`,
			conflictId,
			contentHash: hash,
			size: hash === localHash
				? localBytes.byteLength
				: remoteBytes.byteLength,
			source: index === 0 ? 'local' : 'remote',
			deviceId: `device-${index}-source`,
			createdAt: 100 + index,
		}),
	);
	const resolutions: ConflictResolution[] = [];
	const blobs = new Map([
		[localHash, localBytes],
		[remoteHash, remoteBytes],
	]);
	const operations: string[] = [];
	let local: { hash: string; bytes: ArrayBuffer } | null =
		kind === 'delete-modify'
			? { hash: localHash, bytes: localBytes }
			: { hash: remoteHash, bytes: remoteBytes };
	let remote = {
		hash: remoteHash,
	};
	const localAlternate = new Map<string, {
		hash: string;
		bytes: ArrayBuffer;
	}>();
	const remoteAlternate = new Map<string, {
		hash: string;
		bytes: ArrayBuffer;
	}>();
	const repository: ConflictResolutionRepository = {
		list: async () => buildConflictStates(
			[manifest],
			heads,
			resolutions,
		),
		downloadBlob: async (hash) => blobs.get(hash)!,
		putBlob: async (hash, bytes) => { blobs.set(hash, bytes); },
		appendResolution: async (resolution) => {
			operations.push('resolution');
			resolutions.push(resolution);
		},
	};
	const assertExpectedLocal = (
		path: string,
		expectedHash: string | null,
	): void => {
		const current = path === manifest.path
			? local
			: localAlternate.get(path) ?? null;
		if ((current?.hash ?? null) !== expectedHash) {
			throw new Error('Local conflict file changed before mutation.');
		}
	};
	const localPort: ConflictResolverLocalPort = {
		snapshot: async (path) =>
			path === manifest.path
				? local
				: localAlternate.get(path) ?? null,
		write: async (path, bytes, hash, expectedHash) => {
			assertExpectedLocal(path, expectedHash);
			operations.push(`local:${path}:${hash}`);
			if (path === manifest.path) local = { hash, bytes };
			else localAlternate.set(path, { hash, bytes });
		},
		remove: async (path, expectedHash) => {
			assertExpectedLocal(path, expectedHash);
			operations.push('remove-local');
			local = null;
		},
		exists: async (path) =>
			path === manifest.path
				? local !== null
				: localAlternate.has(path),
	};
	const remotePort: ConflictResolverRemotePort = {
		snapshot: async (path) =>
			path === manifest.path
				? remote
				: remoteAlternate.get(path) ?? null,
		upload: async (path, bytes, hash) => {
			operations.push(`remote:${path}:${hash}`);
			if (path === manifest.path) remote = { hash };
			else remoteAlternate.set(path, { hash, bytes });
		},
		exists: async (path) =>
			path === manifest.path
				? remote !== null
				: remoteAlternate.has(path),
	};
	const restoreEvents: Array<{ path: string; hash: string }> = [];
	let event = 0;
	const resolver = new ConflictResolver(
		repository,
		localPort,
		remotePort,
		{
			deviceId: 'device-windows',
			now: () => 200,
			eventId: () => `resolve-event-windows-${++event}-0000`,
			recordRestore: async (path, hash) => {
				operations.push('restore-event');
				restoreEvents.push({ path, hash });
			},
		},
	);
	return {
		resolver,
		repository,
		localPort,
		remotePort,
		manifest,
		heads,
		resolutions,
		operations,
		alternate: localAlternate,
		restoreEvents,
		setLocal: (hash: string, bytes: ArrayBuffer) => {
			local = { hash, bytes };
		},
		setAlternate: (
			path: string,
			hash: string,
			bytes: ArrayBuffer,
		) => {
			localAlternate.set(path, { hash, bytes });
			remoteAlternate.set(path, { hash, bytes });
		},
	};
}

describe('ConflictResolver', () => {
	it('publishes a selected branch and writes resolution last', async () => {
		const harness = makeHarness();

		const resolution = await harness.resolver.resolve({
			conflictId,
			decision: 'keep-local',
			selectedHash: localHash,
		});

		expect(resolution).toMatchObject({
			decision: 'keep-local',
			resultHashes: [localHash],
			canonicalHash: localHash,
		});
		expect(harness.operations).toEqual([
			`remote:${harness.manifest.path}:${localHash}`,
			`local:${harness.manifest.path}:${localHash}`,
			'resolution',
		]);
	});

	it('keeps both branches with a stable alternate path', async () => {
		const harness = makeHarness();
		const alternatePath = 'notes/example (Baidu conflict f5ddaf0c).md';

		const resolution = await harness.resolver.resolve({
			conflictId,
			decision: 'keep-both',
			selectedHash: remoteHash,
			alternateHash: localHash,
			alternatePath,
		});

		expect(resolution).toMatchObject({
			decision: 'keep-both',
			resultHashes: [localHash, remoteHash].sort(),
			canonicalHash: remoteHash,
			alternatePath,
		});
		expect(harness.alternate.get(alternatePath)?.hash).toBe(localHash);
		expect(harness.operations.at(-1)).toBe('resolution');
	});

	it('does not mutate the canonical file when a keep-both path is occupied', async () => {
		const harness = makeHarness();
		const alternatePath = 'notes/existing.md';
		harness.setAlternate(alternatePath, unknownHash, unknownBytes);

		await expect(harness.resolver.resolve({
			conflictId,
			decision: 'keep-both',
			selectedHash: localHash,
			alternateHash: remoteHash,
			alternatePath,
		})).rejects.toThrow('already exists');

		expect(harness.operations).toEqual([]);
	});

	it('reuses an already-published matching alternate on retry', async () => {
		const harness = makeHarness();
		const alternatePath = 'notes/retry.md';
		harness.setAlternate(alternatePath, remoteHash, remoteBytes);

		await harness.resolver.resolve({
			conflictId,
			decision: 'keep-both',
			selectedHash: localHash,
			alternateHash: remoteHash,
			alternatePath,
		});

		expect(harness.operations).toEqual([
			`remote:${harness.manifest.path}:${localHash}`,
			`local:${harness.manifest.path}:${localHash}`,
			'resolution',
		]);
	});

	it('refuses a stale resolution when the local file has unknown bytes', async () => {
		const harness = makeHarness();
		harness.setLocal(unknownHash, unknownBytes);

		await expect(harness.resolver.resolve({
			conflictId,
			decision: 'keep-remote',
			selectedHash: remoteHash,
		})).rejects.toThrow('changed');
		expect(harness.operations).toEqual([]);
	});

	it('preserves a local edit made while the canonical result is uploading', async () => {
		const harness = makeHarness();
		const upload = harness.remotePort.upload.bind(harness.remotePort);
		harness.remotePort.upload = async (path, bytes, hash) => {
			await upload(path, bytes, hash);
			harness.setLocal(unknownHash, unknownBytes);
		};

		await expect(harness.resolver.resolve({
			conflictId,
			decision: 'keep-local',
			selectedHash: localHash,
		})).rejects.toThrow('changed before mutation');

		expect(await harness.localPort.snapshot(harness.manifest.path))
			.toEqual({ hash: unknownHash, bytes: unknownBytes });
		expect(harness.resolutions).toEqual([]);
	});

	it.each(['keep-both', 'save-modification-as'] as const)(
		'preserves a newly occupied alternate path during %s',
		async (decision) => {
			const harness = makeHarness(
				decision === 'save-modification-as' ? 'delete-modify' : 'content-content',
			);
			const alternatePath = 'notes/newly-created.md';
			const upload = harness.remotePort.upload.bind(harness.remotePort);
			harness.remotePort.upload = async (path, bytes, hash) => {
				await upload(path, bytes, hash);
				if (path === alternatePath) {
					harness.alternate.set(path, { hash: unknownHash, bytes: unknownBytes });
				}
			};

			await expect(harness.resolver.resolve({
				conflictId,
				decision,
				selectedHash: localHash,
				...(decision === 'keep-both' ? { alternateHash: remoteHash } : {}),
				alternatePath,
			})).rejects.toThrow('changed before mutation');

			expect(harness.alternate.get(alternatePath))
				.toEqual({ hash: unknownHash, bytes: unknownBytes });
			expect(harness.resolutions).toEqual([]);
		},
	);

	it('preserves an edit made while accepted deletion is being published', async () => {
		const harness = makeHarness('delete-modify');
		const appendResolution = harness.repository.appendResolution.bind(harness.repository);
		harness.repository.appendResolution = async (resolution) => {
			await appendResolution(resolution);
			harness.setLocal(unknownHash, unknownBytes);
		};

		await expect(harness.resolver.resolve({
			conflictId,
			decision: 'accept-delete',
		})).rejects.toThrow('changed before mutation');

		expect(await harness.localPort.snapshot(harness.manifest.path))
			.toEqual({ hash: unknownHash, bytes: unknownBytes });
		expect(harness.operations).toEqual(['resolution']);
	});

	it('accepts the current unknown local bytes as an explicit manual merge', async () => {
		const harness = makeHarness();
		harness.setLocal(unknownHash, unknownBytes);

		const resolution = await harness.resolver.resolve({
			conflictId,
			decision: 'merged',
			mergedBytes: unknownBytes,
		});

		expect(resolution).toMatchObject({
			decision: 'merged',
			resultHashes: [unknownHash],
			canonicalHash: unknownHash,
		});
		expect(harness.operations).toEqual([
			`remote:${harness.manifest.path}:${unknownHash}`,
			`local:${harness.manifest.path}:${unknownHash}`,
			'resolution',
		]);
	});

	it('records accepted deletion before removing the known local branch', async () => {
		const harness = makeHarness('delete-modify');

		const resolution = await harness.resolver.resolve({
			conflictId,
			decision: 'accept-delete',
		});

		expect(resolution).toMatchObject({
			decision: 'accept-delete',
			resultHashes: [],
			canonicalHash: null,
		});
		expect(harness.operations).toEqual(['resolution', 'remove-local']);
	});

	it('uploads restored modification before restore and resolution events', async () => {
		const harness = makeHarness('delete-modify');

		const resolution = await harness.resolver.resolve({
			conflictId,
			decision: 'restore-modification',
			selectedHash: localHash,
		});

		expect(resolution.canonicalHash).toBe(localHash);
		expect(harness.restoreEvents).toEqual([{
			path: harness.manifest.path,
			hash: localHash,
		}]);
		expect(harness.operations).toEqual([
			`remote:${harness.manifest.path}:${localHash}`,
			'restore-event',
			`local:${harness.manifest.path}:${localHash}`,
			'resolution',
		]);
	});

	it('saves a deleted file modification under another name', async () => {
		const harness = makeHarness('delete-modify');
		const alternatePath =
			'notes/example (Baidu conflict f5ddaf0c).md';

		const resolution = await harness.resolver.resolve({
			conflictId,
			decision: 'save-modification-as',
			selectedHash: localHash,
			alternatePath,
		});

		expect(resolution).toMatchObject({
			decision: 'save-modification-as',
			resultHashes: [localHash],
			canonicalHash: null,
			alternatePath,
		});
		expect(harness.alternate.get(alternatePath)?.hash).toBe(localHash);
		expect(harness.operations).toEqual([
			`remote:${alternatePath}:${localHash}`,
			`local:${alternatePath}:${localHash}`,
			'resolution',
			'remove-local',
		]);
	});
});

describe('makeConflictAlternatePath', () => {
	it('preserves extension and avoids existing deterministic names', async () => {
		const existing = new Set([
			'notes/example (Baidu conflict f5ddaf0c).md',
		]);

		await expect(makeConflictAlternatePath(
			'notes/example.md',
			localHash,
			async (path) => existing.has(path),
		)).resolves.toBe(
			'notes/example (Baidu conflict f5ddaf0c 2).md',
		);
	});
});
