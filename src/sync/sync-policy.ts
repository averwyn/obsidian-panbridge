export type ContentHash = string | null;

export type SyncAction =
	| 'skip'
	| 'upload'
	| 'download'
	| 'conflict'
	| 'record-delete';

export interface SyncState {
	baseHash: ContentHash;
	localHash: ContentHash;
	remoteHash: ContentHash;
	deletePropagationEnabled?: boolean;
}

export function resolveSyncAction({
	baseHash,
	localHash,
	remoteHash,
	deletePropagationEnabled = false,
}: SyncState): SyncAction {
	if (localHash === remoteHash) {
		return 'skip';
	}

	if (localHash === null) {
		if (
			deletePropagationEnabled &&
			baseHash !== null &&
			remoteHash === baseHash
		) {
			return 'record-delete';
		}
		return 'download';
	}

	if (remoteHash === null) {
		if (baseHash !== null && localHash !== baseHash) {
			return 'conflict';
		}

		return 'upload';
	}

	if (localHash === baseHash) {
		return 'download';
	}

	if (remoteHash === baseHash) {
		return 'upload';
	}

	return 'conflict';
}
