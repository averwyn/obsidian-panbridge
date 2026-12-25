import { describe, expect, it } from 'vitest';
import {
	isConflictResolutionApplied,
	readConflictResolutionCursor,
} from '../src/sync/conflict-resolution-cursor';
import {
	buildConflictStates,
	type ConflictManifest,
	type ConflictResolution,
} from '../src/sync/conflict-record';

describe('readConflictResolutionCursor', () => {
	it('keeps only valid conflict and resolution identifiers in an independent map', () => {
		const conflictId = `conflict-${'1'.repeat(64)}`;
		const input = { [conflictId]: 'resolve-device-a', bad: 'resolve-device-b' };
		const result = readConflictResolutionCursor(input);
		expect(result).toEqual({ [conflictId]: 'resolve-device-a' });
		expect(result).not.toBe(input);
	});

	it.each([undefined, null, [], 'invalid', 5])('rejects invalid saved data %s', (input) => {
		expect(readConflictResolutionCursor(input)).toEqual({});
	});

	it('drops unsafe or non-string resolution event identifiers', () => {
		expect(readConflictResolutionCursor({
			[`conflict-${'1'.repeat(64)}`]: '../escape',
			[`conflict-${'2'.repeat(64)}`]: 2,
		})).toEqual({});
	});
});

describe('equivalent concurrent conflict resolutions', () => {
	const conflictId = `conflict-${'1'.repeat(64)}`;
	const hashA = 'a'.repeat(32);
	const hashB = 'b'.repeat(32);
	const hashC = 'c'.repeat(32);
	const manifest: ConflictManifest = {
		schemaVersion: 1, conflictId, path: 'note.md', kind: 'content-content',
		baseHash: null, initialHeadHashes: [hashA, hashB],
	};
	const applied: ConflictResolution = {
		schemaVersion: 1, conflictId, eventId: 'resolve-device-a',
		observedHeadHashes: [hashA, hashB], decision: 'keep-remote',
		resultHashes: [hashB], canonicalHash: hashB, deviceId: 'device-a', createdAt: 1,
	};
	const later: ConflictResolution = {
		...applied, eventId: 'resolve-device-b', deviceId: 'device-b', createdAt: 3,
	};
	const cursor = { [conflictId]: applied.eventId };
	const state = (resolutions: ConflictResolution[], extraHead = false) =>
		buildConflictStates([manifest], extraHead ? [{
			schemaVersion: 1, conflictId, eventId: 'head-device-c', contentHash: hashC,
			size: 1, source: 'local', deviceId: 'device-c', createdAt: 2,
		}] : [], resolutions)[0]!;

	it('consumes a late equivalent decision without replaying the already applied outcome', () => {
		const current = state([applied, later]);
		expect(current.resolution?.eventId).toBe(later.eventId);
		expect(isConflictResolutionApplied(current, cursor, undefined)).toBe(true);
	});

	it('does not consume a decision that explicitly supersedes the applied one', () => {
		const current = state([applied, { ...later, supersedesEventIds: [applied.eventId] }]);
		expect(isConflictResolutionApplied(current, cursor, undefined)).toBe(false);
	});

	it('does not match a historical receipt removed from the active resolution frontier', () => {
		const intermediate = {
			...applied, eventId: 'resolve-device-c', createdAt: 2,
			supersedesEventIds: [applied.eventId],
		};
		const current = state([applied, intermediate, later]);
		expect(current.resolution?.eventId).toBe(later.eventId);
		expect(isConflictResolutionApplied(current, cursor, undefined)).toBe(false);
	});

	it('does not consume a decision observing a newly added branch', () => {
		const current = state([applied, {
			...later, observedHeadHashes: [hashA, hashB, hashC],
		}], true);
		expect(current.status).toBe('resolved');
		expect(isConflictResolutionApplied(current, cursor, undefined)).toBe(false);
	});

	it('does not infer equivalence when the applied event is missing', () => {
		expect(isConflictResolutionApplied(state([later]), cursor, undefined)).toBe(false);
	});

	it('keeps different current outcomes unresolved', () => {
		const current = state([applied, {
			...later, canonicalHash: hashA, resultHashes: [hashA],
		}]);
		expect(current.status).toBe('open');
		expect(isConflictResolutionApplied(current, cursor, undefined)).toBe(false);
	});
});
