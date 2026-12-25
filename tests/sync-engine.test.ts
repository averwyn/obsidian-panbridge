import { describe, expect, it } from 'vitest';
import type { DeletionEvent } from '../src/sync/deletion-event';
import { SyncEngine } from '../src/sync/sync-engine';
import { md5ArrayBuffer } from '../src/sync/content-hash';

const contentHash = (text: string) => md5ArrayBuffer(new TextEncoder().encode(text).buffer);

describe('SyncEngine', () => {
	it('uploads and downloads, then records successful hashes', async () => {
		const localBytes = new Map<string, ArrayBuffer>([
			['local.md', new TextEncoder().encode('local').buffer],
		]);
		const writes: string[] = [];
		const uploads: string[] = [];
		const baseline: Record<string, string> = {};
		const engine = new SyncEngine({
			local: {
				list: async () => [{ path: 'local.md', hash: contentHash('local'), size: 5 }],
				read: async (path) => localBytes.get(path)!,
				write: async (path) => { writes.push(path); },
			},
			remote: {
				list: async () => [{ path: 'remote.md', hash: contentHash('remote'), size: 6, fileId: '2' }],
				upload: async (path) => { uploads.push(path); },
				download: async () => new TextEncoder().encode('remote').buffer,
			},
			baseline,
		});

		await expect(engine.run()).resolves.toMatchObject({ uploaded: 1, downloaded: 1, conflicts: 0, skippedTooLarge: 0 });
		expect(uploads).toEqual(['local.md']);
		expect(writes).toEqual(['remote.md']);
		expect(baseline).toEqual({ 'local.md': contentHash('local'), 'remote.md': contentHash('remote') });
	});

	it('downloads the remote version to a conflict copy without overwriting either original', async () => {
		const writes: string[] = [];
		const engine = new SyncEngine({
			local: {
				list: async () => [{ path: 'note.md', hash: 'local-new', size: 1 }],
				read: async () => new ArrayBuffer(1),
				write: async (path) => { writes.push(path); },
			},
			remote: {
				list: async () => [{ path: 'note.md', hash: md5ArrayBuffer(new ArrayBuffer(1)), size: 1, fileId: '3' }],
				upload: async () => { writes.push('remote-overwrite'); },
				download: async () => new ArrayBuffer(1),
			},
			baseline: { 'note.md': 'old' },
			conflictPath: () => 'note.sync-conflict-Windows-20260716.md',
		});

		const summary = await engine.run();
		expect(summary.conflicts).toBe(1);
		expect(writes).toEqual(['note.sync-conflict-Windows-20260716.md']);
		expect(summary.details).toContain('conflict note.md -> note.sync-conflict-Windows-20260716.md');
	});

	it('records a baseline when identical files meet for the first time', async () => {
		const baseline: Record<string, string> = {};
		const engine = new SyncEngine({
			local: {
				list: async () => [{ path: 'same.md', hash: 'same', size: 1 }],
				read: async () => new ArrayBuffer(1),
				write: async () => undefined,
			},
			remote: {
				list: async () => [{ path: 'same.md', hash: 'same', size: 1, fileId: '4' }],
				upload: async () => undefined,
				download: async () => new ArrayBuffer(1),
			},
			baseline,
		});

		await engine.run();
		expect(baseline).toEqual({ 'same.md': 'same' });
	});

	it('uploads a local edit when the remote list omits md5 but remote content still matches the baseline', async () => {
		const uploads: string[] = [];
		const engine = new SyncEngine({
			local: {
				list: async () => [{ path: 'note.md', hash: contentHash('local-new'), size: 9 }],
				read: async () => new TextEncoder().encode('local-new').buffer,
				write: async () => undefined,
			},
			remote: {
				list: async () => [{ path: 'note.md', hash: null, size: 0, fileId: '5' }],
				upload: async (path) => { uploads.push(path); },
				download: async () => new ArrayBuffer(0),
			},
			baseline: { 'note.md': 'd41d8cd98f00b204e9800998ecf8427e' },
		});

		const summary = await engine.run();
		expect(summary).toMatchObject({ uploaded: 1, conflicts: 0 });
		expect(uploads).toEqual(['note.md']);
	});

	it('downloads and writes remote-only unknown files one at a time', async () => {
		const events: string[] = [];
		const engine = new SyncEngine({
			local: {
				list: async () => [],
				read: async () => new ArrayBuffer(0),
				write: async (path) => { events.push(`write:${path}`); },
			},
			remote: {
				list: async () => [
					{ path: 'one.pdf', hash: null, size: 1, fileId: '6' },
					{ path: 'two.pdf', hash: null, size: 1, fileId: '7' },
				],
				upload: async () => undefined,
				download: async (fileId) => {
					events.push(`download:${fileId}`);
					return new TextEncoder().encode(fileId).buffer;
				},
			},
			baseline: {},
		});

		const summary = await engine.run();
		expect(events).toEqual([
			'download:6', 'write:one.pdf',
			'download:7', 'write:two.pdf',
		]);
		expect(summary).toMatchObject({ downloaded: 2, conflicts: 0 });
	});

	it('skips a remote file above the configured download memory limit', async () => {
		let downloaded = false;
		const engine = new SyncEngine({
			local: {
				list: async () => [],
				read: async () => new ArrayBuffer(0),
				write: async () => undefined,
			},
			remote: {
				list: async () => [{ path: 'large.pdf', hash: null, size: 70_000_000, fileId: '8' }],
				upload: async () => undefined,
				download: async () => {
					downloaded = true;
					return new ArrayBuffer(0);
				},
			},
			baseline: {},
			maxDownloadBytes: 32 * 1024 * 1024,
		});

		const summary = await engine.run();
		expect(downloaded).toBe(false);
		expect(summary).toMatchObject({ downloaded: 0, skippedTooLarge: 1 });
		expect(summary.details).toContain('too-large large.pdf');
	});

	it('streams a large remote-only file into staged local storage', async () => {
		const events: string[] = [];
		const engine = new SyncEngine({
			local: {
				list: async () => [],
				read: async () => new ArrayBuffer(0),
				write: async () => undefined,
				stageChunks: async (chunks) => {
					for await (const chunk of chunks) events.push(`chunk:${new TextDecoder().decode(chunk)}`);
					return {
						hash: 'large-hash',
						size: 70_000_000,
						commit: async (path) => { events.push(`commit:${path}`); },
						discard: async () => { events.push('discard'); },
					};
				},
			},
			remote: {
				list: async () => [{ path: 'large.pdf', hash: null, size: 70_000_000, fileId: '9' }],
				upload: async () => undefined,
				download: async () => { throw new Error('whole-file download must not run'); },
				downloadChunks: async function* () {
					yield new TextEncoder().encode('one').buffer;
					yield new TextEncoder().encode('two').buffer;
				},
			},
			baseline: {},
			maxDownloadBytes: 32 * 1024 * 1024,
		});

		const summary = await engine.run();
		expect(events).toEqual(['chunk:one', 'chunk:two', 'commit:large.pdf']);
		expect(summary).toMatchObject({ downloaded: 1, skippedTooLarge: 0 });
		expect(summary.details).toContain('download large.pdf');
	});

	it('streams and discards a large missing-md5 probe when the same local file is unchanged', async () => {
		const events: string[] = [];
		const engine = new SyncEngine({
			local: {
				list: async () => [{ path: 'same.pdf', hash: 'same-hash', size: 70_000_000 }],
				read: async () => { throw new Error('whole local read must not run'); },
				write: async () => undefined,
				stageChunks: async (chunks) => {
					for await (const chunk of chunks) { void chunk; }
					return {
						hash: 'same-hash', size: 70_000_000,
						commit: async () => { events.push('commit'); },
						discard: async () => { events.push('discard'); },
					};
				},
			},
			remote: {
				list: async () => [{ path: 'same.pdf', hash: null, size: 70_000_000, fileId: 'same' }],
				upload: async () => undefined,
				download: async () => { throw new Error('whole remote read must not run'); },
				downloadChunks: async function* () { yield new ArrayBuffer(1); },
			},
			baseline: { 'same.pdf': 'same-hash' },
			maxDownloadBytes: 32 * 1024 * 1024,
		});

		const summary = await engine.run();

		expect(events).toEqual(['discard']);
		expect(summary).toMatchObject({ downloaded: 0, skippedTooLarge: 0, failed: 0 });
	});

	it('uses a whole-file GET for a missing-md5 probe below the memory limit', async () => {
		const hash = '5d41402abc4b2a76b9719d911017c592';
		let wholeFileDownloads = 0;
		const engine = new SyncEngine({
			local: {
				list: async () => [{ path: 'same.pdf', hash, size: 5 }],
				read: async () => { throw new Error('whole local read must not run'); },
				write: async () => { throw new Error('local write must not run'); },
				stageChunks: async () => {
					throw new Error('dlink range probe must not run below the memory limit');
				},
			},
			remote: {
				list: async () => [{ path: 'same.pdf', hash: null, size: 5, fileId: 'same' }],
				upload: async () => { throw new Error('upload must not run'); },
				download: async () => {
					wholeFileDownloads += 1;
					return new TextEncoder().encode('hello').buffer;
				},
				downloadChunks: () => {
					throw new Error('dlink range probe must not run below the memory limit');
				},
			},
			baseline: { 'same.pdf': hash },
			maxDownloadBytes: 32 * 1024 * 1024,
		});

		const summary = await engine.run();

		expect(wholeFileDownloads).toBe(1);
		expect(summary).toMatchObject({ downloaded: 0, uploaded: 0, failed: 0 });
	});

	it('accepts an unchanged same-size local file when Baidu rejects the missing-md5 range probe', async () => {
		const rangeError = Object.assign(new Error('range rejected'), {
			name: 'BaiduRangeResponseError', status: 403,
		});
		const engine = new SyncEngine({
			local: {
				list: async () => [{ path: 'same.pdf', hash: 'baseline-hash', size: 41_943_104 }],
				read: async () => { throw new Error('whole local read must not run'); },
				write: async () => { throw new Error('local write must not run'); },
				stageChunks: async (chunks) => {
					for await (const chunk of chunks) { void chunk; }
					throw rangeError;
				},
			},
			remote: {
				list: async () => [{ path: 'same.pdf', hash: null, size: 41_943_104, fileId: 'same' }],
				upload: async () => { throw new Error('upload must not run'); },
				download: async () => { throw new Error('whole remote read must not run'); },
				downloadChunks: () => ({
					[Symbol.asyncIterator]: () => ({
						next: async () => { throw rangeError; },
					}),
				}),
			},
			baseline: { 'same.pdf': 'baseline-hash' },
			maxDownloadBytes: 32 * 1024 * 1024,
		});

		const summary = await engine.run();

		expect(summary).toMatchObject({ downloaded: 0, uploaded: 0, failed: 0 });
		expect(summary.details).toContain('verified-existing same.pdf (range unavailable)');
	});

	it('streams a large conflict into a conflict copy', async () => {
		const commits: string[] = [];
		const engine = new SyncEngine({
			local: {
				list: async () => [{ path: 'changed.pdf', hash: 'local-new', size: 70_000_000 }],
				read: async () => new ArrayBuffer(0),
				write: async () => { throw new Error('whole-file write must not run'); },
				stageChunks: async (chunks) => {
					for await (const chunk of chunks) { void chunk; }
					return {
						hash: 'remote-new', size: 70_000_000,
						commit: async (path) => { commits.push(path); },
						discard: async () => undefined,
					};
				},
			},
			remote: {
				list: async () => [{ path: 'changed.pdf', hash: 'remote-new', size: 70_000_000, fileId: 'changed' }],
				upload: async () => undefined,
				download: async () => { throw new Error('whole-file download must not run'); },
				downloadChunks: async function* () { yield new ArrayBuffer(1); },
			},
			baseline: { 'changed.pdf': 'base' },
			conflictPath: () => 'changed.remote-conflict.pdf',
			maxDownloadBytes: 32 * 1024 * 1024,
		});

		const summary = await engine.run();

		expect(commits).toEqual(['changed.remote-conflict.pdf']);
		expect(summary).toMatchObject({ conflicts: 1, skippedTooLarge: 0, failed: 0 });
	});

	it('streams a large remote-only file even when the remote md5 is available', async () => {
		const commits: string[] = [];
		const engine = new SyncEngine({
			local: {
				list: async () => [],
				read: async () => new ArrayBuffer(0),
				write: async () => undefined,
				stageChunks: async (chunks) => {
					for await (const chunk of chunks) { void chunk; }
					return {
						hash: 'verified-hash', size: 70_000_000,
						commit: async (path) => { commits.push(path); },
						discard: async () => undefined,
					};
				},
			},
			remote: {
				list: async () => [{ path: 'known.pdf', hash: 'verified-hash', size: 70_000_000, fileId: '10' }],
				upload: async () => undefined,
				download: async () => { throw new Error('whole-file download must not run'); },
				downloadChunks: async function* () { yield new ArrayBuffer(1); },
			},
			baseline: {},
			maxDownloadBytes: 32 * 1024 * 1024,
		});

		const summary = await engine.run();
		expect(commits).toEqual(['known.pdf']);
		expect(summary).toMatchObject({ downloaded: 1, skippedTooLarge: 0 });
	});

	it('continues uploading small files when a large streamed download fails', async () => {
		const uploads: string[] = [];
		const engine = new SyncEngine({
			local: {
				list: async () => [{ path: 'small.md', hash: contentHash('small'), size: 5 }],
				read: async () => new TextEncoder().encode('small').buffer,
				write: async () => undefined,
				stageChunks: async (chunks) => {
					for await (const chunk of chunks) { void chunk; }
					throw new Error('range unavailable');
				},
			},
			remote: {
				list: async () => [{ path: 'large.pdf', hash: null, size: 70_000_000, fileId: '11' }],
				upload: async (path) => { uploads.push(path); },
				download: async () => new ArrayBuffer(0),
				downloadChunks: async function* () { yield new ArrayBuffer(1); },
			},
			baseline: {},
			maxDownloadBytes: 32 * 1024 * 1024,
		});

		const summary = await engine.run();
		expect(uploads).toEqual(['small.md']);
		expect(summary).toMatchObject({ uploaded: 1, downloaded: 0, failed: 1 });
		expect(summary.details).toContain('failed download large.pdf (Error)');
	});

	it('records a safe staged-download cause without a stack trace', async () => {
		const error = Object.assign(new Error('Binary append failed.'), {
			name: 'BinaryAppendError',
			stage: 'append-vault',
			causeName: 'TypeError',
			causeMessage: 'appendFile is not implemented',
		});
		const engine = new SyncEngine({
			baseline: {},
			maxDownloadBytes: 1,
			local: {
				list: async () => [],
				read: async () => new ArrayBuffer(0),
				write: async () => undefined,
				stageChunks: async () => { throw error; },
			},
			remote: {
				list: async () => [{ path: 'large.pdf', hash: 'a'.repeat(32), size: 2, fileId: '1' }],
				upload: async () => undefined,
				download: async () => new ArrayBuffer(0),
				downloadChunks: async function* () { yield new ArrayBuffer(2); },
			},
		});

		const summary = await engine.run();

		expect(summary.details).toContain(
			'failed download large.pdf (BinaryAppendError stage=append-vault cause=TypeError:appendFile is not implemented)',
		);
	});

	it('records the Baidu transfer stage and errno', async () => {
		const error = Object.assign(new Error('transfer failed'), {
			name: 'BaiduTransferError', stage: 'download', errno: 2,
		});
		const engine = new SyncEngine({
			baseline: {},
			local: {
				list: async () => [], read: async () => new ArrayBuffer(0), write: async () => undefined,
			},
			remote: {
				list: async () => [{ path: 'remote.pdf', hash: null, size: 1, fileId: '1' }],
				upload: async () => undefined,
				download: async () => { throw error; },
			},
		});

		const summary = await engine.run();

		expect(summary.details).toContain(
			'failed download remote.pdf (BaiduTransferError stage=download errno=2)',
		);
	});

	it('records a remote deletion event without deleting the retained remote body', async () => {
		const recorded: DeletionEvent[] = [];
		const engine = new SyncEngine({
			baseline: { 'note.md': 'a'.repeat(32) },
			deletionPropagation: {
				enabled: true,
				deviceId: 'device-windows',
				now: () => 123,
				eventId: () => 'event-delete-0001',
			},
			local: {
				list: async () => [],
				read: async () => new ArrayBuffer(0),
				write: async () => undefined,
				remove: async () => undefined,
			},
			remote: {
				list: async () => [{
					path: 'note.md',
					hash: 'a'.repeat(32),
					size: 10,
					fileId: '1',
				}],
				listDeletionEvents: async () => [],
				recordDeletionEvent: async (event) => { recorded.push(event); },
				upload: async () => { throw new Error('retained body must not be overwritten'); },
				download: async () => { throw new Error('retained body must not be downloaded'); },
			},
		});

		const summary = await engine.run();

		expect(recorded).toEqual([{
			schemaVersion: 1,
			eventId: 'event-delete-0001',
			kind: 'delete',
			path: 'note.md',
			contentHash: 'a'.repeat(32),
			revision: 1,
			deviceId: 'device-windows',
			createdAt: 123,
		}]);
		expect(summary).toMatchObject({ deleted: 1, pendingDeletes: 0, failed: 0 });
		expect(summary.details).toContain('delete-recorded note.md');
	});

	it('moves an unchanged local copy to trash when another device deleted it', async () => {
		const removed: string[] = [];
		const engine = new SyncEngine({
			baseline: { 'note.md': 'a'.repeat(32) },
			deletionPropagation: {
				enabled: true,
				deviceId: 'device-android',
				now: () => 456,
				eventId: () => 'unused-event-id',
			},
			local: {
				list: async () => [{ path: 'note.md', hash: 'a'.repeat(32), size: 10 }],
				read: async () => new ArrayBuffer(0),
				write: async () => undefined,
				remove: async (path) => { removed.push(path); },
			},
			remote: {
				list: async () => [{
					path: 'note.md',
					hash: 'a'.repeat(32),
					size: 10,
					fileId: '1',
				}],
				listDeletionEvents: async () => [{
					schemaVersion: 1,
					eventId: 'event-delete-0001',
					kind: 'delete',
					path: 'note.md',
					contentHash: 'a'.repeat(32),
					revision: 1,
					deviceId: 'device-windows',
					createdAt: 123,
				}],
				recordDeletionEvent: async () => undefined,
				upload: async () => { throw new Error('must not upload'); },
				download: async () => { throw new Error('must not download'); },
			},
		});

		const summary = await engine.run();

		expect(removed).toEqual(['note.md']);
		expect(summary).toMatchObject({ deleted: 1, pendingDeletes: 0, conflicts: 0 });
		expect(summary.details).toContain('delete-local note.md');
	});

	it('reports a received deletion as scope confirmation on the first protected sync', async () => {
		const removed: string[] = [];
		const engine = new SyncEngine({
			baseline: { 'note.md': 'a'.repeat(32) },
			deletionPropagation: {
				enabled: false,
				scopeConfirmationPending: true,
				deviceId: 'device-android',
			},
			local: {
				list: async () => [{ path: 'note.md', hash: 'a'.repeat(32), size: 10 }],
				read: async () => new ArrayBuffer(0),
				write: async () => undefined,
				remove: async (path) => { removed.push(path); },
			},
			remote: {
				list: async () => [{
					path: 'note.md',
					hash: 'a'.repeat(32),
					size: 10,
					fileId: '1',
				}],
				listDeletionEvents: async () => [{
					schemaVersion: 1,
					eventId: 'event-delete-0001',
					kind: 'delete',
					path: 'note.md',
					contentHash: 'a'.repeat(32),
					revision: 1,
					deviceId: 'device-windows',
					createdAt: 123,
				}],
				recordDeletionEvent: async () => undefined,
				upload: async () => { throw new Error('must not upload'); },
				download: async () => { throw new Error('must not download'); },
			},
		});

		const summary = await engine.run();

		expect(removed).toEqual([]);
		expect(summary).toMatchObject({ deleted: 0, pendingDeletes: 1, failed: 0 });
		expect(summary.details).toContain('delete-scope-confirming note.md');
		expect(summary.details).not.toContain('delete-disabled note.md');
	});

	it('preserves a modified local file when it conflicts with a deletion event', async () => {
		const removed: string[] = [];
		const uploads: string[] = [];
		const engine = new SyncEngine({
			baseline: { 'note.md': 'a'.repeat(32) },
			deletionPropagation: {
				enabled: true,
				deviceId: 'device-android',
				now: () => 456,
				eventId: () => 'unused-event-id',
			},
			local: {
				list: async () => [{ path: 'note.md', hash: 'b'.repeat(32), size: 11 }],
				read: async () => new ArrayBuffer(0),
				write: async () => undefined,
				remove: async (path) => { removed.push(path); },
			},
			remote: {
				list: async () => [{
					path: 'note.md',
					hash: 'a'.repeat(32),
					size: 10,
					fileId: '1',
				}],
				listDeletionEvents: async () => [{
					schemaVersion: 1,
					eventId: 'event-delete-0001',
					kind: 'delete',
					path: 'note.md',
					contentHash: 'a'.repeat(32),
					revision: 1,
					deviceId: 'device-windows',
					createdAt: 123,
				}],
				recordDeletionEvent: async () => undefined,
				upload: async (path) => { uploads.push(path); },
				download: async () => new ArrayBuffer(0),
			},
		});

		const summary = await engine.run();

		expect(removed).toEqual([]);
		expect(uploads).toEqual([]);
		expect(summary.conflicts).toBe(1);
		expect(summary.details).toContain('delete-conflict note.md');
	});

	it('does not resurrect a tombstoned remote file whose list entry has no md5', async () => {
		const writes: string[] = [];
		const engine = new SyncEngine({
			baseline: { 'note.pdf': 'a'.repeat(32) },
			deletionPropagation: {
				enabled: true,
				deviceId: 'device-android',
			},
			local: {
				list: async () => [],
				read: async () => new ArrayBuffer(0),
				write: async (path) => { writes.push(path); },
				remove: async () => undefined,
			},
			remote: {
				list: async () => [{
					path: 'note.pdf',
					hash: null,
					size: 70_000_000,
					fileId: '1',
				}],
				listDeletionEvents: async () => [{
					schemaVersion: 1,
					eventId: 'event-delete-0001',
					kind: 'delete',
					path: 'note.pdf',
					contentHash: 'a'.repeat(32),
					revision: 1,
					deviceId: 'device-windows',
					createdAt: 123,
				}],
				recordDeletionEvent: async () => undefined,
				upload: async () => undefined,
				download: async () => { throw new Error('tombstoned body must not be downloaded'); },
			},
			maxDownloadBytes: 32 * 1024 * 1024,
		});

		const summary = await engine.run();

		expect(writes).toEqual([]);
		expect(summary).toMatchObject({ downloaded: 0, skippedTooLarge: 0, failed: 0 });
	});

	it('hash-probes a missing-md5 deletion candidate without restoring it first', async () => {
		const writes: string[] = [];
		const recorded: DeletionEvent[] = [];
		const baselineHash = 'd41d8cd98f00b204e9800998ecf8427e';
		const engine = new SyncEngine({
			baseline: { 'note.md': baselineHash },
			deletionPropagation: {
				enabled: true,
				deviceId: 'device-windows',
				now: () => 123,
				eventId: () => 'event-delete-0001',
			},
			local: {
				list: async () => [],
				read: async () => new ArrayBuffer(0),
				write: async (path) => { writes.push(path); },
				remove: async () => undefined,
			},
			remote: {
				list: async () => [{
					path: 'note.md',
					hash: null,
					size: 0,
					fileId: '1',
				}],
				listDeletionEvents: async () => [],
				recordDeletionEvent: async (event) => { recorded.push(event); },
				upload: async () => undefined,
				download: async () => new ArrayBuffer(0),
			},
		});

		const summary = await engine.run();

		expect(writes).toEqual([]);
		expect(recorded).toHaveLength(1);
		expect(recorded[0]).toMatchObject({
			kind: 'delete',
			path: 'note.md',
			contentHash: baselineHash,
		});
		expect(summary).toMatchObject({ deleted: 1, downloaded: 0, failed: 0 });
	});

	it('discards a streamed missing-md5 deletion probe instead of committing it', async () => {
		const stagedActions: string[] = [];
		const recorded: DeletionEvent[] = [];
		const baselineHash = 'a'.repeat(32);
		const size = 70_000_000;
		const engine = new SyncEngine({
			baseline: { 'note.pdf': baselineHash },
			maxDownloadBytes: 32 * 1024 * 1024,
			deletionPropagation: {
				enabled: true,
				deviceId: 'device-android',
				now: () => 123,
				eventId: () => 'event-delete-0001',
			},
			local: {
				list: async () => [],
				read: async () => new ArrayBuffer(0),
				write: async () => undefined,
				remove: async () => undefined,
				stageChunks: async () => ({
					hash: baselineHash,
					size,
					commit: async () => { stagedActions.push('commit'); },
					discard: async () => { stagedActions.push('discard'); },
				}),
			},
			remote: {
				list: async () => [{
					path: 'note.pdf',
					hash: null,
					size,
					fileId: '1',
				}],
				listDeletionEvents: async () => [],
				recordDeletionEvent: async (event) => { recorded.push(event); },
				upload: async () => undefined,
				download: async () => { throw new Error('whole download must not run'); },
				downloadChunks: async function* () { yield new ArrayBuffer(1); },
			},
		});

		const summary = await engine.run();

		expect(stagedActions).toEqual(['discard']);
		expect(recorded).toHaveLength(1);
		expect(summary).toMatchObject({ deleted: 1, downloaded: 0, failed: 0 });
	});
});
