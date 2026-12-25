import { describe, expect, it } from 'vitest';
import type { ConflictState } from '../src/sync/conflict-record';
import { md5ArrayBuffer } from '../src/sync/content-hash';
import type { DeletionEvent } from '../src/sync/deletion-event';
import { reconcileManagedConflicts } from '../src/sync/managed-conflict-reconciler';

const bytes = (text: string) => new TextEncoder().encode(text).buffer;
const baseHash = md5ArrayBuffer(bytes('base'));
const winner = bytes('winner');
const winnerHash = md5ArrayBuffer(winner);
const loserHash = md5ArrayBuffer(bytes('loser'));

function resolvedState(digit = '1', canonicalHash: string | null = winnerHash): ConflictState {
	const conflictId = `conflict-${digit.repeat(64)}`;
	const resolution = {
		schemaVersion: 1 as const, conflictId,
		eventId: `resolve-device-a-${digit}`,
		observedHeadHashes: [loserHash, winnerHash],
		decision: canonicalHash === null ? 'accept-delete' as const : 'keep-remote' as const,
		resultHashes: canonicalHash === null ? [] : [canonicalHash],
		canonicalHash, deviceId: 'device-a', createdAt: 1,
	};
	return {
		manifest: {
			schemaVersion: 1, conflictId, path: 'note.md', baseHash,
			kind: canonicalHash === null ? 'delete-modify' : 'content-content',
			initialHeadHashes: [loserHash, winnerHash],
			...(canonicalHash === null ? { deletionRevision: 1 } : {}),
		},
		heads: [], resolutions: [resolution], status: 'resolved',
		headHashes: [loserHash, winnerHash], resultHashes: resolution.resultHashes,
		resolution,
	};
}

function makeHarness(states: ConflictState[]) {
	let local = bytes('loser');
	let remote = winner;
	let downloaded: ArrayBuffer | undefined;
	const baseline: Record<string, string> = { 'note.md': baseHash };
	const appliedResolutions: Record<string, string> = {};
	const deletionEvents = new Map<string, DeletionEvent>();
	let deletePropagationEnabled = true;
	let writes = 0;
	let captures = 0;
	let failWrite = false;
	const run = () => reconcileManagedConflicts({
		states, baseline, appliedResolutions, deletionEvents, deletePropagationEnabled,
		localByPath: new Map([['note.md', {
			path: 'note.md', hash: md5ArrayBuffer(local), size: local.byteLength,
		}]]),
		remoteByPath: new Map([['note.md', {
			path: 'note.md', hash: md5ArrayBuffer(remote), size: remote.byteLength, fileId: 'remote',
		}]]),
		conflicts: {
			list: async () => states,
			capture: async () => { captures += 1; return states[0]!; },
		},
		local: {
			read: async () => local,
			write: async (_path, value, expectedHash) => {
				expect(expectedHash).toBe(md5ArrayBuffer(local));
				if (failWrite) throw new Error('write failed');
				writes += 1;
				local = value;
			},
			remove: async (_path, expectedHash) => {
				expect(expectedHash).toBe(md5ArrayBuffer(local));
				local = bytes('');
			},
		},
		remote: { download: async () => downloaded ?? remote },
	});
	return {
		run, baseline, appliedResolutions, deletionEvents,
		setLocal: (value: string) => { local = bytes(value); },
		setRemote: (value: string) => { remote = bytes(value); },
		setDownloaded: (value: string) => { downloaded = bytes(value); },
		setDeleteEnabled: (enabled: boolean) => { deletePropagationEnabled = enabled; },
		failWrite: () => { failWrite = true; },
		getLocal: () => new TextDecoder().decode(local),
		getWrites: () => writes, getCaptures: () => captures,
	};
}

describe('resolved conflict lifecycle', () => {
	it('rejects a changed remote download before archiving or replacing a managed conflict', async () => {
		const state = resolvedState();
		state.status = 'open';
		state.resolution = null;
		const harness = makeHarness([state]);
		harness.setDownloaded('changed since remote scan');
		const result = await harness.run();
		expect(result.failures).toHaveLength(1);
		expect(harness.getLocal()).toBe('loser');
		expect(harness.getCaptures()).toBe(0);
	});

	it('acknowledges a successfully applied resolution and releases later local edits', async () => {
		const state = resolvedState();
		const harness = makeHarness([state]);
		const initial = await harness.run();
		expect(initial.failures).toEqual([]);
		expect(harness.getLocal()).toBe('winner');
		expect(harness.appliedResolutions[state.manifest.conflictId]).toBe(state.resolution!.eventId);

		harness.setLocal('next ordinary edit');
		const next = await harness.run();
		expect(next.handledPaths.has('note.md')).toBe(false);
		expect(harness.getLocal()).toBe('next ordinary edit');
		expect(harness.getCaptures()).toBe(0);
	});

	it('releases a later remote edit after acknowledging the resolution', async () => {
		const state = resolvedState();
		const harness = makeHarness([state]);
		harness.appliedResolutions[state.manifest.conflictId] = state.resolution!.eventId;
		harness.setLocal('winner');
		harness.setRemote('later remote edit');
		const result = await harness.run();
		expect(result.handledPaths.has('note.md')).toBe(false);
		expect(result.conflicts).toBe(0);
	});

	it('preserves a post-resolution edit when a late equivalent device decision arrives', async () => {
		const state = resolvedState();
		const harness = makeHarness([state]);
		await harness.run();
		harness.setLocal('normal edit after accepting the winner');
		const later = {
			...state.resolution!, eventId: 'resolve-device-b-later',
			deviceId: 'device-b', createdAt: 2,
		};
		state.resolutions.push(later);
		state.resolution = later;

		const result = await harness.run();
		expect(harness.getLocal()).toBe('normal edit after accepting the winner');
		expect(harness.getCaptures()).toBe(0);
		expect(result.handledPaths.has('note.md')).toBe(false);
	});

	it('does not compare an acknowledged historical result against a new conflict result', async () => {
		const old = resolvedState('1', loserHash);
		const current = resolvedState('2');
		const harness = makeHarness([old, current]);
		harness.appliedResolutions[old.manifest.conflictId] = old.resolution!.eventId;
		const result = await harness.run();
		expect(result.conflicts).toBe(0);
		expect(harness.getLocal()).toBe('winner');
		expect(harness.appliedResolutions[current.manifest.conflictId]).toBe(current.resolution!.eventId);
	});

	it('keeps unacknowledged divergent resolutions unresolved', async () => {
		const harness = makeHarness([resolvedState('1', loserHash), resolvedState('2')]);
		const result = await harness.run();
		expect(result.conflicts).toBe(1);
		expect(harness.getWrites()).toBe(0);
		expect(harness.appliedResolutions).toEqual({});
	});

	it('keeps different alternate destinations unresolved across conflict records', async () => {
		const first = resolvedState('1');
		const second = resolvedState('2');
		first.resolution!.alternatePath = 'first-copy.md';
		second.resolution!.alternatePath = 'second-copy.md';
		const harness = makeHarness([first, second]);
		const result = await harness.run();
		expect(result.conflicts).toBe(1);
		expect(harness.getWrites()).toBe(0);
		expect(harness.appliedResolutions).toEqual({});
	});

	it('handles a reopened conflict even when its earlier resolution was acknowledged', async () => {
		const state = resolvedState();
		const harness = makeHarness([state]);
		harness.appliedResolutions[state.manifest.conflictId] = state.resolution!.eventId;
		state.status = 'open';
		state.resolution = null;
		const result = await harness.run();
		expect(result.handledPaths.has('note.md')).toBe(true);
		expect(result.conflicts).toBe(1);
	});

	it('does not acknowledge a resolution when applying its content fails', async () => {
		const harness = makeHarness([resolvedState()]);
		harness.failWrite();
		const result = await harness.run();
		expect(result.failures).toHaveLength(1);
		expect(harness.appliedResolutions).toEqual({});
	});

	it('does not acknowledge a resolution after discovering an unknown local branch', async () => {
		const harness = makeHarness([resolvedState()]);
		harness.setLocal('offline concurrent edit');
		const result = await harness.run();
		expect(result.conflicts).toBe(1);
		expect(harness.getCaptures()).toBe(1);
		expect(harness.appliedResolutions).toEqual({});
	});

	it('does not acknowledge a deletion while propagation is disabled', async () => {
		const harness = makeHarness([resolvedState('1', null)]);
		harness.setDeleteEnabled(false);
		await harness.run();
		expect(harness.appliedResolutions).toEqual({});
		expect(harness.getLocal()).toBe('loser');
	});

	it('does not reapply an accepted deletion after a newer restore event', async () => {
		const state = resolvedState('1', null);
		const harness = makeHarness([state]);
		harness.setLocal('restored and edited');
		harness.deletionEvents.set('note.md', {
			schemaVersion: 1, eventId: 'restore-event-a', kind: 'restore', path: 'note.md',
			contentHash: winnerHash, revision: 2, deviceId: 'device-a', createdAt: 2,
		});
		const result = await harness.run();
		expect(result.handledPaths.has('note.md')).toBe(false);
		expect(harness.getLocal()).toBe('restored and edited');
		expect(harness.getCaptures()).toBe(0);
	});
});
