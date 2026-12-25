import {
	getLatestDeletionEventByPath,
	type DeletionEvent,
} from './deletion-event';
import { resolveSyncAction } from './sync-policy';

export const MAX_SYNC_FILE_BYTES = 512 * 1024 * 1024;

export interface LocalSyncEntry {
	path: string;
	hash: string;
	size: number;
}

export interface RemoteSyncEntry {
	path: string;
	hash: string | null;
	size: number;
	fileId: string;
}

export type SyncPlanItem =
	| { action: 'upload'; path: string; hash: string }
	| { action: 'download'; path: string; hash: string; fileId: string; size: number }
	| { action: 'conflict'; path: string; fileId?: string; size?: number }
	| { action: 'record-delete'; path: string; hash: string; previousRevision: number }
	| { action: 'delete-local'; path: string }
	| { action: 'delete-conflict'; path: string }
	| { action: 'skip-delete-disabled'; path: string }
	| { action: 'skip-too-large'; path: string };

export function buildSyncPlan(
	localEntries: LocalSyncEntry[],
	remoteEntries: RemoteSyncEntry[],
	baseline: Record<string, string>,
	deletionEvents: DeletionEvent[] = [],
	deletePropagationEnabled = false,
	deletionEventCursor: Record<string, number> = {},
): SyncPlanItem[] {
	const local = new Map(localEntries.map((entry) => [entry.path, entry]));
	const remote = new Map(remoteEntries.map((entry) => [entry.path, entry]));
	const latestDeletion = getLatestDeletionEventByPath(deletionEvents);
	const paths = new Set([
		...local.keys(),
		...remote.keys(),
		...Object.keys(baseline),
		...latestDeletion.keys(),
	]);
	const plan: SyncPlanItem[] = [];

	for (const path of [...paths].sort((a, b) => a.localeCompare(b))) {
		const localEntry = local.get(path);
		const remoteEntry = remote.get(path);
		const deletionEvent = latestDeletion.get(path);
		const baseHash = baseline[path] ?? null;
		if (deletionEvent?.kind === 'delete') {
			const localMatches = localEntry?.hash === deletionEvent.contentHash;
			const remoteMatches =
				remoteEntry === undefined ||
				remoteEntry.hash === deletionEvent.contentHash;
			if (!localEntry && remoteMatches) continue;
			if (!localMatches || !remoteMatches) {
				plan.push({ action: 'delete-conflict', path });
				continue;
			}
			plan.push(deletePropagationEnabled
				? { action: 'delete-local', path }
				: { action: 'skip-delete-disabled', path });
			continue;
		}
		if (
			deletionEvent?.kind === 'restore' &&
			(deletionEventCursor[path] ?? 0) < deletionEvent.revision &&
			!localEntry
		) {
			if (remoteEntry && remoteEntry.hash !== null) {
				plan.push({
					action: 'download',
					path,
					hash: remoteEntry.hash,
					fileId: remoteEntry.fileId,
					size: remoteEntry.size,
				});
			} else {
				plan.push({ action: 'delete-conflict', path });
			}
			continue;
		}
		const action = resolveSyncAction({
			baseHash,
			localHash: localEntry?.hash ?? null,
			remoteHash: remoteEntry?.hash ?? null,
			deletePropagationEnabled,
		});
		if (action === 'skip') continue;
		if (action === 'conflict') {
			plan.push({ action, path, ...(remoteEntry
				? { fileId: remoteEntry.fileId, size: remoteEntry.size }
				: {}) });
			continue;
		}
		if (action === 'record-delete') {
			if (baseHash === null) {
				throw new Error('A deletion event requires a synchronized baseline.');
			}
			plan.push({
				action,
				path,
				hash: baseHash,
				previousRevision: deletionEvent?.revision ?? 0,
			});
			continue;
		}
		if (action === 'upload' && localEntry) {
			plan.push(localEntry.size > MAX_SYNC_FILE_BYTES
				? { action: 'skip-too-large', path }
				: { action, path, hash: localEntry.hash });
			continue;
		}
		if (action === 'download' && remoteEntry && remoteEntry.hash !== null) {
			plan.push({ action, path, hash: remoteEntry.hash, fileId: remoteEntry.fileId, size: remoteEntry.size });
		} else if (action === 'download' && remoteEntry) {
			plan.push({ action: 'conflict', path, fileId: remoteEntry.fileId });
		}
	}
	return plan;
}
