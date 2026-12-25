import {
	type ConflictState,
} from './conflict-record';
import {
	type ConflictCaptureBranch,
	type ConflictSyncPort,
} from './conflict-registry';
import { md5ArrayBuffer } from './content-hash';
import { isConflictResolutionApplied } from './conflict-resolution-cursor';
import { verifyDownloadedContent } from './sync-download';
import type { DeletionEvent } from './deletion-event';
import type {
	LocalSyncEntry,
	RemoteSyncEntry,
} from './sync-planner';

interface ManagedConflictLocalPort {
	read(path: string): Promise<ArrayBuffer>;
	write(path: string, bytes: ArrayBuffer, expectedHash: string | null): Promise<void>;
	remove?(path: string, expectedHash: string | null): Promise<void>;
}

interface ManagedConflictRemotePort {
	download(fileId: string): Promise<ArrayBuffer>;
}

type HashedRemoteSyncEntry = RemoteSyncEntry & { hash: string };

export interface ManagedConflictFailure {
	path: string;
	error: unknown;
}

export interface ManagedConflictResult {
	handledPaths: Set<string>;
	conflicts: number;
	deleted: number;
	details: string[];
	failures: ManagedConflictFailure[];
}

interface ManagedConflictReconcileOptions {
	states: ConflictState[];
	conflicts: ConflictSyncPort;
	local: ManagedConflictLocalPort;
	remote: ManagedConflictRemotePort;
	localByPath: Map<string, LocalSyncEntry>;
	remoteByPath: Map<string, RemoteSyncEntry>;
	baseline: Record<string, string>;
	appliedResolutions?: Record<string, string>;
	deletionEvents: Map<string, DeletionEvent>;
	deletePropagationEnabled: boolean;
}

export async function reconcileManagedConflicts(
	options: ManagedConflictReconcileOptions,
): Promise<ManagedConflictResult> {
	const result: ManagedConflictResult = {
		handledPaths: new Set(),
		conflicts: 0,
		deleted: 0,
		details: [],
		failures: [],
	};
	const grouped = groupStatesByPath(options.states.filter((state) =>
		!isConflictResolutionApplied(
			state,
			options.appliedResolutions,
			options.deletionEvents.get(state.manifest.path),
		)));

	for (const [path, states] of [...grouped].sort(([a], [b]) =>
		a.localeCompare(b))) {
		try {
			const open = states.filter((state) => state.status === 'open');
			if (open.length > 0) {
				await reconcileOpenState(options, open[0]!, result);
			} else if (hasDivergentResolvedResults(states)) {
				result.conflicts += 1;
				result.details.push(
					`conflict-open ${path} ${states[0]!.manifest.conflictId}`,
				);
			} else {
				const state = latestResolvedState(states);
				if (state) {
					const applied = await reconcileResolvedState(options, state, result);
					if (applied && options.appliedResolutions && state.resolution) {
						for (const equivalent of states) {
							if (equivalent.resolution) {
								options.appliedResolutions[equivalent.manifest.conflictId] =
									equivalent.resolution.eventId;
							}
						}
					}
				}
			}
			result.handledPaths.add(path);
		} catch (error) {
			result.handledPaths.add(path);
			result.failures.push({ path, error });
		}
	}
	return result;
}

async function reconcileOpenState(
	options: ManagedConflictReconcileOptions,
	state: ConflictState,
	result: ManagedConflictResult,
): Promise<void> {
	const path = state.manifest.path;
	const localEntry = options.localByPath.get(path);
	const remoteEntry = options.remoteByPath.get(path);
	const knownHashes = new Set([
		...state.headHashes,
		...state.resultHashes,
		...(state.manifest.baseHash ? [state.manifest.baseHash] : []),
	]);
	const unknownBranches: ConflictCaptureBranch[] = [];
	let localBytes: ArrayBuffer | null = null;
	let remoteBytes: ArrayBuffer | null = null;

	if (localEntry && !knownHashes.has(localEntry.hash)) {
		localBytes = await options.local.read(path);
		const actual = makeLocalEntry(path, localBytes);
		options.localByPath.set(path, actual);
		unknownBranches.push(makeBranch(actual, localBytes, 'local'));
	}
	if (remoteEntry && remoteEntry.hash && !knownHashes.has(remoteEntry.hash)) {
		remoteBytes = await options.remote.download(remoteEntry.fileId);
		const actual = makeRemoteEntry(remoteEntry, remoteBytes);
		options.remoteByPath.set(path, actual);
		unknownBranches.push(makeBranch(actual, remoteBytes, 'remote'));
	}
	if (unknownBranches.length > 0) {
		await options.conflicts.capture({
			existingConflictId: state.manifest.conflictId,
			path,
			kind: state.manifest.kind,
			baseHash: state.manifest.baseHash,
			deletionRevision: state.manifest.deletionRevision,
			branches: unknownBranches,
		});
	}

	const deletion = options.deletionEvents.get(path);
	if (
		state.manifest.kind === 'delete-modify' ||
		deletion?.kind === 'delete'
	) {
		if (
			state.manifest.kind === 'delete-modify' &&
			deletion?.kind === 'delete' &&
			options.deletePropagationEnabled &&
			options.localByPath.has(path)
		) {
			if (!options.local.remove) {
				throw new Error('Local deletion is not available.');
			}
			await options.local.remove(path, options.localByPath.get(path)?.hash ?? null);
			options.localByPath.delete(path);
			result.deleted += 1;
		}
		result.conflicts += 1;
		result.details.push(`conflict-open ${path} ${state.manifest.conflictId}`);
		return;
	}

	const currentRemote = options.remoteByPath.get(path);
	const currentLocal = options.localByPath.get(path);
	if (currentRemote?.hash) {
		if (!currentLocal || currentLocal.hash !== currentRemote.hash) {
			remoteBytes ??= await options.remote.download(currentRemote.fileId);
			const actual = makeRemoteEntry(currentRemote, remoteBytes);
			await options.local.write(path, remoteBytes, currentLocal?.hash ?? null);
			options.localByPath.set(path, {
				path,
				hash: actual.hash,
				size: actual.size,
			});
			options.remoteByPath.set(path, actual);
		}
		options.baseline[path] = options.remoteByPath.get(path)!.hash!;
	}
	result.conflicts += 1;
	result.details.push(`conflict-open ${path} ${state.manifest.conflictId}`);
}

async function reconcileResolvedState(
	options: ManagedConflictReconcileOptions,
	state: ConflictState,
	result: ManagedConflictResult,
): Promise<boolean> {
	const resolution = state.resolution;
	if (!resolution) return false;
	const path = state.manifest.path;
	const localEntry = options.localByPath.get(path);
	const knownHashes = new Set([
		...state.headHashes,
		...state.resultHashes,
		...(state.manifest.baseHash ? [state.manifest.baseHash] : []),
	]);

	if (resolution.canonicalHash === null) {
		let unknownLocal = false;
		let expectedHash = localEntry?.hash ?? null;
		if (localEntry) {
			if (!knownHashes.has(localEntry.hash)) {
				const bytes = await options.local.read(path);
				const actual = makeLocalEntry(path, bytes);
				expectedHash = actual.hash;
				await options.conflicts.capture({
					existingConflictId: state.manifest.conflictId,
					path,
					kind: state.manifest.kind,
					baseHash: state.manifest.baseHash,
					deletionRevision: state.manifest.deletionRevision,
					branches: [makeBranch(actual, bytes, 'local')],
				});
				unknownLocal = true;
				result.conflicts += 1;
			}
			if (options.deletePropagationEnabled) {
				if (!options.local.remove) {
					throw new Error('Local deletion is not available.');
				}
				await options.local.remove(path, expectedHash);
				options.localByPath.delete(path);
				result.deleted += 1;
			}
		}
		delete options.baseline[path];
		result.details.push(
			`${unknownLocal ? 'conflict-open' : 'conflict-resolved'} ${path} ${state.manifest.conflictId}`,
		);
		return !unknownLocal && (!localEntry || options.deletePropagationEnabled);
	}

	const remoteEntry = options.remoteByPath.get(path);
	if (!remoteEntry || remoteEntry.hash !== resolution.canonicalHash) {
		result.conflicts += 1;
		result.details.push(`conflict-open ${path} ${state.manifest.conflictId}`);
		return false;
	}
	let unknownLocal = false;
	let expectedHash = localEntry?.hash ?? null;
	if (localEntry && !knownHashes.has(localEntry.hash)) {
		const bytes = await options.local.read(path);
		const actual = makeLocalEntry(path, bytes);
		expectedHash = actual.hash;
		await options.conflicts.capture({
			existingConflictId: state.manifest.conflictId,
			path,
			kind: state.manifest.kind,
			baseHash: state.manifest.baseHash,
			deletionRevision: state.manifest.deletionRevision,
			branches: [makeBranch(actual, bytes, 'local')],
		});
		unknownLocal = true;
	}
	if (!localEntry || localEntry.hash !== resolution.canonicalHash) {
		const bytes = await options.remote.download(remoteEntry.fileId);
		const actual = makeRemoteEntry(remoteEntry, bytes);
		await options.local.write(path, bytes, expectedHash);
		options.localByPath.set(path, {
			path,
			hash: actual.hash,
			size: actual.size,
		});
	}
	options.baseline[path] = resolution.canonicalHash;
	if (unknownLocal) result.conflicts += 1;
	result.details.push(
		`${unknownLocal ? 'conflict-open' : 'conflict-resolved'} ${path} ${state.manifest.conflictId}`,
	);
	return !unknownLocal;
}

function makeLocalEntry(
	path: string,
	bytes: ArrayBuffer,
): LocalSyncEntry {
	return {
		path,
		hash: md5ArrayBuffer(bytes),
		size: bytes.byteLength,
	};
}

function makeRemoteEntry(
	entry: RemoteSyncEntry,
	bytes: ArrayBuffer,
): HashedRemoteSyncEntry {
	const actual = {
		...entry,
		hash: md5ArrayBuffer(bytes),
		size: bytes.byteLength,
	};
	verifyDownloadedContent(actual, entry);
	return actual;
}

function makeBranch(
	entry: { hash: string; size: number },
	bytes: ArrayBuffer,
	source: ConflictCaptureBranch['source'],
): ConflictCaptureBranch {
	return {
		contentHash: entry.hash,
		size: entry.size,
		bytes,
		source,
	};
}

function groupStatesByPath(
	states: ConflictState[],
): Map<string, ConflictState[]> {
	const grouped = new Map<string, ConflictState[]>();
	for (const state of states) {
		const current = grouped.get(state.manifest.path) ?? [];
		current.push(state);
		grouped.set(state.manifest.path, current);
	}
	return grouped;
}

function hasDivergentResolvedResults(states: ConflictState[]): boolean {
	const resolved = states.filter((state) => state.status === 'resolved');
	return new Set(resolved.map((state) =>
		JSON.stringify([
			state.resolution?.canonicalHash ?? null,
			state.resultHashes,
			state.resolution?.alternatePath ?? null,
		]))).size > 1;
}

function latestResolvedState(
	states: ConflictState[],
): ConflictState | null {
	return [...states]
		.filter((state) => state.status === 'resolved' && state.resolution)
		.sort((a, b) =>
			a.resolution!.createdAt - b.resolution!.createdAt ||
			a.resolution!.eventId.localeCompare(b.resolution!.eventId))
		.at(-1) ?? null;
}
