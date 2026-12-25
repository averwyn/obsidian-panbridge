import { describe, expect, it, vi } from 'vitest';
import { TFile } from 'obsidian';
import { NetdiskController } from '../src/netdisk/netdisk-controller';
import { md5ArrayBuffer } from '../src/sync/content-hash';
import type { LocalHashCache } from '../src/sync/local-hash-cache';
import type { BaiduSyncSettings } from '../src/settings';

vi.mock('obsidian', () => ({
	App: class {},
	Notice: class {},
	Modal: class {},
	TFile: class {},
	Platform: { isMobile: false },
	normalizePath: (path: string) => path,
}));

type TestFile = TFile & { bytes: ArrayBuffer };
type TestEntry = TestFile | { path: string };
interface StagedFile {
	commit(path: string, expectedHash?: string | null): Promise<void>;
	discard(): Promise<void>;
}
interface ControllerInternals {
	syncNow(): Promise<void>;
	writeVaultFile(path: string, bytes: ArrayBuffer, expectedHash?: string | null): Promise<void>;
	removeVaultFile(path: string, expectedHash?: string | null): Promise<void>;
	createRestoredVaultFile(path: string, bytes: ArrayBuffer): Promise<void>;
	stageVaultChunks(chunks: AsyncIterable<ArrayBuffer>, path: string, size: number, replaceExisting?: boolean): Promise<StagedFile>;
}

function bytes(value: string): ArrayBuffer {
	return new TextEncoder().encode(value).buffer;
}

function makeHarness() {
	const entries = new Map<string, TestEntry>();
	const cache: LocalHashCache = {};
	const removed: string[] = [];
	const createFile = (path: string, content: ArrayBuffer): TestFile => {
		const file = Object.assign(new TFile(), {
			path,
			stat: { size: content.byteLength, mtime: 100, ctime: 100 },
			bytes: content,
		});
		entries.set(path, file);
		return file;
	};
	const vault = {
		getAbstractFileByPath: (path: string) => entries.get(path) ?? null,
		readBinary: vi.fn(async (file: TestFile) => file.bytes),
		createFolder: vi.fn(async (path: string) => { entries.set(path, { path }); }),
		createBinary: async (path: string, content: ArrayBuffer) => {
			if (entries.has(path)) throw new Error('Target already exists.');
			return createFile(path, content);
		},
		modifyBinary: async (file: TestFile, content: ArrayBuffer) => {
			file.bytes = content;
			file.stat.size = content.byteLength;
			file.stat.mtime++;
		},
		appendBinary: async (file: TestFile, content: ArrayBuffer) => {
			const combined = new Uint8Array(file.bytes.byteLength + content.byteLength);
			combined.set(new Uint8Array(file.bytes));
			combined.set(new Uint8Array(content), file.bytes.byteLength);
			file.bytes = combined.buffer;
			file.stat.size = combined.byteLength;
		},
		rename: async (file: TestFile, path: string) => {
			if (entries.has(path)) throw new Error('Target already exists.');
			entries.delete(file.path);
			file.path = path;
			entries.set(path, file);
		},
		adapter: {
			stat: async (path: string) => {
				const file = entries.get(path);
				return file instanceof TFile ? file.stat : null;
			},
		},
	};
	const trashFile = vi.fn(async (file: TestFile) => {
		removed.push(file.path);
		entries.delete(file.path);
	});
	const controller = Object.assign(
		Object.create(NetdiskController.prototype) as ControllerInternals,
		{
			app: {
				vault,
				fileManager: { trashFile },
			},
			getSettings: () => ({ localHashCache: cache }),
			updateSyncStatus: () => undefined,
		},
	);
	return { controller, vault, entries, createFile, cache, removed, trashFile };
}

describe('NetdiskController guarded local writes', () => {
	it('preserves same-length edits even when cached metadata still matches', async () => {
		const harness = makeHarness();
		const file = harness.createFile('note.md', bytes('edit'));
		const expectedHash = md5ArrayBuffer(bytes('base'));
		harness.cache[file.path] = { hash: expectedHash, size: 4, mtime: 100 };

		await expect(harness.controller.writeVaultFile(
			file.path, bytes('remote'), expectedHash,
		)).rejects.toMatchObject({ name: 'LocalFileChangedError' });
		expect(file.bytes).toEqual(bytes('edit'));
		expect(harness.cache[file.path]).toBeUndefined();
	});

	it('checks the destination again after creating parent folders', async () => {
		const harness = makeHarness();
		harness.vault.createFolder.mockImplementation(async (path) => {
			harness.entries.set(path, { path });
			harness.createFile('notes/note.md', bytes('new local note'));
		});

		await expect(harness.controller.writeVaultFile(
			'notes/note.md', bytes('remote'), null,
		)).rejects.toMatchObject({ name: 'LocalFileChangedError' });
		expect((harness.entries.get('notes/note.md') as TestFile).bytes)
			.toEqual(bytes('new local note'));
	});

	it('does not recreate a file removed since planning', async () => {
		const harness = makeHarness();
		await expect(harness.controller.writeVaultFile(
			'note.md', bytes('remote'), md5ArrayBuffer(bytes('base')),
		)).rejects.toMatchObject({ name: 'LocalFileChangedError' });
		expect(harness.entries.has('note.md')).toBe(false);
	});

	it('does not overwrite a file edited while its guard read was in flight', async () => {
		const harness = makeHarness();
		const file = harness.createFile('note.md', bytes('base'));
		harness.vault.readBinary.mockImplementation(async () => {
			file.bytes = bytes('edit');
			file.stat.mtime++;
			return bytes('base');
		});

		await expect(harness.controller.writeVaultFile(
			file.path, bytes('remote'), md5ArrayBuffer(bytes('base')),
		)).rejects.toMatchObject({ name: 'LocalFileChangedError' });
		expect(file.bytes).toEqual(bytes('edit'));
	});

	it('does not treat an unreadable destination as absent', async () => {
		const harness = makeHarness();
		const file = harness.createFile('note.md', bytes('base'));
		harness.vault.readBinary.mockRejectedValue(new Error('Read denied.'));
		await expect(harness.controller.writeVaultFile(
			file.path, bytes('remote'), md5ArrayBuffer(file.bytes),
		)).rejects.toThrow('Read denied.');
		expect(file.bytes).toEqual(bytes('base'));
	});

	it('does not treat a folder at the destination as absent', async () => {
		const harness = makeHarness();
		harness.entries.set('note.md', { path: 'note.md' });
		await expect(harness.controller.writeVaultFile(
			'note.md', bytes('remote'), null,
		)).rejects.toMatchObject({ name: 'LocalFileChangedError' });
		expect(harness.entries.get('note.md')).not.toBeInstanceOf(TFile);
	});

	it('only moves the expected file contents to trash', async () => {
		const harness = makeHarness();
		const file = harness.createFile('note.md', bytes('edit'));
		await expect(harness.controller.removeVaultFile(
			file.path, md5ArrayBuffer(bytes('base')),
		)).rejects.toMatchObject({ name: 'LocalFileChangedError' });
		expect(harness.removed).toEqual([]);
		expect(harness.entries.get(file.path)).toBe(file);

		await harness.controller.removeVaultFile(file.path, md5ArrayBuffer(file.bytes));
		expect(harness.removed).toEqual(['note.md']);
	});

	it('preserves a file that appears during the streamed download', async () => {
		const harness = makeHarness();
		async function* chunks() { yield bytes('remote'); }
		const staged = await harness.controller.stageVaultChunks(chunks(), 'note.md', 6);
		const local = harness.createFile('note.md', bytes('new local note'));

		await expect(staged.commit('note.md', null))
			.rejects.toMatchObject({ name: 'LocalFileChangedError' });
		expect(harness.entries.get('note.md')).toBe(local);
		expect(local.bytes).toEqual(bytes('new local note'));
		await staged.discard();
		expect([...harness.entries.keys()]).toEqual(['note.md']);
	});

	it('writes and commits the remote contents when the expected hash still matches', async () => {
		const harness = makeHarness();
		const file = harness.createFile('note.md', bytes('base'));
		await harness.controller.writeVaultFile(
			file.path, bytes('remote'), md5ArrayBuffer(bytes('base')),
		);
		expect(file.bytes).toEqual(bytes('remote'));

		async function* chunks() { yield bytes('new remote'); }
		const staged = await harness.controller.stageVaultChunks(chunks(), 'note.md', 10);
		await staged.commit('note.md', md5ArrayBuffer(bytes('remote')));
		expect((harness.entries.get('note.md') as TestFile).bytes).toEqual(bytes('new remote'));
	});

	it('allows discard to retry cleanup after a failed streamed commit', async () => {
		const harness = makeHarness();
		async function* chunks() { yield bytes('remote'); }
		const staged = await harness.controller.stageVaultChunks(chunks(), 'note.md', 6);
		const local = harness.createFile('note.md', bytes('new local note'));
		harness.trashFile.mockRejectedValueOnce(new Error('Temporary trash failure.'));

		await expect(staged.commit('note.md', null))
			.rejects.toMatchObject({ name: 'LocalFileChangedError' });
		await staged.discard();
		expect([...harness.entries.keys()]).toEqual(['note.md']);
		expect(harness.entries.get('note.md')).toBe(local);
	});

	it('does not cache downloaded bytes against metadata from a later local edit', async () => {
		const harness = makeHarness();
		const file = harness.createFile('note.md', bytes('base'));
		harness.vault.modifyBinary = async (target) => {
			target.bytes = bytes('new edit');
			target.stat.size = target.bytes.byteLength;
			target.stat.mtime += 2;
		};

		await harness.controller.writeVaultFile(
			file.path, bytes('remote'), md5ArrayBuffer(bytes('base')),
		);
		expect(file.bytes).toEqual(bytes('new edit'));
		expect(harness.cache['note.md']).toBeUndefined();
	});

	it('does not cache a staged hash against metadata from a later local edit', async () => {
		const harness = makeHarness();
		const rename = harness.vault.rename;
		harness.vault.rename = async (file, path) => {
			await rename(file, path);
			if (path === 'note.md') {
				file.bytes = bytes('new edit');
				file.stat.size = file.bytes.byteLength;
				file.stat.mtime++;
			}
		};
		async function* chunks() { yield bytes('remote'); }
		const staged = await harness.controller.stageVaultChunks(chunks(), 'note.md', 6);

		await staged.commit('note.md', null);
		expect((harness.entries.get('note.md') as TestFile).bytes).toEqual(bytes('new edit'));
		expect(harness.cache['note.md']).toBeUndefined();
	});

	it('does not publish a deletion if a local note reappears during the remote probe', async () => {
		const harness = makeHarness();
		const hash = md5ArrayBuffer(bytes('base'));
		const append = vi.fn(async () => undefined);
		const settings = {
			localHashCache: harness.cache,
			accountId: 'test-account',
			remoteRoot: '/apps/test/vault',
			excludedPatterns: [],
			syncBaseline: { 'note.md': hash },
			deletionEventCursor: {},
			conflictResolutionCursor: {},
			deletePropagationEnabled: true,
			deletionScope: 'scope',
			confirmedDeletionScope: 'scope',
			deviceId: 'device-test',
			deviceName: 'test',
		} as unknown as BaiduSyncSettings;
		Object.assign(harness.vault, { getFiles: () => [], configDir: 'config-dir' });
		Object.assign(harness.controller, {
			getSettings: () => settings,
			saveSettings: async () => undefined,
			setSyncStatus: () => undefined,
			syncNotifier: { start: () => undefined, finish: () => undefined },
			tokenManager: { getAccessToken: async () => 'test-token' },
			client: {
				ensureDirectory: async () => undefined,
				listFiles: async () => [{ path: '/apps/test/vault/note.md', md5: null, size: 4, fileId: 'remote' }],
				downloadFile: async () => {
					harness.createFile('note.md', bytes('edit'));
					return bytes('base');
				},
			},
			deletionController: {
				prepareScope: () => 'scope',
				createEventStore: () => ({ list: async () => [], append }),
			},
			conflictController: { createRegistry: () => ({ list: async () => [] }) },
		});

		await harness.controller.syncNow();
		expect(append).not.toHaveBeenCalled();
		expect(settings.syncBaseline['note.md']).toBe(hash);
		expect((harness.entries.get('note.md') as TestFile).bytes).toEqual(bytes('edit'));
	});

	it('does not cache restored bytes against metadata from a later local edit', async () => {
		const harness = makeHarness();
		harness.vault.createBinary = async (path) => harness.createFile(path, bytes('new edit'));

		await harness.controller.createRestoredVaultFile('note.md', bytes('remote'));
		expect((harness.entries.get('note.md') as TestFile).bytes).toEqual(bytes('new edit'));
		expect(harness.cache['note.md']).toBeUndefined();
	});

	it('replaces stale success details with a safe failure explanation when the scan aborts', async () => {
		const harness = makeHarness();
		const settings = {
			lastSyncAt: 123,
			lastSyncSummary: 'old success',
			lastSyncDetails: ['old details'],
		};
		const errorOutput = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		Object.assign(harness.controller, {
			getSettings: () => settings,
			saveSettings: async () => undefined,
			setSyncStatus: () => undefined,
			syncNotifier: { start: () => undefined, finish: () => undefined },
			tokenManager: { getAccessToken: async () => { throw new Error('secret-token-in-error'); } },
		});

		try {
			await harness.controller.syncNow();
			expect(settings.lastSyncSummary).not.toBe('old success');
			expect(settings.lastSyncDetails).not.toEqual(['old details']);
			expect(settings.lastSyncDetails.join()).not.toContain('secret-token-in-error');
			expect(settings.lastSyncAt).toBe(123);
		} finally {
			errorOutput.mockRestore();
		}
	});
});
