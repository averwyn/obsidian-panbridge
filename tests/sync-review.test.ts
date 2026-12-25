import { describe, expect, it, vi } from 'vitest';
import { SyncEngine } from '../src/sync/sync-engine';
import { md5ArrayBuffer } from '../src/sync/content-hash';
import type { DeletionEvent } from '../src/sync/deletion-event';
import type { ConflictState } from '../src/sync/conflict-record';

const bytes = (value: string) => new TextEncoder().encode(value).buffer;
const hash = (value: string) => md5ArrayBuffer(bytes(value));

function setup(direction: 'two-way' | 'upload-only' | 'download-only' = 'two-way') {
	const here = new Map<string, string>();
	const there = new Map<string, string>();
	const baseline: Record<string, string> = {};
	const events: DeletionEvent[] = [];
	const states: ConflictState[] = [];
	const deleted = vi.fn(async () => undefined);
	const uploaded = vi.fn(async () => undefined);
	const removed = vi.fn(async () => undefined);
	const written = vi.fn(async () => undefined);
	const download = vi.fn(async (id: string) => bytes(there.get(id)!));
	const capture = vi.fn();
	const noHashes = new Set<string>();
	const cursor: Record<string, number> = {};
	const engine = new SyncEngine({
		direction, baseline, deletionEventCursor: cursor,
		deletionPropagation: { enabled: true, deviceId: 'device-local' },
		local: {
			list: async () => [...here].map(([path, text]) => ({ path, hash: hash(text), size: bytes(text).byteLength })),
			read: async (path) => bytes(here.get(path)!),
			remove: removed, write: written,
		},
		remote: {
			list: async () => [...there].map(([path, text]) => ({
				path, fileId: path, hash: noHashes.has(path) ? null : hash(text), size: bytes(text).byteLength,
			})),
			download, upload: uploaded,
			listDeletionEvents: async () => events, recordDeletionEvent: deleted,
		},
		conflicts: { list: async () => states, capture },
	});
	const markDeleted = (path: string, content = 'old') => events.push({
		schemaVersion: 1, kind: 'delete', path, contentHash: hash(content), revision: 1,
		deviceId: 'other', eventId: 'delete-' + events.length, createdAt: 42,
	});
	return { engine, here, there, baseline, noHashes, cursor, markDeleted, events, states,
		uploaded, written, removed, deleted, capture, download };
}

describe('directional sync', () => {
	it('forgets a common version once neither side nor any recovery record has the file', async () => {
		const h = setup('upload-only');
		h.baseline['gone.md'] = hash('old');
		h.baseline['kept.md'] = hash('old');
		h.markDeleted('kept.md');
		await h.engine.run();
		expect(h.baseline).toEqual({ 'kept.md': hash('old') });
	});

	it.each(['upload-only', 'download-only'] as const)('only sends safe changes in %s', async (direction) => {
		const h = setup(direction);
		h.here.set('local.md', 'new'); h.there.set('remote.md', 'new');
		for (const name of ['changed.md', 'incoming.md', 'same.md']) h.baseline[name] = hash('old');
		h.here.set('changed.md', 'local'); h.there.set('changed.md', 'old');
		h.here.set('incoming.md', 'old'); h.there.set('incoming.md', 'remote');
		h.here.set('same.md', 'x'); h.there.set('same.md', 'x');
		h.here.set('diverged.md', 'mine'); h.there.set('diverged.md', 'theirs');
		h.there.set('trashed.md', 'old'); h.here.set('trashed.md', 'old'); h.markDeleted('trashed.md');
		const summary = await h.engine.run();
		const push = direction === 'upload-only';
		expect(h.uploaded.mock.calls.map((args: unknown[]) => args[0])).toEqual(push ? ['changed.md', 'local.md'] : []);
		expect(h.written.mock.calls.map((args: unknown[]) => args[0])).toEqual(push ? [] : ['incoming.md', 'remote.md']);
		expect(h.removed).not.toHaveBeenCalled();
		expect(h.deleted).not.toHaveBeenCalled();
		expect(h.capture).not.toHaveBeenCalled();
		expect(h.baseline['same.md']).toBe(hash('x'));
		expect(h.baseline['diverged.md']).toBeUndefined();
		expect(h.baseline[push ? 'incoming.md' : 'changed.md']).toBe(hash('old'));
		expect(summary.protected).toBe(1);
		expect(summary.conflicts).toBe(0);
		expect(h.cursor).toEqual({});
	});

	it('does not probe file bodies, restore remote-only files or apply remote resolutions while sending only', async () => {
		const h = setup('upload-only');
		h.there.set('remote.md', 'remote'); h.noHashes.add('remote.md');
		h.there.set('both.md', 'remote'); h.here.set('both.md', 'changed'); h.noHashes.add('both.md');
		h.here.set('open.md', 'mine');
		h.states.push({ status: 'open', manifest: { path: 'open.md', conflictId: 'open' }, headHashes: [], resultHashes: [] } as unknown as ConflictState);
		await h.engine.run();
		for (const spy of [h.download, h.uploaded, h.written, h.removed, h.capture]) expect(spy).not.toHaveBeenCalled();
	});

	it('does not mistake an unreadable destination for an empty one', async () => {
		const h = setup('download-only');
		h.there.set('file.md', 'remote'); h.noHashes.add('file.md');
		h.here.set('file.md', 'local');
		await h.engine.run();
		expect(h.written).not.toHaveBeenCalled();
		expect(h.baseline).toEqual({});
	});
});

describe('reviewed changes', () => {
	it.each([[2, 2, 0], [3, 12, 3], [3, 13, 0], [10, 100, 10]])(
		'checks %i possible deletions against %i common versions before a large import', async (count, total, guarded) => {
			const h = setup();
			for (let i = 0; i < total; i++) {
				const path = i + '.md';
				h.baseline[path] = hash('old');
				h.there.set(path, 'old');
				if (i >= count) h.here.set(path, 'old');
			}
			for (let i = 0; i < 100; i++) h.there.set('new-' + i, 'new');
			expect((await h.engine.preview()).bulkDeletes).toBe(guarded);
		},
	);

	it('previews both sides without probing missing hashes, modifying cursors or adopting baselines', async () => {
		const h = setup();
		h.here.set('up.md', 'a'); h.there.set('down.md', 'b');
		h.here.set('equal.md', 'c'); h.there.set('equal.md', 'c');
		h.there.set('opaque.md', 'd'); h.noHashes.add('opaque.md');
		h.here.set('collision.md', 'mine'); h.there.set('collision.md', 'theirs');
		h.cursor['absent.md'] = 3;
		const plan = await h.engine.preview();
		expect(plan.changes.map((item) => [item.path, item.action])).toEqual([
			['collision.md', 'conflict'], ['down.md', 'download'], ['opaque.md', 'verify'], ['up.md', 'upload'],
		]);
		expect(h.cursor).toEqual({ 'absent.md': 3 });
		expect(h.baseline).toEqual({});
		for (const spy of [h.download, h.uploaded, h.written, h.removed, h.capture, h.deleted]) expect(spy).not.toHaveBeenCalled();
	});

	it.each(['local', 'remote'] as const)('stops the full run before a batch of %s deletions, then accepts an exact review', async (side) => {
		const h = setup();
		for (const path of ['a.md', 'b.md', 'c.md']) {
			h.there.set(path, 'old'); h.baseline[path] = hash('old');
			if (side === 'remote') { h.here.set(path, 'old'); h.markDeleted(path); }
		}
		h.here.set('up.md', 'upload'); h.there.set('down.md', 'download'); h.noHashes.add('down.md');
		await expect(h.engine.run()).rejects.toThrow(/批量删除/);
		for (const spy of [h.download, h.uploaded, h.written, h.removed, h.capture, h.deleted]) expect(spy).not.toHaveBeenCalled();
		const review = await h.engine.preview();
		expect(review.bulkDeletes).toBe(3);
		await expect(h.engine.run(review)).resolves.toMatchObject({ deleted: 3, uploaded: 1, downloaded: 1 });
		expect(side === 'remote' ? h.removed : h.deleted).toHaveBeenCalledTimes(3);
	});

	it('rejects a stale confirmation even with the same number of paths and the same file size', async () => {
		const h = setup();
		h.here.set('up.md', 'one'); h.there.set('down.md', 'old');
		const plan = await h.engine.preview();
		h.there.set('down.md', 'new');
		await expect(h.engine.run(plan)).rejects.toThrow(/重新预览/);
		expect(h.uploaded).not.toHaveBeenCalled();
		expect(h.written).not.toHaveBeenCalled();
	});
});
