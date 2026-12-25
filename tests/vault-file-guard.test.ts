import { describe, expect, it, vi } from 'vitest';
import { TFile } from 'obsidian';
import { getVaultFileHash } from '../src/netdisk/vault-file-guard';
import { md5ArrayBuffer } from '../src/sync/content-hash';
import type { LocalHashCache } from '../src/sync/local-hash-cache';

vi.mock('obsidian', () => ({ TFile: class {} }));

function makeHarness() {
	const bytes = new TextEncoder().encode('base').buffer;
	const file = Object.assign(new TFile(), {
		path: 'note.md',
		stat: { size: 4, mtime: 100, ctime: 100 },
	});
	let indexed: TFile | null = file;
	const vault = {
		getAbstractFileByPath: () => indexed,
		readBinary: vi.fn(async () => bytes),
	};
	const cache: LocalHashCache = {};
	return { bytes, file, vault, cache, replace: (next: TFile | null) => { indexed = next; } };
}

describe('getVaultFileHash', () => {
	it('caches a stable read and reuses it on the next unchanged scan', async () => {
		const { bytes, file, vault, cache } = makeHarness();
		const result = { hash: md5ArrayBuffer(bytes), size: 4 };
		await expect(getVaultFileHash(vault, file, cache)).resolves.toEqual(result);
		expect(cache['note.md']).toEqual({ ...result, mtime: 100 });
		vault.readBinary.mockRejectedValue(new Error('Unexpected reread.'));
		await expect(getVaultFileHash(vault, file, cache)).resolves.toEqual(result);
	});

	it('rejects an edit during read instead of associating old bytes with new metadata', async () => {
		const { bytes, file, vault, cache } = makeHarness();
		cache['note.md'] = { hash: 'obsolete', size: 4, mtime: 99 };
		vault.readBinary.mockImplementation(async () => {
			file.stat.mtime++;
			return bytes;
		});

		await expect(getVaultFileHash(vault, file, cache))
			.rejects.toMatchObject({ name: 'LocalFileChangedError' });
		expect(cache['note.md']).toBeUndefined();
	});

	it.each(['removed', 'replaced'] as const)('rejects a file %s during read', async (change) => {
		const harness = makeHarness();
		harness.vault.readBinary.mockImplementation(async () => {
			harness.replace(change === 'removed' ? null : Object.assign(new TFile(), {
				path: 'note.md', stat: { ...harness.file.stat },
			}));
			return harness.bytes;
		});

		await expect(getVaultFileHash(harness.vault, harness.file, harness.cache))
			.rejects.toMatchObject({ name: 'LocalFileChangedError' });
		expect(harness.cache['note.md']).toBeUndefined();
	});

	it('propagates read failures and removes the obsolete cached hash', async () => {
		const { file, vault, cache } = makeHarness();
		cache['note.md'] = { hash: 'obsolete', size: 4, mtime: 99 };
		vault.readBinary.mockRejectedValue(new Error('Read failed.'));

		await expect(getVaultFileHash(vault, file, cache)).rejects.toThrow('Read failed.');
		expect(cache['note.md']).toBeUndefined();
	});
});
