import type { SyncSummary } from './sync-engine';

type SummaryCounters = Omit<SyncSummary, 'details'>;

export function formatSyncSummaryZh(summary: SummaryCounters): string {
	if (summary.protected || summary.ignored) {
		return `上传 ${summary.uploaded}，下载 ${summary.downloaded}，按方向跳过 ${summary.ignored ?? 0}，需核对 ${summary.protected ?? 0}，过大 ${summary.skippedTooLarge}，失败 ${summary.failed}。`;
	}
	return `上传 ${summary.uploaded}，下载 ${summary.downloaded}，删除 ${summary.deleted}，待确认删除 ${summary.pendingDeletes}，冲突 ${summary.conflicts}，过大 ${summary.skippedTooLarge}，失败 ${summary.failed}。`;
}

export function formatDeletionScopeConfirmationZh(pendingDeletes: number): string {
	return pendingDeletes > 0
		? `传播删除范围已确认；下次同步将处理 ${pendingDeletes} 个待删除文件。`
		: '传播删除范围已确认；从下次同步起会处理收到的删除记录。';
}

export function formatSyncDetailZh(detail: string): string {
	if (detail.startsWith('protected ')) return `两端版本不同或有冲突记录，已保留两边：${detail.slice(10)}`;
	if (detail.startsWith('skip-unknown ')) return `网盘未提供内容摘要，未覆盖同名文件：${detail.slice(13)}`;
	if (detail.startsWith('ignored ')) return `按同步方向跳过或保留删除记录：${detail.slice(8)}`;
	if (detail.startsWith('upload ')) return `已上传 ${detail.slice(7)}`;
	if (detail.startsWith('download ')) return `已下载 ${detail.slice(9)}`;
	if (detail.startsWith('conflict ')) return `发现冲突 ${detail.slice(9)}`;
	if (detail.startsWith('delete-recorded ')) return `已记录删除 ${detail.slice(16)}`;
	if (detail.startsWith('delete-local ')) return `已移入回收站 ${detail.slice(13)}`;
	if (detail.startsWith('delete-conflict ')) return `删除与修改冲突 ${detail.slice(16)}`;
	if (detail.startsWith('delete-disabled ')) return `删除待确认 ${detail.slice(16)}`;
	if (detail.startsWith('delete-scope-confirming ')) {
		return `正在确认传播删除范围，本次未删除 ${detail.slice(24)}`;
	}
	if (detail.startsWith('too-large ')) return `文件过大，已跳过 ${detail.slice(10)}`;
	if (detail.startsWith('verified-existing ') && detail.endsWith(' (range unavailable)')) {
		return `复用本地文件 ${detail.slice(18, -20)}（百度不支持分段校验）`;
	}
	const changed = /^failed \S+ (.+) \(LocalFileChangedError\)$/u.exec(detail);
	const remoteChanged = /^failed \S+ (.+) \(RemoteFileChangedError\)$/u.exec(detail);
	if (remoteChanged) return `网盘文件已变化，已停止提交 ${remoteChanged[1]}。请重新预览同步。`;
	if (changed) return `本地文件已变化，本次未覆盖或删除 ${changed[1]}；请再次同步以重新比较。`;
	const invalid = /^failed \S+ (.+) \(DownloadIntegrityError\)$/u.exec(detail);
	if (invalid) return `下载校验未通过，已保留本地文件 ${invalid[1]}；请再次同步以重新获取。`;
	const failed = /^failed (upload|download|conflict|record-delete|delete-local) (.+)$/u.exec(detail);
	if (failed) {
		const action = {
			upload: '上传',
			download: '下载',
			conflict: '冲突处理',
			'record-delete': '记录删除',
			'delete-local': '移入回收站',
		}[failed[1] ?? ''];
		return `${action}失败 ${failed[2]}`;
	}
	return detail;
}
