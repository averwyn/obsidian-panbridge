export const SYNC_METADATA_ROOT = '.baidu-sync';
export const DELETION_EVENT_ROOT = `${SYNC_METADATA_ROOT}/deletions`;
export const MAX_DELETION_EVENT_BYTES = 16 * 1024;

export type DeletionEventKind = 'delete' | 'restore';

export interface DeletionEvent {
	schemaVersion: 1;
	eventId: string;
	kind: DeletionEventKind;
	path: string;
	contentHash: string;
	revision: number;
	deviceId: string;
	createdAt: number;
}

export function serializeDeletionEvent(event: DeletionEvent): string {
	assertDeletionEvent(event);
	return JSON.stringify(event);
}

export function parseDeletionEvent(json: string): DeletionEvent {
	let value: unknown;
	try {
		value = JSON.parse(json);
	} catch {
		throw new Error('Invalid deletion event JSON.');
	}
	assertDeletionEvent(value);
	return value;
}

export function getLatestDeletionEventByPath(
	events: DeletionEvent[],
): Map<string, DeletionEvent> {
	const latest = new Map<string, DeletionEvent>();
	for (const event of events) {
		const previous = latest.get(event.path);
		if (
			!previous ||
			event.revision > previous.revision ||
			(event.revision === previous.revision &&
				event.eventId.localeCompare(previous.eventId) > 0)
		) {
			latest.set(event.path, event);
		}
	}
	return latest;
}

export function nextDeletionRevision(
	events: DeletionEvent[],
	path: string,
): number {
	return (getLatestDeletionEventByPath(events).get(path)?.revision ?? 0) + 1;
}

export function createSyncDeviceId(
	random: () => number = Math.random,
	now: () => number = Date.now,
): string {
	const entropy = makeEntropy(random);
	return `device-${now().toString(36)}-${entropy}`;
}

export function createDeletionEventId(
	deviceId: string,
	createdAt: number,
	random: () => number = Math.random,
): string {
	if (!isSafeIdentifier(deviceId) || !Number.isSafeInteger(createdAt) || createdAt < 0) {
		throw new Error('Invalid deletion event identity.');
	}
	return `delete-${createdAt.toString(36)}-${deviceId.slice(0, 48)}-${makeEntropy(random)}`;
}

export function getActiveDeletionEvents(
	events: DeletionEvent[],
): DeletionEvent[] {
	return [...getLatestDeletionEventByPath(events).values()]
		.filter((event) => event.kind === 'delete')
		.sort((a, b) => a.path.localeCompare(b.path));
}

export function isSafeDeletionIdentifier(value: unknown): value is string {
	return isSafeIdentifier(value);
}

export function makeDeletionScope(accountId: string, remoteRoot: string): string {
	return JSON.stringify([accountId, remoteRoot.replace(/\/+$/u, '')]);
}

export function makeDeletionEventPath(eventId: string): string {
	if (!isSafeIdentifier(eventId)) throw new Error('Invalid deletion event ID.');
	return `${DELETION_EVENT_ROOT}/${eventId}.json`;
}

export function isDeletionEventPath(path: string): boolean {
	const normalized = normalizeRelativePath(path);
	if (!normalized.startsWith(`${DELETION_EVENT_ROOT}/`) || !normalized.endsWith('.json')) {
		return false;
	}
	const eventId = normalized.slice(DELETION_EVENT_ROOT.length + 1, -5);
	return isSafeIdentifier(eventId);
}

export function isSyncMetadataPath(path: string): boolean {
	const normalized = normalizeRelativePath(path).toLowerCase();
	return normalized === SYNC_METADATA_ROOT ||
		normalized.startsWith(`${SYNC_METADATA_ROOT}/`);
}

function assertDeletionEvent(value: unknown): asserts value is DeletionEvent {
	if (!isRecord(value)) throw new Error('Invalid deletion event.');
	if (
		value.schemaVersion !== 1 ||
		(value.kind !== 'delete' && value.kind !== 'restore') ||
		typeof value.eventId !== 'string' ||
		!isSafeIdentifier(value.eventId) ||
		typeof value.path !== 'string' ||
		!isSafeSyncVaultPath(value.path) ||
		typeof value.contentHash !== 'string' ||
		!/^[0-9a-f]{32}$/u.test(value.contentHash) ||
		!Number.isSafeInteger(value.revision) ||
		(value.revision as number) < 1 ||
		typeof value.deviceId !== 'string' ||
		!isSafeIdentifier(value.deviceId) ||
		!Number.isSafeInteger(value.createdAt) ||
		(value.createdAt as number) < 0
	) {
		throw new Error('Invalid deletion event.');
	}
}

export function isSafeSyncVaultPath(path: string): boolean {
	const normalized = normalizeRelativePath(path);
	const segments = normalized.split('/');
	return (
		normalized.length > 0 &&
		normalized.length <= 1024 &&
		normalized === path &&
		!containsControlCharacter(normalized) &&
		!isSyncMetadataPath(normalized) &&
		segments.every((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
	);
}

function containsControlCharacter(value: string): boolean {
	return [...value].some((character) => {
		const codePoint = character.codePointAt(0);
		return codePoint !== undefined && (codePoint <= 31 || codePoint === 127);
	});
}

function isSafeIdentifier(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		value.length >= 8 &&
		value.length <= 128 &&
		/^[A-Za-z0-9_-]+$/u.test(value)
	);
}

function makeEntropy(random: () => number): string {
	return random().toString(36).slice(2, 12).padEnd(10, '0');
}

function normalizeRelativePath(path: string): string {
	return path.replaceAll('\\', '/').replace(/^\/+/u, '');
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
