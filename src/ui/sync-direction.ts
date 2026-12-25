import { Notice, type Setting, type DropdownComponent } from 'obsidian';
import type BaiduSyncPlugin from '../main';
import { directions, isDirection, type SyncDirection } from '../sync/sync-review';

export const directionHints: Record<SyncDirection, string> = {
	'two-way': '接收和发送修改。两端都改过时，先归档两个版本。',
	'upload-only': '本机 → 网盘。不下载、不传播删除，跳过网盘已改的文件。',
	'download-only': '网盘 → 本机。不上传、不传播删除，跳过本机已改的文件。',
};

export function addDirectionControl(setting: Setting,
	host: Pick<BaiduSyncPlugin, 'settings' | 'changeSyncDirection' | 'isSyncRunning'>,
) {
	let control: DropdownComponent;
	const refresh = (busy = false) => {
		const direction = host.settings.syncDirection;
		control.setValue(direction).setDisabled(busy || host.isSyncRunning());
		setting.setDesc(directionHints[direction]);
	};
	setting.setName('同步方向').addDropdown((dropdown) => {
		control = dropdown;
		for (const [value, label] of Object.entries(directions)) dropdown.addOption(value, label);
		dropdown.onChange(async (value) => {
			if (!isDirection(value) || host.isSyncRunning()) { refresh(); return; }
			control.setDisabled(true);
			try {
				await host.changeSyncDirection(value);
			} catch {
				new Notice('同步方向未保存，已保留原设置。');
			} finally { refresh(); }
		});
	});
	refresh();
	return refresh;
}
