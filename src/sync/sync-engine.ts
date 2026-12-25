import {
	buildSyncPlan,
	MAX_SYNC_FILE_BYTES,
	type LocalSyncEntry,
	type RemoteSyncEntry,
} from './sync-planner';
import { md5ArrayBuffer } from './content-hash';
import {
	type DeletionEvent,
} from './deletion-event';
import {
	DeletionSyncState,
	type DeletionPropagationOptions,
} from './deletion-sync-state';
import type { ConflictSyncPort } from './conflict-registry';
import { reconcileManagedConflicts } from './managed-conflict-reconciler';
import { downloadSyncFile, verifyDownloadedContent } from './sync-download';
import { LocalFileChangedError } from './sync-errors';
import { checkReview, reviewScan, type SyncDirection, type SyncReview, type SyncScan } from './sync-review';

export interface LocalSyncPort {
	list(): Promise<LocalSyncEntry[]>;
	read(path: string): Promise<ArrayBuffer>;
	write(path: string, bytes: ArrayBuffer, expectedHash: string | null): Promise<void>;
	remove?(this: void, path: string, expectedHash: string | null): Promise<void>;
	stageChunks?(chunks: AsyncIterable<ArrayBuffer>, targetPath: string, totalSize: number): Promise<StagedLocalFile>;
}

export interface StagedLocalFile {
	hash: string;
	size: number;
	commit(path: string, expectedHash?: string | null): Promise<void>;
	discard(): Promise<void>;
}

export interface RemoteSyncPort {
	list(): Promise<RemoteSyncEntry[]>;
	upload(path: string, bytes: ArrayBuffer, md5: string, expected?: RemoteSyncEntry): Promise<void>;
	download(fileId: string): Promise<ArrayBuffer>;
	downloadChunks?(fileId: string, size: number): AsyncIterable<ArrayBuffer>;
	listDeletionEvents?(): Promise<DeletionEvent[]>;
	recordDeletionEvent?(this: void, event: DeletionEvent): Promise<void>;
}

export interface SyncSummary {
	uploaded: number;
	downloaded: number;
	deleted: number;
	pendingDeletes: number;
	conflicts: number;
	skippedTooLarge: number;
	failed: number;
	ignored?: number;
	protected?: number;
	details: string[];
}

export class SyncEngine {
	constructor(private readonly options: {
		local: LocalSyncPort;
		remote: RemoteSyncPort;
		baseline: Record<string, string>;
		direction?: SyncDirection;
		reviewContext?: string;
		conflictPath?: (path: string) => string;
		maxDownloadBytes?: number;
		deletionPropagation?: DeletionPropagationOptions;
		deletionEventCursor?: Record<string, number>;
		conflicts?: ConflictSyncPort;
		conflictResolutionCursor?: Record<string, string>;
	}) {}

	private async scan(): Promise<SyncScan> {
		const [
			localEntries,
			remoteEntries,
			deletionEvents,
			conflictStates,
		] = await Promise.all([
			this.options.local.list(),
			this.options.remote.list(),
			this.options.remote.listDeletionEvents?.() ?? Promise.resolve([]),
			this.options.conflicts?.list() ?? Promise.resolve([]),
		]);
		return { localEntries, remoteEntries, deletionEvents, conflictStates };
	}

	private compare(scan: SyncScan, fingerprint: boolean): SyncReview {
		const { local, remote, direction = 'two-way' } = this.options;
		return reviewScan(scan, {
			direction,
			context: this.options.reviewContext ?? '',
			baseline: this.options.baseline,
			deletionEnabled: direction === 'two-way' && this.options.deletionPropagation?.enabled === true,
			deletionCursor: this.options.deletionEventCursor ?? {},
			resolutionCursor: this.options.conflictResolutionCursor ?? {},
			downloadLimit: local.stageChunks && remote.downloadChunks
				? Infinity : this.options.maxDownloadBytes ?? MAX_SYNC_FILE_BYTES,
		}, fingerprint);
	}

	async preview(): Promise<SyncReview> {
		return this.compare(await this.scan(), true);
	}

	async run(confirmed?: SyncReview): Promise<SyncSummary> {
		const scan = await this.scan();
		const { localEntries, remoteEntries, deletionEvents, conflictStates } = scan;
		const summary: SyncSummary = {
			uploaded: 0,
			downloaded: 0,
			deleted: 0,
			pendingDeletes: 0,
			conflicts: 0,
			skippedTooLarge: 0,
			failed: 0,
			details: [],
		};
		const single = this.options.direction && this.options.direction !== 'two-way';
		if (single || confirmed || this.options.deletionPropagation?.enabled) {
			const review = this.compare(scan, Boolean(confirmed));
			checkReview(review, confirmed);
			if (single) return this.runOneWay(scan, review, summary);
		}
		const deletionEventCursor = this.options.deletionEventCursor ?? {};
		const deletionState = new DeletionSyncState(
			deletionEvents,
			deletionEventCursor,
		);
		deletionState.prepareRemoteEntries(remoteEntries);
		const failedPaths = new Set<string>();
		const maxDownloadBytes = this.options.maxDownloadBytes ?? MAX_SYNC_FILE_BYTES;
		const localByPath = new Map(localEntries.map((entry) => [entry.path, entry]));
		const isDeletionProbe = (path: string) =>
			this.options.deletionPropagation?.enabled === true &&
			this.options.baseline[path] !== undefined &&
			!localByPath.has(path);
		const canStream =
			typeof this.options.local.stageChunks === 'function' &&
			typeof this.options.remote.downloadChunks === 'function';
		const oversizedRemotePaths = new Set(
			remoteEntries
				.filter((entry) =>
					!deletionState.isActiveDelete(entry.path) &&
					entry.size > maxDownloadBytes &&
					!canStream)
				.map((entry) => entry.path),
		);
		for (const path of oversizedRemotePaths) {
			summary.skippedTooLarge += 1;
			summary.details.push(`too-large ${path}`);
		}
		for (const remote of remoteEntries) {
			if (remote.hash !== null || oversizedRemotePaths.has(remote.path)) continue;
			try {
				const probeOnly = localByPath.has(remote.path) || isDeletionProbe(remote.path);
				const downloaded = await downloadSyncFile({
					local: this.options.local, remote: this.options.remote,
					entry: remote, targetPath: remote.path, maxDownloadBytes,
					expectedLocalHash: null, probeOnly,
				});
				remote.hash = downloaded.hash;
				if (probeOnly) continue;
				const local = { path: remote.path, ...downloaded };
				localEntries.push(local);
				localByPath.set(remote.path, local);
				this.options.baseline[remote.path] = remote.hash;
				deletionState.acknowledgeRestore(remote.path);
				summary.downloaded += 1;
				summary.details.push(`download ${remote.path}`);
			} catch (error) {
				const local = localByPath.get(remote.path);
				if (
					isRejectedRangeProbe(error) &&
					local?.size === remote.size &&
					this.options.baseline[remote.path] === local.hash
				) {
					remote.hash = local.hash;
					summary.details.push(`verified-existing ${remote.path} (range unavailable)`);
					continue;
				}
				failedPaths.add(remote.path);
				recordFailure(summary, 'download', remote.path, error);
			}
		}
		const remoteByPath = new Map(remoteEntries.map((entry) => [entry.path, entry]));
		const handledConflictPaths = new Set<string>();
		if (this.options.conflicts && conflictStates.length > 0) {
			const reconciled = await reconcileManagedConflicts({
				states: conflictStates,
				conflicts: this.options.conflicts,
				local: this.options.local,
				remote: this.options.remote,
				localByPath,
				remoteByPath,
				baseline: this.options.baseline,
				appliedResolutions: this.options.conflictResolutionCursor ?? {},
				deletionEvents: deletionState.latest,
				deletePropagationEnabled:
					this.options.deletionPropagation?.enabled === true,
			});
			for (const path of reconciled.handledPaths) {
				handledConflictPaths.add(path);
			}
			summary.conflicts += reconciled.conflicts;
			summary.deleted += reconciled.deleted;
			summary.details.push(...reconciled.details);
			for (const failure of reconciled.failures) {
				failedPaths.add(failure.path);
				recordFailure(
					summary,
					'conflict',
					failure.path,
					failure.error,
				);
			}
		}
		for (const [path, local] of localByPath) {
			if (remoteByPath.get(path)?.hash === local.hash) {
				this.options.baseline[path] = local.hash;
				deletionState.acknowledgeRestore(path);
			}
		}

		const plan = buildSyncPlan(
			localEntries,
			remoteEntries,
			this.options.baseline,
			deletionEvents,
			this.options.deletionPropagation?.enabled ?? false,
			deletionState.cursor,
		);
		for (const item of plan) {
			if (
				handledConflictPaths.has(item.path) ||
				oversizedRemotePaths.has(item.path) ||
				failedPaths.has(item.path)
			) continue;
			try {
				if (
					item.action === 'delete-conflict' &&
					this.options.conflicts &&
					this.options.deletionPropagation?.enabled === true
				) {
					const local = localByPath.get(item.path);
					const event = deletionState.latest.get(item.path);
					if (local && event?.kind === 'delete') {
						const bytes = await this.options.local.read(item.path);
						const actualHash = md5ArrayBuffer(bytes);
						const state = await this.options.conflicts.capture({
							path: item.path,
							kind: 'delete-modify',
							baseHash: this.options.baseline[item.path] ?? null,
							deletionRevision: event.revision,
							branches: [{
								contentHash: actualHash,
								size: bytes.byteLength,
								bytes,
								source: 'local',
							}],
						});
						if (!this.options.local.remove) {
							throw new Error('Local deletion is not available.');
						}
						await this.options.local.remove(item.path, actualHash);
						localByPath.delete(item.path);
						summary.deleted += 1;
						summary.conflicts += 1;
						summary.details.push(
							`conflict-open ${item.path} ${state.manifest.conflictId}`,
						);
						continue;
					}
				}
				const deletion = await deletionState.execute(item, {
					propagation: this.options.deletionPropagation,
					removeLocal: this.options.local.remove
						? (path) => this.options.local.remove!(path, localByPath.get(path)?.hash ?? null)
						: undefined,
					recordRemote: this.options.remote.recordDeletionEvent,
				});
				if (deletion) {
					summary.deleted += deletion.deleted;
					summary.pendingDeletes += deletion.pendingDeletes;
					summary.conflicts += deletion.conflicts;
					summary.details.push(deletion.detail);
					if (deletion.removedLocal) localByPath.delete(item.path);
					continue;
				}
				switch (item.action) {
				case 'upload': {
					await this.upload(item, summary, remoteByPath.get(item.path));
					break;
				}
				case 'download': {
					const downloaded = await downloadSyncFile({
						local: this.options.local, remote: this.options.remote,
						entry: item, targetPath: item.path, maxDownloadBytes,
						expectedLocalHash: localByPath.get(item.path)?.hash ?? null,
					});
					this.options.baseline[item.path] = downloaded.hash;
					localByPath.set(item.path, { path: item.path, ...downloaded });
					deletionState.acknowledgeRestore(item.path);
					summary.downloaded += 1;
					summary.details.push(`download ${item.path}`);
					break;
				}
				case 'conflict': {
					if (this.options.conflicts && item.fileId) {
						const local = localByPath.get(item.path);
						const remote = remoteByPath.get(item.path);
						if (!local || !remote) {
							throw new Error(
								'Managed conflict requires both file versions.',
							);
						}
						const [localBytes, remoteBytes] = await Promise.all([
							this.options.local.read(item.path),
							this.options.remote.download(item.fileId),
						]);
						const actualLocalHash = md5ArrayBuffer(localBytes);
						const actualRemoteHash = md5ArrayBuffer(remoteBytes);
						verifyDownloadedContent({ hash: actualRemoteHash, size: remoteBytes.byteLength }, remote);
						if (actualLocalHash === actualRemoteHash) {
							this.options.baseline[item.path] = actualLocalHash;
							break;
						}
						const kind = this.options.baseline[item.path] === undefined
							? 'create-create'
							: item.path.toLowerCase().endsWith('.md')
								? 'content-content'
								: 'binary';
						const state = await this.options.conflicts.capture({
							path: item.path,
							kind,
							baseHash:
								this.options.baseline[item.path] ?? null,
							branches: [
								{
									contentHash: actualLocalHash,
									size: localBytes.byteLength,
									bytes: localBytes,
									source: 'local',
								},
								{
									contentHash: actualRemoteHash,
									size: remoteBytes.byteLength,
									bytes: remoteBytes,
									source: 'remote',
								},
							],
						});
						await this.options.local.write(item.path, remoteBytes, actualLocalHash);
						localByPath.set(item.path, {
							path: item.path,
							hash: actualRemoteHash,
							size: remoteBytes.byteLength,
						});
						this.options.baseline[item.path] = actualRemoteHash;
						summary.conflicts += 1;
						summary.details.push(
							`conflict-open ${item.path} ${state.manifest.conflictId}`,
						);
						break;
					}
					summary.conflicts += 1;
					if (item.fileId && this.options.conflictPath) {
						const path = this.options.conflictPath(item.path);
						await downloadSyncFile({
							local: this.options.local, remote: this.options.remote,
							entry: remoteByPath.get(item.path)!, targetPath: path,
							maxDownloadBytes, expectedLocalHash: null,
						});
						summary.details.push(`conflict ${item.path} -> ${path}`);
					} else {
						summary.details.push(`conflict ${item.path}`);
					}
					break;
				}
				case 'skip-too-large':
					summary.skippedTooLarge += 1;
					summary.details.push(`too-large ${item.path}`);
					break;
				}
			} catch (error) {
				recordFailure(summary, item.action, item.path, error);
			}
		}

		for (const path of Object.keys(this.options.baseline)) {
			if (
				!localByPath.has(path) &&
				!remoteByPath.has(path) &&
				!deletionState.eventPaths.has(path)
			) {
				delete this.options.baseline[path];
			}
		}
		deletionState.acknowledgeAbsentDeletes(new Set(localByPath.keys()));
		return summary;
	}

	private async upload(item: Pick<LocalSyncEntry, 'path' | 'hash'>, summary: SyncSummary, expected?: RemoteSyncEntry): Promise<void> {
		const bytes = await this.options.local.read(item.path);
		const actualHash = md5ArrayBuffer(bytes);
		if (actualHash !== item.hash) throw new LocalFileChangedError();
		await this.options.remote.upload(item.path, bytes, actualHash, expected);
		this.options.baseline[item.path] = actualHash;
		summary.uploaded += 1;
		summary.details.push(`upload ${item.path}`);
	}

	// Separate from two-way reconciliation: no archive, resolution or deletion writes in either direction.
	private async runOneWay(scan: SyncScan, review: SyncReview, summary: SyncSummary): Promise<SyncSummary> {
		const { local, remote, baseline } = this.options;
		const here = new Map(scan.localEntries.map((entry) => [entry.path, entry]));
		const there = new Map(scan.remoteEntries.map((entry) => [entry.path, entry]));
		const changed = new Set(review.changes.map(({ path }) => path));
		const retained = new Set(scan.deletionEvents.map((event) => event.path));
		for (const path of Object.keys(baseline)) {
			if (!here.has(path) && !there.has(path) && !retained.has(path) && !changed.has(path)) delete baseline[path];
		}
		for (const [path, file] of here) {
			if (!changed.has(path) && there.get(path)?.hash === file.hash) baseline[path] = file.hash;
		}
		for (const { action, path } of review.changes) {
			try {
				if (action === 'upload' && review.direction === 'upload-only') {
					await this.upload(here.get(path)!, summary, there.get(path));
				} else if (action === 'download' && review.direction === 'download-only') {
					const result = await downloadSyncFile({
						local, remote, entry: there.get(path)!, targetPath: path,
						maxDownloadBytes: this.options.maxDownloadBytes ?? MAX_SYNC_FILE_BYTES,
						expectedLocalHash: here.get(path)?.hash ?? null,
					});
					baseline[path] = result.hash;
					summary.downloaded++;
					summary.details.push(`download ${path}`);
				} else if (action === 'skip-too-large') {
					summary.skippedTooLarge++;
					summary.details.push(`too-large ${path}`);
				} else if (action === 'protected' || action === 'skip-unknown') {
					summary.protected = (summary.protected ?? 0) + 1;
					summary.details.push(`${action} ${path}`);
				} else {
					summary.ignored = (summary.ignored ?? 0) + 1;
					summary.details.push(`ignored ${path}`);
				}
			} catch (error) {
				recordFailure(summary, action, path, error);
			}
		}
		return summary;
	}
}

function isRejectedRangeProbe(error: unknown): boolean {
	if (typeof error !== 'object' || error === null) return false;
	const value = error as Record<string, unknown>;
	return value.name === 'BaiduRangeResponseError' && value.status === 403;
}

function recordFailure(summary: SyncSummary, action: string, path: string, error: unknown): void {
	summary.failed += 1;
	const name = error instanceof Error ? error.name : 'UnknownError';
	const range = readSafeRangeFailure(error);
	const stage = readSafeFailureStage(error);
	const cause = readSafeFailureCause(error);
	const transfer = readSafeTransferFailure(error);
	summary.details.push(`failed ${action} ${path} (${name}${stage}${cause}${transfer}${range})`);
}

function readSafeTransferFailure(error: unknown): string {
	if (typeof error !== 'object' || error === null) return '';
	const value = error as Record<string, unknown>;
	if (typeof value.stage !== 'string' || typeof value.errno !== 'number') return '';
	const stage = value.stage.replace(/[^A-Za-z0-9 _-]/gu, '').trim().slice(0, 40);
	return stage ? ` stage=${stage} errno=${value.errno}` : '';
}

function readSafeFailureCause(error: unknown): string {
	if (typeof error !== 'object' || error === null) return '';
	const value = error as Record<string, unknown>;
	if (typeof value.causeName !== 'string' || typeof value.causeMessage !== 'string') return '';
	const name = value.causeName.replace(/[^A-Za-z0-9_-]/gu, '').slice(0, 40);
	const message = value.causeMessage
		.replace(/access_token=[^&\s]+/giu, 'access_token=[redacted]')
		.replace(/[\r\n()]/gu, ' ')
		.replace(/\s+/gu, ' ')
		.trim()
		.slice(0, 120);
	return name && message ? ` cause=${name}:${message}` : '';
}

function readSafeFailureStage(error: unknown): string {
	if (typeof error !== 'object' || error === null) return '';
	const stage = (error as Record<string, unknown>).stage;
	return stage === 'append-vault' || stage === 'append-adapter' ||
		stage === 'normalize-chunk' || stage === 'hash-chunk'
		? ` stage=${stage}`
		: '';
}

function readSafeRangeFailure(error: unknown): string {
	if (typeof error !== 'object' || error === null) return '';
	const value = error as Record<string, unknown>;
	return typeof value.status === 'number' &&
		typeof value.expectedBytes === 'number' &&
		typeof value.actualBytes === 'number'
		? ` status=${value.status} expected=${value.expectedBytes} actual=${value.actualBytes}`
		: '';
}
