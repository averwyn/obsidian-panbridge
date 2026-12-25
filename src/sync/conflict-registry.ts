import {
	createConflictId,
	type ConflictHead,
	type ConflictKind,
	type ConflictManifest,
	type ConflictState,
} from './conflict-record';
import { md5ArrayBuffer } from './content-hash';

export interface ConflictRepository {
	list(): Promise<ConflictState[]>;
	putBlob(contentHash: string, bytes: ArrayBuffer): Promise<void>;
	appendManifest(manifest: ConflictManifest): Promise<void>;
	appendHead(head: ConflictHead): Promise<void>;
}

export interface ConflictSyncPort {
	list(): Promise<ConflictState[]>;
	capture(request: ConflictCaptureRequest): Promise<ConflictState>;
}

export interface ConflictCaptureBranch {
	contentHash: string;
	size: number;
	bytes: ArrayBuffer;
	source: ConflictHead['source'];
}

export interface ConflictCaptureRequest {
	existingConflictId?: string;
	path: string;
	kind: ConflictKind;
	baseHash: string | null;
	deletionRevision?: number;
	branches: ConflictCaptureBranch[];
}

interface ConflictRegistryOptions {
	scope: string;
	deviceId: string;
	deviceName?: string;
	now?: () => number;
	eventId: () => string;
}

export class ConflictRegistry implements ConflictSyncPort {
	constructor(
		private readonly repository: ConflictRepository,
		private readonly options: ConflictRegistryOptions,
	) {}

	list(): Promise<ConflictState[]> {
		return this.repository.list();
	}

	async capture(
		request: ConflictCaptureRequest,
	): Promise<ConflictState> {
		if (request.branches.length === 0) {
			throw new Error('A conflict capture requires at least one branch.');
		}
		for (const branch of request.branches) {
			if (
				branch.bytes.byteLength !== branch.size ||
				md5ArrayBuffer(branch.bytes) !== branch.contentHash
			) {
				throw new Error('Conflict branch content changed during capture.');
			}
		}

		const states = await this.repository.list();
		let state = request.existingConflictId
			? states.find((entry) =>
				entry.manifest.conflictId === request.existingConflictId)
			: undefined;
		if (
			state &&
			(state.manifest.path !== request.path ||
				state.manifest.kind !== request.kind ||
				state.manifest.baseHash !== request.baseHash ||
				state.manifest.deletionRevision !==
					request.deletionRevision)
		) {
			throw new Error('Existing conflict does not match capture request.');
		}

		const conflictId = request.existingConflictId ??
			await createConflictId({
				scope: this.options.scope,
				path: request.path,
				kind: request.kind,
				baseHash: request.baseHash,
				headHashes: request.branches.map((branch) =>
					branch.contentHash),
				deletionRevision: request.deletionRevision,
			});
		if (!state) {
			state = states.find((entry) =>
				entry.manifest.conflictId === conflictId);
		}

		for (const branch of request.branches) {
			await this.repository.putBlob(branch.contentHash, branch.bytes);
		}

		if (!state) {
			const manifest: ConflictManifest = {
				schemaVersion: 1,
				conflictId,
				path: request.path,
				kind: request.kind,
				baseHash: request.baseHash,
				initialHeadHashes: normalizeHashes(
					request.branches.map((branch) => branch.contentHash),
				),
				...(request.deletionRevision === undefined
					? {}
					: { deletionRevision: request.deletionRevision }),
			};
			await this.repository.appendManifest(manifest);
			state = {
				manifest,
				heads: [],
				resolutions: [],
				status: 'open',
				headHashes: manifest.initialHeadHashes,
				resultHashes: [],
				resolution: null,
			};
		}

		const recordedHashes = new Set(
			state.heads.map((head) => head.contentHash),
		);
		for (const branch of request.branches) {
			if (recordedHashes.has(branch.contentHash)) continue;
			const createdAt = this.options.now?.() ?? Date.now();
			const head: ConflictHead = {
				schemaVersion: 1,
				eventId: this.options.eventId(),
				conflictId,
				contentHash: branch.contentHash,
				size: branch.size,
				source: branch.source,
				deviceId: this.options.deviceId,
				...(this.options.deviceName
					? { deviceName: this.options.deviceName }
					: {}),
				createdAt,
			};
			await this.repository.appendHead(head);
			recordedHashes.add(branch.contentHash);
		}

		const updated = (await this.repository.list()).find((entry) =>
			entry.manifest.conflictId === conflictId);
		if (!updated) {
			throw new Error('Conflict capture was not visible after persistence.');
		}
		return updated;
	}
}

function normalizeHashes(hashes: string[]): string[] {
	return [...new Set(hashes)].sort((a, b) => a.localeCompare(b));
}
