import type { ConflictState } from './conflict-record';
import { isConflictResolutionApplied } from './conflict-resolution-cursor';
import { getLatestDeletionEventByPath, type DeletionEvent } from './deletion-event';
import { buildSyncPlan, MAX_SYNC_FILE_BYTES, type LocalSyncEntry, type RemoteSyncEntry, type SyncPlanItem } from './sync-planner';
import { SyncConfigurationError } from './sync-context';

export const directions = {
	'two-way': '双向同步',
	'upload-only': '仅上传',
	'download-only': '仅下载',
} as const;
export type SyncDirection = keyof typeof directions;

export function isDirection(value: unknown): value is SyncDirection {
	return value === 'two-way' || value === 'upload-only' || value === 'download-only';
}

export interface SyncScan {
	localEntries: LocalSyncEntry[];
	remoteEntries: RemoteSyncEntry[];
	deletionEvents: DeletionEvent[];
	conflictStates: ConflictState[];
}

export interface ReviewOptions {
	direction: SyncDirection;
	context: string;
	baseline: Record<string, string>;
	deletionEnabled: boolean;
	deletionCursor: Record<string, number>;
	resolutionCursor: Record<string, string>;
	downloadLimit: number;
}

type ChangeAction = SyncPlanItem['action'] | 'verify' | 'verify-delete' | 'managed' | 'managed-delete'
	| 'protected' | 'skip-direction' | 'skip-unknown';
export interface SyncChange {
	path: string;
	action: ChangeAction;
	size?: number;
}
export interface SyncReview {
	direction: SyncDirection;
	changes: SyncChange[];
	bulkDeletes: number;
	/** Kept in memory for one review only. A confirmation never authorizes another scan. */
	snapshot: string;
}

export function mayDelete(change: SyncChange): boolean {
	return ['record-delete', 'delete-local', 'delete-conflict', 'managed-delete', 'verify-delete'].includes(change.action);
}

function oneWayAction(
	direction: SyncDirection, local: LocalSyncEntry | undefined, remote: RemoteSyncEntry | undefined,
	base: string | undefined, downloadLimit: number,
): ChangeAction | undefined {
	const upload = direction === 'upload-only';
	const source = upload ? local : remote;
	const target = upload ? remote : local;
	if (!source) return 'skip-direction';
	if (target) {
		if (!source.hash || !target.hash) return 'skip-unknown';
		if (source.hash === target.hash) return;
		if (source.hash === base) return 'skip-direction';
		if (target.hash !== base) return 'protected';
	}
	if (source.size > (upload ? MAX_SYNC_FILE_BYTES : downloadLimit)) return 'skip-too-large';
	return upload ? 'upload' : 'download';
}

/** A read-only comparison. Unavailable remote hashes are never interpreted as absent files. */
export function reviewScan(scan: SyncScan, options: ReviewOptions, fingerprint: boolean): SyncReview {
	const { localEntries, remoteEntries, deletionEvents, conflictStates } = scan;
	const { direction, baseline, deletionEnabled, downloadLimit } = options;
	const local = new Map(localEntries.map((entry) => [entry.path, entry]));
	const remote = new Map(remoteEntries.map((entry) => [entry.path, entry]));
	const events = getLatestDeletionEventByPath(deletionEvents);
	const managed = new Map<string, boolean>();
	for (const state of conflictStates) {
		const path = state.manifest.path;
		if (isConflictResolutionApplied(state, options.resolutionCursor, events.get(path))) continue;
		const removes = state.resolution?.canonicalHash === null ||
			(state.manifest.kind === 'delete-modify' && events.get(path)?.kind === 'delete');
		managed.set(path, removes || Boolean(managed.get(path)));
	}
	const plan = direction === 'two-way' ? buildSyncPlan(localEntries, remoteEntries, baseline,
		deletionEvents, deletionEnabled, options.deletionCursor) : [];
	const actions = new Map(plan.map((item) => [item.path, item.action]));
	const paths = new Set([...local.keys(), ...remote.keys(), ...actions.keys(), ...managed.keys()]);
	const changes: SyncChange[] = [];
	let incoming = 0;
	let outgoing = 0;
	for (const path of [...paths].sort()) {
		const l = local.get(path);
		const r = remote.get(path);
		const deleted = events.get(path)?.kind === 'delete';
		let action: ChangeAction | undefined = actions.get(path);
		if (direction !== 'two-way') {
			if (managed.has(path)) action = 'protected';
			else if (deleted) action = 'skip-delete-disabled';
			else action = oneWayAction(direction, l, r, baseline[path], downloadLimit);
		} else if (managed.has(path)) {
			action = managed.get(path) && deletionEnabled && l ? 'managed-delete' : 'managed';
		} else if (deleted) {
			if (!l && (!r || r.hash === null || r.hash === events.get(path)?.contentHash)) continue;
			if (!deletionEnabled || !l) action = action === 'delete-conflict' ? 'conflict' : 'skip-delete-disabled';
			else if (r?.hash === null && l.hash === events.get(path)?.contentHash) action = 'delete-local';
		} else if (r && r.size > downloadLimit) {
			action = 'skip-too-large';
		} else if (r?.hash === null) {
			const event = events.get(path);
			const restore = event?.kind === 'restore' && (options.deletionCursor[path] ?? 0) < event.revision;
			action = deletionEnabled && !l && baseline[path] && !restore ? 'verify-delete' : 'verify';
		} else if (action === 'delete-conflict') {
			// A restore without retained content needs attention but cannot remove a local file.
			action = 'conflict';
		}
		if (!action) continue;
		const change: SyncChange = { path, action };
		if (action === 'upload') change.size = l?.size;
		if (action === 'download') change.size = r?.size;
		changes.push(change);
		if (mayDelete(change)) {
			if (action === 'record-delete' || action === 'verify-delete') outgoing++;
			else incoming++;
		}
	}
	// Inspect each side separately. A large initial import must not dilute a batch of deletions.
	const large = (count: number, total: number) => count >= 10 || (count >= 3 && count * 4 >= total);
	const bulkDeletes = large(outgoing, Object.keys(baseline).length) || large(incoming, local.size) ||
		incoming + outgoing >= 10 ? incoming + outgoing : 0;
	const sorted = (record: Record<string, unknown>) => Object.keys(record).sort().map((key) => [key, record[key]]);
	const snapshot = fingerprint ? JSON.stringify([
		options.context, direction, deletionEnabled, downloadLimit, changes,
		sorted(baseline), sorted(options.deletionCursor), sorted(options.resolutionCursor),
		[...paths].sort().map((path) => {
			const l = local.get(path), r = remote.get(path);
			return [path, l?.hash, l?.size, r?.fileId, r?.hash, r?.size];
		}),
		deletionEvents.map((event) => JSON.stringify(event)).sort(),
		conflictStates.map((state) => JSON.stringify([state.manifest.conflictId, state.status,
			state.headHashes, state.resultHashes, state.resolution?.eventId])).sort(),
	]) : '';
	return { direction, changes, bulkDeletes, snapshot };
}

export function checkReview(current: SyncReview, confirmed?: SyncReview): void {
	if (confirmed && (!current.snapshot || confirmed.snapshot !== current.snapshot)) {
		throw new SyncConfigurationError('文件、同步方向或范围已变化，请重新预览。本次没有传输文件。');
	}
	if (current.bulkDeletes && !confirmed) {
		throw new SyncConfigurationError(`批量删除保护已暂停本轮同步。请在同步中心预览并确认 ${current.bulkDeletes} 项可能的删除。`);
	}
}
