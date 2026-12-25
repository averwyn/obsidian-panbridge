import {
	type ConflictDecision,
	type ConflictResolution,
	type ConflictState,
} from './conflict-record';
import { md5ArrayBuffer } from './content-hash';

export interface ConflictResolutionRepository {
	list(): Promise<ConflictState[]>;
	downloadBlob(contentHash: string): Promise<ArrayBuffer>;
	putBlob(contentHash: string, bytes: ArrayBuffer): Promise<void>;
	appendResolution(resolution: ConflictResolution): Promise<void>;
}

export interface ConflictFileSnapshot {
	hash: string;
	bytes: ArrayBuffer;
}

export interface ConflictResolverLocalPort {
	snapshot(path: string): Promise<ConflictFileSnapshot | null>;
	write(
		path: string,
		bytes: ArrayBuffer,
		hash: string,
		expectedHash: string | null,
	): Promise<void>;
	remove(path: string, expectedHash: string | null): Promise<void>;
	exists(path: string): Promise<boolean>;
}

export interface ConflictResolverRemotePort {
	snapshot(path: string): Promise<{ hash: string } | null>;
	upload(
		path: string,
		bytes: ArrayBuffer,
		hash: string,
	): Promise<void>;
	exists(path: string): Promise<boolean>;
}

export interface ResolveConflictRequest {
	conflictId: string;
	decision: ConflictDecision;
	selectedHash?: string;
	alternateHash?: string;
	alternatePath?: string;
	mergedBytes?: ArrayBuffer;
}

interface ConflictResolverOptions {
	deviceId: string;
	now?: () => number;
	eventId: () => string;
	recordRestore(path: string, hash: string): Promise<void>;
}

export class ConflictResolver {
	constructor(
		private readonly repository: ConflictResolutionRepository,
		private readonly local: ConflictResolverLocalPort,
		private readonly remote: ConflictResolverRemotePort,
		private readonly options: ConflictResolverOptions,
	) {}

	async resolve(
		request: ResolveConflictRequest,
	): Promise<ConflictResolution> {
		const state = (await this.repository.list()).find((entry) =>
			entry.manifest.conflictId === request.conflictId);
		if (!state || state.status !== 'open') {
			throw new Error('Conflict is no longer open.');
		}
		const path = state.manifest.path;
		const beforeLocal = await this.local.snapshot(path);
		const beforeRemote = await this.remote.snapshot(path);
		assertSnapshotIntegrity(beforeLocal);
		const knownHashes = new Set([
			...state.headHashes,
			...state.resultHashes,
			...(state.manifest.baseHash ? [state.manifest.baseHash] : []),
		]);
		const explicitMergedHash =
			request.decision === 'merged' && request.mergedBytes
				? md5ArrayBuffer(request.mergedBytes)
				: null;
		if (
			beforeLocal &&
			!knownHashes.has(beforeLocal.hash) &&
			beforeLocal.hash !== explicitMergedHash
		) {
			throw new Error('Local conflict file changed after inspection.');
		}
		if (beforeRemote && !knownHashes.has(beforeRemote.hash)) {
			throw new Error('Remote conflict file changed after inspection.');
		}

		const selected = await this.prepareSelectedResult(
			request,
			state,
			knownHashes,
		);
		const alternate = await this.prepareAlternateResult(
			request,
			knownHashes,
		);
		const savedModification = request.decision === 'save-modification-as'
			? this.prepareSavedModification(request, state, selected)
			: null;
		await this.assertUnchanged(path, beforeLocal, beforeRemote);

		const observedHeadHashes = normalizeHashes([
			...state.headHashes,
			...state.resultHashes,
		]);
		const resultHashes = normalizeHashes([
			...(selected ? [selected.hash] : []),
			...(alternate ? [alternate.hash] : []),
		]);
		const resolution: ConflictResolution = {
			schemaVersion: 1,
			eventId: this.options.eventId(),
			conflictId: state.manifest.conflictId,
			observedHeadHashes,
			decision: request.decision,
			resultHashes,
			canonicalHash: savedModification ? null : selected?.hash ?? null,
			...(alternate
				? { alternatePath: alternate.path }
				: savedModification
					? { alternatePath: savedModification.path }
					: {}),
			deviceId: this.options.deviceId,
			createdAt: this.options.now?.() ?? Date.now(),
			...(state.resolutions.length === 0
				? {}
				: {
					supersedesEventIds: state.resolutions
						.map((entry) => entry.eventId)
						.sort((a, b) => a.localeCompare(b)),
				}),
		};

		if (request.decision === 'accept-delete') {
			await this.repository.appendResolution(resolution);
			if (beforeLocal) await this.local.remove(path, beforeLocal.hash);
			return resolution;
		}
		if (savedModification) {
			const existing = await this.inspectAlternate(
				savedModification.path,
				savedModification.hash,
			);
			if (!existing.remote) {
				await this.remote.upload(
					savedModification.path,
					savedModification.bytes,
					savedModification.hash,
				);
			}
			if (!existing.local) {
				await this.local.write(
					savedModification.path,
					savedModification.bytes,
					savedModification.hash,
					null,
				);
			}
			await this.repository.appendResolution(resolution);
			if (beforeLocal) await this.local.remove(path, beforeLocal.hash);
			return resolution;
		}
		if (!selected) {
			throw new Error('Conflict resolution has no canonical result.');
		}
		const existingAlternate = alternate
			? await this.inspectAlternate(alternate.path, alternate.hash)
			: null;

		await this.remote.upload(path, selected.bytes, selected.hash);
		if (alternate && !existingAlternate?.remote) {
			await this.remote.upload(
				alternate.path,
				alternate.bytes,
				alternate.hash,
			);
		}
		if (request.decision === 'restore-modification') {
			await this.options.recordRestore(path, selected.hash);
		}
		await this.local.write(
			path,
			selected.bytes,
			selected.hash,
			beforeLocal?.hash ?? null,
		);
		if (alternate && !existingAlternate?.local) {
			await this.local.write(
				alternate.path,
				alternate.bytes,
				alternate.hash,
				null,
			);
		}
		await this.repository.appendResolution(resolution);
		return resolution;
	}

	private async inspectAlternate(
		path: string,
		expectedHash: string,
	): Promise<{ local: boolean; remote: boolean }> {
		const [local, remote] = await Promise.all([
			this.local.snapshot(path),
			this.remote.snapshot(path),
		]);
		assertSnapshotIntegrity(local);
		if (
			(local && local.hash !== expectedHash) ||
			(remote && remote.hash !== expectedHash)
		) {
			throw new Error('Conflict alternate path already exists.');
		}
		return {
			local: local !== null,
			remote: remote !== null,
		};
	}

	private async prepareSelectedResult(
		request: ResolveConflictRequest,
		state: ConflictState,
		knownHashes: Set<string>,
	): Promise<{ hash: string; bytes: ArrayBuffer } | null> {
		if (request.decision === 'accept-delete') {
			if (
				request.selectedHash !== undefined ||
				request.alternateHash !== undefined ||
				request.alternatePath !== undefined ||
				request.mergedBytes !== undefined
			) {
				throw new Error('Accepted deletion cannot include file results.');
			}
			return null;
		}
		if (request.decision === 'merged') {
			if (!request.mergedBytes) {
				throw new Error('Merged conflict result is missing.');
			}
			const hash = md5ArrayBuffer(request.mergedBytes);
			await this.repository.putBlob(hash, request.mergedBytes);
			return { hash, bytes: request.mergedBytes };
		}
		const selectedHash = request.selectedHash;
		if (!selectedHash || !knownHashes.has(selectedHash)) {
			throw new Error('Selected conflict version is unavailable.');
		}
		const bytes = await this.repository.downloadBlob(selectedHash);
		assertBlob(selectedHash, bytes);
		if (
			(request.decision === 'restore-modification' ||
				request.decision === 'save-modification-as') &&
			state.manifest.kind !== 'delete-modify'
		) {
			throw new Error(
				'Only delete-modify conflicts can use this decision.',
			);
		}
		return { hash: selectedHash, bytes };
	}

	private async prepareAlternateResult(
		request: ResolveConflictRequest,
		knownHashes: Set<string>,
	): Promise<{
		hash: string;
		bytes: ArrayBuffer;
		path: string;
	} | null> {
		if (
			request.decision !== 'keep-both' &&
			request.decision !== 'save-modification-as'
		) {
			if (
				request.alternateHash !== undefined ||
				request.alternatePath !== undefined
			) {
				throw new Error('Unexpected alternate conflict result.');
			}
			return null;
		}
		if (request.decision === 'save-modification-as') {
			if (
				request.alternateHash !== undefined ||
				!request.alternatePath
			) {
				throw new Error('Saved conflict path is invalid.');
			}
			return null;
		}
		if (
			!request.alternateHash ||
			!knownHashes.has(request.alternateHash) ||
			request.alternateHash === request.selectedHash ||
			!request.alternatePath
		) {
			throw new Error('Alternate conflict result is invalid.');
		}
		const bytes = await this.repository.downloadBlob(
			request.alternateHash,
		);
		assertBlob(request.alternateHash, bytes);
		return {
			hash: request.alternateHash,
			bytes,
			path: request.alternatePath,
		};
	}

	private prepareSavedModification(
		request: ResolveConflictRequest,
		state: ConflictState,
		selected: { hash: string; bytes: ArrayBuffer } | null,
	): { hash: string; bytes: ArrayBuffer; path: string } {
		if (
			state.manifest.kind !== 'delete-modify' ||
			!selected ||
			!request.alternatePath
		) {
			throw new Error('Saved conflict modification is invalid.');
		}
		return {
			...selected,
			path: request.alternatePath,
		};
	}

	private async assertUnchanged(
		path: string,
		beforeLocal: ConflictFileSnapshot | null,
		beforeRemote: { hash: string } | null,
	): Promise<void> {
		const [currentLocal, currentRemote] = await Promise.all([
			this.local.snapshot(path),
			this.remote.snapshot(path),
		]);
		assertSnapshotIntegrity(currentLocal);
		if (
			currentLocal?.hash !== beforeLocal?.hash ||
			currentRemote?.hash !== beforeRemote?.hash
		) {
			throw new Error('Conflict file changed after inspection.');
		}
	}
}

export async function makeConflictAlternatePath(
	path: string,
	contentHash: string,
	exists: (path: string) => Promise<boolean>,
): Promise<string> {
	if (!/^[0-9a-f]{32}$/u.test(contentHash)) {
		throw new Error('Invalid conflict content hash.');
	}
	const slashAt = path.lastIndexOf('/');
	const extensionAt = path.lastIndexOf('.');
	const hasExtension = extensionAt > slashAt;
	const stem = hasExtension ? path.slice(0, extensionAt) : path;
	const extension = hasExtension ? path.slice(extensionAt) : '';
	const suffix = contentHash.slice(0, 8);
	for (let index = 1; index <= 999; index += 1) {
		const sequence = index === 1 ? '' : ` ${index}`;
		const candidate = `${stem} (Baidu conflict ${suffix}${sequence})${extension}`;
		if (!(await exists(candidate))) return candidate;
	}
	throw new Error('Unable to allocate a conflict alternate path.');
}

function assertSnapshotIntegrity(
	snapshot: ConflictFileSnapshot | null,
): void {
	if (
		snapshot &&
		(snapshot.bytes.byteLength < 0 ||
			md5ArrayBuffer(snapshot.bytes) !== snapshot.hash)
	) {
		throw new Error('Local conflict snapshot hash is invalid.');
	}
}

function assertBlob(hash: string, bytes: ArrayBuffer): void {
	if (md5ArrayBuffer(bytes) !== hash) {
		throw new Error('Conflict blob hash is invalid.');
	}
}

function normalizeHashes(hashes: string[]): string[] {
	return [...new Set(hashes)].sort((a, b) => a.localeCompare(b));
}
