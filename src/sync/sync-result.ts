import type { SyncSummary } from './sync-engine';

export function describeSyncResult(summary: Omit<SyncSummary, 'details'>): {
	outcome: 'success' | 'partial'; headline: string;
} {
	if (summary.failed) return { outcome: 'partial', headline: `${summary.failed} 个文件同步失败，请重试` };
	if (summary.conflicts) return { outcome: 'partial', headline: `${summary.conflicts} 个冲突待处理` };
	if (summary.protected) return { outcome: 'partial', headline: `${summary.protected} 个文件需核对，已保留原件` };
	if (summary.skippedTooLarge) return { outcome: 'partial', headline: `${summary.skippedTooLarge} 个文件过大，已跳过` };
	if (summary.pendingDeletes) return { outcome: 'partial', headline: `${summary.pendingDeletes} 个删除待确认` };
	return { outcome: 'success', headline: '同步成功' };
}
