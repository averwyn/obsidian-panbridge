import { describe, expect, it, vi } from 'vitest';
import {
	prepareDeletedFileRestore,
	type DeletedFileRestoreRequest,
} from '../src/netdisk/deleted-file-restore-preparer';
import type { StagedLocalFile } from '../src/sync/sync-engine';

const request: DeletedFileRestoreRequest = {
	accessToken: 'token',
	path: 'notes/restored.md',
	fileId: '11',
	size: 5,
	expectedHash: '5d41402abc4b2a76b9719d911017c592',
};

describe('prepareDeletedFileRestore', () => {
	it('prepares an in-memory download below the platform limit', async () => {
		const bytes = new TextEncoder().encode('hello').buffer;
		const create = vi.fn(async () => undefined);
		const stage = vi.fn(async () => {
			throw new Error('unexpected stage');
		});
		const prepared = await prepareDeletedFileRestore(request, {
			maxDownloadBytes: 10,
			download: async () => bytes,
			stage,
			create,
		});

		expect(prepared).toMatchObject({
			hash: request.expectedHash,
			size: request.size,
		});
		expect(stage).not.toHaveBeenCalled();
		await prepared.commit(request.path);
		expect(create).toHaveBeenCalledWith(
			request.path,
			bytes,
			request.expectedHash,
		);
	});

	it('uses staged chunks above the platform limit', async () => {
		const staged: StagedLocalFile = {
			hash: request.expectedHash,
			size: request.size,
			commit: vi.fn(async () => undefined),
			discard: vi.fn(async () => undefined),
		};
		const download = vi.fn(async () => new ArrayBuffer(0));

		await expect(prepareDeletedFileRestore(request, {
			maxDownloadBytes: 4,
			download,
			stage: async () => staged,
			create: async () => undefined,
		})).resolves.toBe(staged);
		expect(download).not.toHaveBeenCalled();
	});

	it('rejects downloaded content that does not match retained metadata', async () => {
		const create = vi.fn(async () => undefined);

		await expect(prepareDeletedFileRestore(request, {
			maxDownloadBytes: 10,
			download: async () => new TextEncoder().encode('wrong').buffer,
			stage: async () => {
				throw new Error('unexpected stage');
			},
			create,
		})).rejects.toThrow('did not match');
		expect(create).not.toHaveBeenCalled();
	});
});
