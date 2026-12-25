import { describe, expect, it, vi } from 'vitest';
import { md5ArrayBuffer } from '../src/sync/content-hash';
import type { DeletionEvent } from '../src/sync/deletion-event';
import { SyncEngine, type StagedLocalFile } from '../src/sync/sync-engine';

const bytes = (text: string) => new TextEncoder().encode(text).buffer;
const hash = (text: string) => md5ArrayBuffer(bytes(text));

function fixture(localContent: string | null = 'base', remoteContent = 'next') {
	let current = localContent;
	const baseline: Record<string, string> = localContent === null ? {} : { 'note.md': hash('base') };
	const cursor: Record<string, number> = {};
	const write = vi.fn(async (_path: string, data: ArrayBuffer, expected?: string | null) => {
		check(expected);
		current = new TextDecoder().decode(data);
	});
	const remove = vi.fn(async (_path: string, expected?: string | null) => {
		check(expected);
		current = null;
	});
	function check(expected: string | null | undefined) {
		if (expected !== undefined && (current === null ? null : hash(current)) !== expected) {
			throw Object.assign(new Error('Local file changed.'), { name: 'LocalFileChangedError' });
		}
	}
	const upload = vi.fn(async () => undefined);
	const download = vi.fn(async () => bytes(remoteContent));
	const local = {
		list: async () => localContent === null ? [] : [{ path: 'note.md', hash: hash(localContent), size: bytes(localContent).byteLength }],
		read: async () => bytes(current!),
		write,
		remove,
	};
	const remote = {
		list: async () => [{ path: 'note.md', hash: hash(remoteContent), size: bytes(remoteContent).byteLength, fileId: 'remote' }],
		download,
		upload,
	};
	return {
		local, remote, baseline, cursor, write, upload, download,
		get current() { return current; },
		set current(value: string | null) { current = value; },
		engine: (extra: Partial<ConstructorParameters<typeof SyncEngine>[0]> = {}) => new SyncEngine({
			local, remote, baseline, deletionEventCursor: cursor, ...extra,
		}),
	};
}

describe('sync transfer integrity', () => {
	it('defers an upload when the source changes after scanning without advancing its baseline', async () => {
		const f = fixture('edit', 'base');
		f.current = 'new edit';
		const summary = await f.engine().run();
		expect(f.upload).not.toHaveBeenCalled();
		expect(f.baseline['note.md']).toBe(hash('base'));
		expect(summary.failed).toBe(1);
	});

	it('rejects a same-size corrupt download before replacing the local file', async () => {
		const f = fixture();
		f.download.mockResolvedValue(bytes('oops'));
		const summary = await f.engine().run();
		expect(f.current).toBe('base');
		expect(f.write).not.toHaveBeenCalled();
		expect(f.baseline['note.md']).toBe(hash('base'));
		expect(summary).toMatchObject({ downloaded: 0, failed: 1 });
	});

	it('rejects a truncated missing-hash download before creating a file', async () => {
		const f = fixture(null);
		const summary = await f.engine({ remote: {
			...f.remote,
			list: async () => [{ path: 'note.md', hash: null, size: 20, fileId: 'remote' }],
		} }).run();
		expect(f.current).toBeNull();
		expect(f.baseline).toEqual({});
		expect(summary).toMatchObject({ downloaded: 0, failed: 1 });
	});

	it.each(['edit', null])('preserves a local change during a normal download: %s', async (change) => {
		const f = fixture();
		f.download.mockImplementation(async () => {
			f.current = change;
			return bytes('next');
		});
		const summary = await f.engine().run();
		expect(f.current).toBe(change);
		expect(f.baseline['note.md']).toBe(hash('base'));
		expect(summary).toMatchObject({ downloaded: 0, failed: 1 });
	});

	it('preserves a newly created local file while probing a remote-only unknown hash', async () => {
		const f = fixture(null);
		f.download.mockImplementation(async () => {
			f.current = 'new local';
			return bytes('next');
		});
		const summary = await f.engine({ remote: {
			...f.remote,
			list: async () => [{ path: 'note.md', hash: null, size: 4, fileId: 'remote' }],
		} }).run();
		expect(f.current).toBe('new local');
		expect(f.baseline).toEqual({});
		expect(summary).toMatchObject({ downloaded: 0, failed: 1 });
	});

	it('passes the scanned local version into deletion and leaves the cursor pending on a change', async () => {
		const f = fixture('base', 'base');
		const event: DeletionEvent = { schemaVersion: 1, eventId: 'delete-device-0001', kind: 'delete', path: 'note.md', contentHash: hash('base'), revision: 1, deviceId: 'other', createdAt: 1 };
		f.current = 'edit';
		const summary = await f.engine({
			deletionPropagation: { enabled: true, deviceId: 'this-device' },
			remote: { ...f.remote, listDeletionEvents: async () => [event] },
		}).run();
		expect(f.current).toBe('edit');
		expect(f.cursor).toEqual({});
		expect(summary).toMatchObject({ deleted: 0, failed: 1 });
	});

	it.each(['wrong hash', 'changed destination', 'commit failure'])('discards staged data without changing the baseline on %s', async (failure) => {
		const f = fixture();
		const discard = vi.fn(async () => undefined);
		const staged: StagedLocalFile = {
			hash: hash(failure === 'wrong hash' ? 'oops' : 'next'), size: 4,
			commit: vi.fn(async (path: string, expected?: string | null) => {
				if (failure === 'commit failure') throw new Error('rename failed');
				await f.write(path, bytes('next'), expected);
			}),
			discard,
		};
		const summary = await f.engine({
			maxDownloadBytes: 1,
			local: { ...f.local, stageChunks: async () => {
				if (failure === 'changed destination') f.current = 'edit';
				return staged;
			} },
			remote: { ...f.remote, downloadChunks: async function* () { yield bytes('next'); } },
		}).run();
		expect(f.current).toBe(failure === 'changed destination' ? 'edit' : 'base');
		expect(discard).toHaveBeenCalledOnce();
		expect(f.baseline['note.md']).toBe(hash('base'));
		expect(summary).toMatchObject({ downloaded: 0, failed: 1 });
	});
});
