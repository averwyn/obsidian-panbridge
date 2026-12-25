import { TFile, type Vault } from 'obsidian';
import { md5ArrayBuffer } from '../sync/content-hash';
import { getCachedLocalHash, type LocalHashCache } from '../sync/local-hash-cache';
import { LocalFileChangedError } from '../sync/sync-errors';

type VaultFileReader = Pick<Vault, 'getAbstractFileByPath' | 'readBinary'>;
interface FileSnapshot {
	path: string;
	size: number;
	mtime: number;
}

function snapshot(file: TFile): FileSnapshot {
	return { path: file.path, size: file.stat.size, mtime: file.stat.mtime };
}

function assertUnchanged(vault: VaultFileReader, file: TFile, before: FileSnapshot): void {
	if (
		vault.getAbstractFileByPath(before.path) !== file ||
		file.path !== before.path ||
		file.stat.size !== before.size ||
		file.stat.mtime !== before.mtime
	) throw new LocalFileChangedError();
}

/** Cache a read only against the metadata captured before it began. */
export async function getVaultFileHash(
	vault: VaultFileReader,
	file: TFile,
	cache: LocalHashCache,
): Promise<{ hash: string; size: number }> {
	const before = snapshot(file);
	const cached = getCachedLocalHash(cache, before.path, before.size, before.mtime);
	if (cached !== null) return { hash: cached, size: before.size };
	try {
		const bytes = await vault.readBinary(file);
		assertUnchanged(vault, file, before);
		if (bytes.byteLength !== before.size) throw new LocalFileChangedError();
		const hash = md5ArrayBuffer(bytes);
		cache[before.path] = { hash, size: before.size, mtime: before.mtime };
		return { hash, size: before.size };
	} catch (error) {
		delete cache[before.path];
		throw error;
	}
}

/**
 * Re-read content immediately before invoking the mutation. This narrows the
 * read/write race; Obsidian's binary write and rename APIs are not atomic CAS.
 * undefined preserves the explicit conflict/restore flows' existing semantics.
 */
export async function withExpectedVaultFile<T>(
	vault: VaultFileReader,
	cache: LocalHashCache,
	path: string,
	expectedHash: string | null | undefined,
	mutate: (file: TFile | null) => Promise<T>,
): Promise<T> {
	const existing = vault.getAbstractFileByPath(path);
	try {
		if (existing !== null && !(existing instanceof TFile)) {
			if (expectedHash !== undefined) throw new LocalFileChangedError();
			throw new Error('A local folder blocks the target file path.');
		}
		if (expectedHash !== undefined) {
			if (expectedHash === null) {
				if (existing !== null) throw new LocalFileChangedError();
			} else {
				if (!(existing instanceof TFile)) throw new LocalFileChangedError();
				const before = snapshot(existing);
				const bytes = await vault.readBinary(existing);
				assertUnchanged(vault, existing, before);
				if (bytes.byteLength !== before.size || md5ArrayBuffer(bytes) !== expectedHash) {
					throw new LocalFileChangedError();
				}
			}
		}
	} catch (error) {
		delete cache[path];
		throw error;
	}
	delete cache[path];
	return mutate(existing);
}
