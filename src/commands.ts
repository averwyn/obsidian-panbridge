import type BaiduSyncPlugin from './main';

export function registerCommands(plugin: BaiduSyncPlugin): void {
	plugin.addCommand({
		id: 'preview-sync',
		name: '预览同步',
		callback: () => plugin.previewSync(),
	});
	plugin.addCommand({
		id: 'open-sync-center',
		name: '打开同步中心',
		callback: () => plugin.openSyncCenter(),
	});
	plugin.addCommand({
		id: 'preview-sync-scope',
		name: '预览同步范围',
		callback: async () => showSyncPreview(plugin),
	});
	plugin.addCommand({
		id: 'sync-now',
		name: '立即同步',
		callback: () => plugin.syncNow(),
	});
	plugin.addCommand({
		id: 'restore-deleted-file',
		name: '恢复已删除文件',
		callback: () => plugin.restoreDeletedFile(),
	});
	plugin.addCommand({
		id: 'manage-sync-conflicts',
		name: '处理同步冲突',
		callback: () => plugin.manageSyncConflicts(),
	});
}

export async function showSyncPreview(plugin: BaiduSyncPlugin): Promise<void> {
	plugin.previewSyncScope();
}
