import { md5ArrayBuffer } from '../sync/content-hash';
import type { StagedLocalFile } from '../sync/sync-engine';

export interface DeletedFileRestoreRequest {
	accessToken: string;
	path: string;
	fileId: string;
	size: number;
	expectedHash: string;
}

interface DeletedFileRestorePreparationOptions {
	maxDownloadBytes: number;
	download(request: DeletedFileRestoreRequest): Promise<ArrayBuffer>;
	stage(request: DeletedFileRestoreRequest): Promise<StagedLocalFile>;
	create(path: string, bytes: ArrayBuffer, hash: string): Promise<void>;
}

export async function prepareDeletedFileRestore(
	request: DeletedFileRestoreRequest,
	options: DeletedFileRestorePreparationOptions,
): Promise<StagedLocalFile> {
	if (
		!Number.isSafeInteger(options.maxDownloadBytes) ||
		options.maxDownloadBytes < 0
	) {
		throw new Error('The restore download limit is invalid.');
	}
	if (request.size > options.maxDownloadBytes) {
		const staged = await options.stage(request);
		if (
			staged.size !== request.size ||
			staged.hash !== request.expectedHash
		) {
			await staged.discard();
			throw new Error('The retained remote file did not match its metadata.');
		}
		return staged;
	}

	const bytes = await options.download(request);
	const hash = md5ArrayBuffer(bytes);
	if (
		bytes.byteLength !== request.size ||
		hash !== request.expectedHash
	) {
		throw new Error('The retained remote file did not match its metadata.');
	}
	let active = true;
	return {
		hash,
		size: bytes.byteLength,
		commit: async (path) => {
			if (!active) throw new Error('The prepared restore is no longer available.');
			await options.create(path, bytes, hash);
			active = false;
		},
		discard: async () => {
			active = false;
		},
	};
}
