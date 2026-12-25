import { describe, expect, it } from 'vitest';
import {
	createSyncDeviceId,
	createDeletionEventId,
	getActiveDeletionEvents,
	getLatestDeletionEventByPath,
	isSafeDeletionIdentifier,
	isDeletionEventPath,
	makeDeletionEventPath,
	makeDeletionScope,
	nextDeletionRevision,
	parseDeletionEvent,
	serializeDeletionEvent,
	type DeletionEvent,
} from '../src/sync/deletion-event';

const deleted: DeletionEvent = {
	schemaVersion: 1,
	eventId: 'event-delete-0001',
	kind: 'delete',
	path: 'notes/example.md',
	contentHash: 'a'.repeat(32),
	revision: 1,
	deviceId: 'device-windows',
	createdAt: 1_785_369_600_000,
};

describe('deletion events', () => {
	it('round-trips a valid event through its remote JSON representation', () => {
		expect(parseDeletionEvent(serializeDeletionEvent(deleted))).toEqual(deleted);
	});

	it.each([
		{ ...deleted, path: '../escape.md' },
		{ ...deleted, path: 'notes/\u0000.md' },
		{ ...deleted, contentHash: 'not-an-md5' },
		{ ...deleted, eventId: 'unsafe/event' },
		{ ...deleted, revision: 0 },
		{ ...deleted, schemaVersion: 2 },
	])('rejects malformed remote metadata %#', (event) => {
		expect(() => parseDeletionEvent(JSON.stringify(event))).toThrow('Invalid deletion event');
	});

	it('resolves the highest revision and uses the event ID as a deterministic tie-breaker', () => {
		const restored: DeletionEvent = {
			...deleted,
			eventId: 'event-restore-0002',
			kind: 'restore',
			revision: 2,
		};
		const concurrent: DeletionEvent = {
			...restored,
			eventId: 'event-restore-0003',
			deviceId: 'device-android',
		};

		const latest = getLatestDeletionEventByPath([concurrent, deleted, restored]);

		expect(latest.get(deleted.path)).toEqual(concurrent);
		expect(nextDeletionRevision([concurrent, deleted, restored], deleted.path)).toBe(3);
	});

	it('keeps event files inside the reserved sync metadata directory', () => {
		const path = makeDeletionEventPath(deleted.eventId);

		expect(path).toBe('.baidu-sync/deletions/event-delete-0001.json');
		expect(isDeletionEventPath(path)).toBe(true);
		expect(isDeletionEventPath('notes/event-delete-0001.json')).toBe(false);
	});

	it('creates a safe stable-device identifier from injected entropy', () => {
		expect(createSyncDeviceId(() => 0.25, () => 123))
			.toBe('device-3f-9000000000');
	});

	it('creates a safe event identifier and lists only active deletions', () => {
		const restored: DeletionEvent = {
			...deleted,
			eventId: 'event-restore-0002',
			kind: 'restore',
			revision: 2,
		};
		const otherDeleted: DeletionEvent = {
			...deleted,
			eventId: 'event-delete-0003',
			path: 'archive/old.md',
		};

		expect(createDeletionEventId('device-windows', 123, () => 0.25))
			.toBe('delete-3f-device-windows-9000000000');
		expect(getActiveDeletionEvents([deleted, restored, otherDeleted]))
			.toEqual([otherDeleted]);
	});

	it('handles corrupted device IDs and keeps long valid IDs out of event filenames', () => {
		expect(isSafeDeletionIdentifier(null)).toBe(false);
		const eventId = createDeletionEventId('d'.repeat(128), 123, () => 0.25);

		expect(() => makeDeletionEventPath(eventId)).not.toThrow();
	});

	it('normalizes the account and remote directory into a stable deletion scope', () => {
		expect(makeDeletionScope('account-42', '/apps/BaiduSyncPersonal/vault///'))
			.toBe('["account-42","/apps/BaiduSyncPersonal/vault"]');
	});
});
