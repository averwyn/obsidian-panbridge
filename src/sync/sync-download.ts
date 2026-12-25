import { md5ArrayBuffer } from './content-hash';
import type { LocalSyncPort, RemoteSyncPort } from './sync-engine';
import type { RemoteSyncEntry } from './sync-planner';

export class DownloadIntegrityError extends Error {
	constructor() {
		super('Downloaded content does not match the scanned remote version.');
		this.name = 'DownloadIntegrityError';
	}
}

export function verifyDownloadedContent(
	actual: { hash: string; size: number },
	expected: Pick<RemoteSyncEntry, 'hash' | 'size'>,
): void {
	if (actual.size !== expected.size ||
		(expected.hash !== null && actual.hash !== expected.hash)) {
		throw new DownloadIntegrityError();
	}
}

// Verify before committing; a probe reads content without touching the target.
// https://docs.syncthing.net/users/syncing.html#blocks
export async function downloadSyncFile(options: {
	local: LocalSyncPort;
	remote: RemoteSyncPort;
	entry: RemoteSyncEntry;
	maxDownloadBytes: number;
	targetPath: string;
	expectedLocalHash: string | null;
	probeOnly?: boolean;
}): Promise<{ hash: string; size: number }> {
	const { local, remote, entry, targetPath, expectedLocalHash } = options;
	if (entry.size > options.maxDownloadBytes && local.stageChunks && remote.downloadChunks) {
		const staged = await local.stageChunks(
			remote.downloadChunks(entry.fileId, entry.size), targetPath, entry.size,
		);
		let committed = false;
		try {
			verifyDownloadedContent(staged, entry);
			if (!options.probeOnly) {
				await staged.commit(targetPath, expectedLocalHash);
				committed = true;
			}
			return { hash: staged.hash, size: staged.size };
		} finally {
			if (!committed) await staged.discard();
		}
	}
	const bytes = await remote.download(entry.fileId);
	const actual = { hash: md5ArrayBuffer(bytes), size: bytes.byteLength };
	verifyDownloadedContent(actual, entry);
	if (!options.probeOnly) await local.write(targetPath, bytes, expectedLocalHash);
	return actual;
}
