import { describe, expect, it, vi } from 'vitest';
import { LocalChangeTracker } from '../src/sync/local-change-tracker';

describe('local changes received during sync', () => {
	it('coalesces user edits into one follow-up without reading unrelated files', async () => {
		const tracker = new LocalChangeTracker();
		tracker.changed('a.md'); tracker.changed('a.md'); tracker.changed('b.md');
		const read = vi.fn(async () => 'edit');
		expect(await tracker.consume(read)).toBe(true);
		expect(await tracker.consume(read)).toBe(false);
		expect(read).not.toHaveBeenCalled();
	});
	it.each(['downloaded', null])('ignores a plugin write or deletion whose result is unchanged (%s)', async (hash) => {
		const tracker = new LocalChangeTracker();
		tracker.changed('a.md'); tracker.written('a.md', hash);
		expect(await tracker.consume(async () => hash)).toBe(false);
		tracker.changed('a.md');
		expect(await tracker.consume(async () => hash)).toBe(false);
	});
	it('detects a user edit or recreation concurrent with the plugin mutation', async () => {
		const tracker = new LocalChangeTracker();
		tracker.changed('a.md'); tracker.written('a.md', 'downloaded');
		expect(await tracker.consume(async () => 'new user edit')).toBe(true);
		tracker.changed('a.md'); tracker.written('a.md', null);
		expect(await tracker.consume(async () => 'recreated')).toBe(true);
	});
	it('retains events that arrive during verification', async () => {
		const tracker = new LocalChangeTracker();
		tracker.changed('a.md'); tracker.written('a.md', 'downloaded');
		await tracker.consume(async () => { tracker.changed('a.md'); return 'downloaded'; });
		expect(tracker.pending).toBe(true);
		expect(await tracker.consume(async () => 'edit')).toBe(true);
	});
	it('invalidates a pending check when the user pauses automatic sync', async () => {
		const tracker = new LocalChangeTracker();
		tracker.changed('a.md'); tracker.written('a.md', 'downloaded');
		expect(await tracker.consume(async () => { tracker.clear(); return 'edit'; })).toBe(false);
		expect(tracker.pending).toBe(false);
	});
	it('conservatively rescans if the changed file cannot be read', async () => {
		const tracker = new LocalChangeTracker();
		tracker.changed('a.md'); tracker.written('a.md', 'downloaded');
		expect(await tracker.consume(async () => { throw new Error('busy'); })).toBe(true);
	});
});
