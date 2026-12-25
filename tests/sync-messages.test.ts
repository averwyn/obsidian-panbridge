import { describe, expect, it } from 'vitest';
import {
	formatDeletionScopeConfirmationZh,
	formatSyncDetailZh,
	formatSyncSummaryZh,
} from '../src/sync/sync-messages';

describe('Chinese sync messages', () => {
	it('explains that changed files and invalid downloads remain pending', () => {
		expect(formatSyncDetailZh('failed download note.md (LocalFileChangedError)'))
			.toBe('本地文件已变化，本次未覆盖或删除 note.md；请再次同步以重新比较。');
		expect(formatSyncDetailZh('failed download note.md (DownloadIntegrityError)'))
			.toBe('下载校验未通过，已保留本地文件 note.md；请再次同步以重新获取。');
	});
	it('formats the completion counters', () => {
		expect(formatSyncSummaryZh({
			uploaded: 2,
			downloaded: 1,
			deleted: 1,
			pendingDeletes: 2,
			conflicts: 0,
			skippedTooLarge: 0,
			failed: 0,
		})).toBe('上传 2，下载 1，删除 1，待确认删除 2，冲突 0，过大 0，失败 0。');
	});

	it('translates known detail records and preserves diagnostic suffixes', () => {
		expect(formatSyncDetailZh('verified-existing Sample dual.pdf (range unavailable)'))
			.toBe('复用本地文件 Sample dual.pdf（百度不支持分段校验）');
		expect(formatSyncDetailZh('failed download Sample.pdf (BaiduTransferError stage=download errno=-1)'))
			.toContain('下载失败 Sample.pdf');
		expect(formatSyncDetailZh('delete-recorded old.md')).toBe('已记录删除 old.md');
		expect(formatSyncDetailZh('delete-local old.md')).toBe('已移入回收站 old.md');
		expect(formatSyncDetailZh('delete-conflict old.md')).toBe('删除与修改冲突 old.md');
		expect(formatSyncDetailZh('delete-disabled old.md')).toBe('删除待确认 old.md');
		expect(formatSyncDetailZh('delete-scope-confirming old.md'))
			.toBe('正在确认传播删除范围，本次未删除 old.md');
		expect(formatSyncDetailZh('failed record-delete old.md (Error)'))
			.toBe('记录删除失败 old.md (Error)');
		expect(formatSyncDetailZh('failed delete-local old.md (Error)'))
			.toBe('移入回收站失败 old.md (Error)');
	});

	it('explains what happens after deletion scope confirmation', () => {
		expect(formatDeletionScopeConfirmationZh(2))
			.toBe('传播删除范围已确认；下次同步将处理 2 个待删除文件。');
		expect(formatDeletionScopeConfirmationZh(0))
			.toBe('传播删除范围已确认；从下次同步起会处理收到的删除记录。');
	});
});
