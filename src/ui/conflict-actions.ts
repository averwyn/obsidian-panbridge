import type {
	ConflictDecision,
	ConflictHead,
	ConflictState,
} from '../sync/conflict-record';

export type ConflictAction =
	| {
		kind: 'use-version';
		label: string;
		selectedHash: string;
		decision: Extract<ConflictDecision, 'keep-local' | 'keep-remote'>;
	}
	| {
		kind: 'keep-both';
		label: string;
		selectedHash: string;
		alternateHash: string;
	}
	| { kind: 'use-current-as-merged'; label: string }
	| { kind: 'accept-delete'; label: string }
	| { kind: 'restore-version'; label: string; selectedHash: string }
	| { kind: 'save-version-as'; label: string; selectedHash: string };

export function buildConflictActions(
	state: ConflictState,
): ConflictAction[] {
	const versions = state.headHashes.map((hash) => ({
		hash,
		head: latestHeadForHash(state.heads, hash),
	}));
	if (state.manifest.kind === 'delete-modify') {
		return [
			{
				kind: 'accept-delete',
				label: '接受删除',
			},
			...versions.flatMap(({ hash, head }) => {
				const version = describeVersion(hash, head);
				return [
					{
						kind: 'restore-version' as const,
						label: `恢复 ${version}`,
						selectedHash: hash,
					},
					{
						kind: 'save-version-as' as const,
						label: `保留删除并另存 ${version}`,
						selectedHash: hash,
					},
				];
			}),
		];
	}

	const actions: ConflictAction[] = versions.map(({ hash, head }) => ({
		kind: 'use-version',
		label: `使用 ${describeVersion(hash, head)}`,
		selectedHash: hash,
		decision: head?.source === 'local' ? 'keep-local' : 'keep-remote',
	}));
	if (versions.length === 2) {
		const first = versions[0]!;
		const second = versions[1]!;
		for (const [selected, alternate] of [
			[first, second],
			[second, first],
		] as const) {
			actions.push({
				kind: 'keep-both',
				label:
					`以 ${describeVersion(selected.hash, selected.head)} 为正文，` +
					`另存 ${describeVersion(alternate.hash, alternate.head)}`,
				selectedHash: selected.hash,
				alternateHash: alternate.hash,
			});
		}
	}
	actions.push({
		kind: 'use-current-as-merged',
		label: '使用当前本地文件作为手动合并结果',
	});
	return actions;
}

function latestHeadForHash(
	heads: ConflictHead[],
	hash: string,
): ConflictHead | undefined {
	return heads
		.filter((head) => head.contentHash === hash)
		.sort((a, b) =>
			a.createdAt - b.createdAt ||
			a.eventId.localeCompare(b.eventId))
		.at(-1);
}

function describeVersion(
	hash: string,
	head: ConflictHead | undefined,
): string {
	if (!head) return `版本 ${hash.slice(0, 8)}`;
	const source = head.source === 'local'
		? '本地'
		: head.source === 'remote'
			? '网盘'
			: '已解决';
	const device = head.deviceName ?? head.deviceId.slice(0, 16);
	return `${source}版本 ${device} · ${hash.slice(0, 8)}`;
}
