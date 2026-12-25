import { describe, expect, it } from 'vitest';
import { buildConflictActions } from '../src/ui/conflict-actions';
import type {
	ConflictHead,
	ConflictManifest,
	ConflictState,
} from '../src/sync/conflict-record';

const hashA = 'a'.repeat(32);
const hashB = 'b'.repeat(32);
const conflictId = `conflict-${'1'.repeat(64)}`;

function makeState(kind: ConflictManifest['kind']): ConflictState {
	const manifest: ConflictManifest = {
		schemaVersion: 1,
		conflictId,
		path: 'notes/example.md',
		kind,
		baseHash: null,
		initialHeadHashes: kind === 'delete-modify'
			? [hashA]
			: [hashA, hashB],
		...(kind === 'delete-modify' ? { deletionRevision: 1 } : {}),
	};
	const heads: ConflictHead[] = manifest.initialHeadHashes.map(
		(hash, index) => ({
			schemaVersion: 1,
			eventId: `head-event-${index}-device`,
			conflictId,
			contentHash: hash,
			size: 5,
			source: index === 0 ? 'local' : 'remote',
			deviceId: index === 0
				? 'device-opaque-a'
				: 'device-opaque-b',
			deviceName: index === 0 ? 'Windows' : 'Android phone',
			createdAt: index + 1,
		}),
	);
	return {
		manifest,
		heads,
		resolutions: [],
		status: 'open',
		headHashes: manifest.initialHeadHashes,
		resultHashes: [],
		resolution: null,
	};
}

describe('buildConflictActions', () => {
	it('offers each version, both versions, and the current manual merge', () => {
		const actions = buildConflictActions(makeState('content-content'));

		expect(actions.map((action) => action.kind)).toEqual([
			'use-version',
			'use-version',
			'keep-both',
			'keep-both',
			'use-current-as-merged',
		]);
		expect(actions[0]?.label).toContain('Windows');
		expect(actions[2]).toMatchObject({
			selectedHash: hashA,
			alternateHash: hashB,
		});
	});

	it('offers accept, restore, and save-as for delete-modify conflicts', () => {
		const actions = buildConflictActions(makeState('delete-modify'));

		expect(actions.map((action) => action.kind)).toEqual([
			'accept-delete',
			'restore-version',
			'save-version-as',
		]);
	});
});
