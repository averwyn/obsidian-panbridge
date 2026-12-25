import { App, Modal, Setting } from 'obsidian';
import type { BaiduSyncSettings } from '../settings';
import { buildLocalScope, filterLocalScope } from './sync-scope-model';

/** This preview scans only local paths; it is not a remote dry run. */
export class SyncScopeModal extends Modal {
	constructor(app: App, private readonly settings: BaiduSyncSettings) { super(app); }

	onOpen(): void {
		this.setTitle('本地同步范围');
		this.contentEl.addClass('panbridge-panel');
		const scope = buildLocalScope(
			this.app.vault.getFiles(), this.app.vault.configDir, this.settings.excludedPatterns,
		);
		this.contentEl.createEl('p', { text: `将参与同步 ${scope.included.length} 个文件，已排除 ${scope.excluded.length} 个文件。` });
		this.contentEl.createEl('p', {
			text: '这里只检查本地文件范围，不会联网或修改文件。尚未比较网盘，不能据此判断本轮上传、下载或删除数量。',
			cls: 'panbridge-hint',
		});
		let group: 'included' | 'excluded' = 'included';
		let query = '';
		let limit = 100;
		const controls = new Setting(this.contentEl).setName('筛选文件');
		const count = this.contentEl.createEl('p', { attr: { 'aria-live': 'polite' } });
		const list = this.contentEl.createEl('ul', { cls: 'panbridge-path-list' });
		const more = new Setting(this.contentEl);
		const render = () => {
			const paths = filterLocalScope(scope[group], query);
			list.empty();
			for (const path of paths.slice(0, limit)) list.createEl('li', { text: path });
			count.setText(paths.length ? `显示 ${Math.min(limit, paths.length)} / ${paths.length} 个文件` : '没有匹配的文件。');
			more.settingEl.toggle(paths.length > limit);
		};
		controls.addDropdown((dropdown) => dropdown
			.addOption('included', '将参与同步').addOption('excluded', '已排除')
			.onChange((value) => { group = value === 'excluded' ? 'excluded' : 'included'; limit = 100; render(); }));
		controls.addSearch((search) => search.setPlaceholder('搜索文件路径')
			.onChange((value) => { query = value; limit = 100; render(); }));
		more.addButton((button) => button.setButtonText('再显示 100 个')
			.onClick(() => { limit += 100; render(); }));
		render();
	}

	onClose(): void { this.contentEl.empty(); }
}
