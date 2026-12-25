import {
	createDeletionEventId,
	getLatestDeletionEventByPath,
	type DeletionEvent,
} from './deletion-event';
import type {
	RemoteSyncEntry,
	SyncPlanItem,
} from './sync-planner';

export interface DeletionPropagationOptions {
	enabled: boolean;
	scopeConfirmationPending?: boolean;
	deviceId: string;
	now?: () => number;
	eventId?: () => string;
}

interface DeletionActionPorts {
	removeLocal?: (path: string) => Promise<void>;
	recordRemote?: (event: DeletionEvent) => Promise<void>;
	propagation?: DeletionPropagationOptions;
}

interface DeletionActionResult {
	deleted: number;
	pendingDeletes: number;
	conflicts: number;
	detail: string;
	removedLocal: boolean;
}

type DeletionPlanItem = Extract<
	SyncPlanItem,
	{ action:
		| 'record-delete'
		| 'delete-local'
		| 'delete-conflict'
		| 'skip-delete-disabled' }
>;

export class DeletionSyncState {
	readonly latest: Map<string, DeletionEvent>;
	readonly eventPaths: Set<string>;

	constructor(
		events: DeletionEvent[],
		readonly cursor: Record<string, number>,
	) {
		this.latest = getLatestDeletionEventByPath(events);
		this.eventPaths = new Set(events.map((event) => event.path));
		for (const path of Object.keys(cursor)) {
			if (!this.latest.has(path)) delete cursor[path];
		}
	}

	prepareRemoteEntries(entries: RemoteSyncEntry[]): void {
		for (const entry of entries) {
			const event = this.latest.get(entry.path);
			if (event?.kind === 'delete' && entry.hash === null) {
				entry.hash = event.contentHash;
			}
		}
	}

	isActiveDelete(path: string): boolean {
		return this.latest.get(path)?.kind === 'delete';
	}

	acknowledgeRestore(path: string): void {
		const event = this.latest.get(path);
		if (event?.kind === 'restore') this.cursor[path] = event.revision;
	}

	acknowledgeAbsentDeletes(localPaths: ReadonlySet<string>): void {
		for (const [path, event] of this.latest) {
			if (event.kind === 'delete' && !localPaths.has(path)) {
				this.cursor[path] = event.revision;
			}
		}
	}

	async execute(
		item: SyncPlanItem,
		ports: DeletionActionPorts,
	): Promise<DeletionActionResult | null> {
		if (!isDeletionPlanItem(item)) return null;
		switch (item.action) {
		case 'record-delete': {
			if (!ports.propagation?.enabled || !ports.recordRemote) {
				throw new Error('Deletion propagation is not available.');
			}
			const createdAt = ports.propagation.now?.() ?? Date.now();
			const event: DeletionEvent = {
				schemaVersion: 1,
				eventId: ports.propagation.eventId?.() ??
					createDeletionEventId(ports.propagation.deviceId, createdAt),
				kind: 'delete',
				path: item.path,
				contentHash: item.hash,
				revision: item.previousRevision + 1,
				deviceId: ports.propagation.deviceId,
				createdAt,
			};
			await ports.recordRemote(event);
			this.cursor[item.path] = event.revision;
			return actionResult(`delete-recorded ${item.path}`, { deleted: 1 });
		}
		case 'delete-local': {
			if (!ports.removeLocal) throw new Error('Local deletion is not available.');
			await ports.removeLocal(item.path);
			const event = this.latest.get(item.path);
			if (event?.kind === 'delete') this.cursor[item.path] = event.revision;
			return actionResult(`delete-local ${item.path}`, {
				deleted: 1,
				removedLocal: true,
			});
		}
		case 'delete-conflict':
			return actionResult(`delete-conflict ${item.path}`, { conflicts: 1 });
		case 'skip-delete-disabled':
			return actionResult(
				ports.propagation?.scopeConfirmationPending
					? `delete-scope-confirming ${item.path}`
					: `delete-disabled ${item.path}`,
				{ pendingDeletes: 1 },
			);
		}
	}
}

function isDeletionPlanItem(item: SyncPlanItem): item is DeletionPlanItem {
	return (
		item.action === 'record-delete' ||
		item.action === 'delete-local' ||
		item.action === 'delete-conflict' ||
		item.action === 'skip-delete-disabled'
	);
}

function actionResult(
	detail: string,
	overrides: Partial<DeletionActionResult>,
): DeletionActionResult {
	return {
		deleted: 0,
		pendingDeletes: 0,
		conflicts: 0,
		detail,
		removedLocal: false,
		...overrides,
	};
}
