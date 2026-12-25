import { createMd5Accumulator, md5ArrayBuffer, md5Blocks } from '../sync/content-hash';
import { RemoteFileChangedError } from '../sync/sync-errors';
import type { RemoteSyncEntry } from '../sync/sync-planner';
import type { BaiduNetdiskClient, RemoteNetdiskFile } from './netdisk-client';

async function currentHash(client: BaiduNetdiskClient, token: string, file: RemoteNetdiskFile) {
	if (file.md5) return file.md5;
	if (file.size <= 32 * 1024 * 1024) return md5ArrayBuffer(await client.downloadFile(token, file.fileId));
	const result = createMd5Accumulator();
	for await (const chunk of client.downloadFileChunks(token, file.fileId, file.size)) result.append(chunk);
	return result.end();
}

/** Recheck the target after the slow multipart step and before publishing the new file.
 * Baidu's final create request still has a small race with other writers. */
export function createSyncUpload(
	client: BaiduNetdiskClient,
	token: string,
	root: string,
	canProbe: boolean,
) {
	const ready = new Set([root]);
	return async (relative: string, bytes: ArrayBuffer, expected?: RemoteSyncEntry) => {
		const path = root + '/' + relative;
		const parent = path.slice(0, path.lastIndexOf('/'));
		if (!expected && !ready.has(parent)) {
			await client.ensureDirectory(token, parent);
			ready.add(parent);
		}
		await client.uploadFile(token, path, bytes, md5Blocks(bytes), undefined, async () => {
			const entries = await client.listFiles(token, parent, false);
			const current = entries.find((file) => file.path === path);
			if (current?.fileId !== expected?.fileId || current?.size !== expected?.size ||
				(current && !current.md5 && !canProbe) ||
				(current && await currentHash(client, token, current) !== expected?.hash)) throw new RemoteFileChangedError();
		});
	};
}
