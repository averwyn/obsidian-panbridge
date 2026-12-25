import { App, Modal, Notice, Setting } from 'obsidian';
import { buildRemoteRoot, SyncConfigurationError } from '../sync/sync-context';

export class RemoteFolderModal extends Modal {
	private saving = false;
	constructor(app: App, private readonly currentRoot: string,
		private readonly apply: (root: string) => Promise<void>) { super(app); }

	onOpen(): void {
		this.setTitle(this.currentRoot ? '切换网盘目录' : '设置网盘目录');
		this.modalEl.addClass('panbridge-modal');
		this.contentEl.addClass('panbridge-panel');
		if (this.currentRoot) new Setting(this.contentEl).setName('当前目录').setDesc(this.currentRoot);
		const parts = this.currentRoot.split('/');
		let appName = parts[2] ?? '';
		let folder = parts.slice(3).join('/') || this.app.vault.getName();
		const input = (label: string, hint: string, value: string, change: (value: string) => void) => {
			new Setting(this.contentEl).setName(label).setDesc(hint).addText((text) => {
				text.setValue(value).onChange((next) => { change(next); update(); });
				text.inputEl.setAttribute('aria-label', label);
				text.inputEl.addClass('panbridge-folder-input');
			});
		};
		input('应用名称', '与百度网盘开放平台的应用名称完全一致。', appName, (value) => { appName = value; });
		input('仓库子目录', '不同仓库请使用不同目录。同一仓库的所有设备填相同的值。', folder, (value) => { folder = value; });
		const preview = new Setting(this.contentEl).setName('网盘路径');
		this.contentEl.createEl('p', {
			text: this.currentRoot
				? '切换后暂停自动同步，重新比较本地和新目录。不会搬迁或删除旧目录中的文件。'
				: '保存仅修改本机设置。检查连接时会在百度网盘「我的应用数据」中准备目录。',
			cls: 'panbridge-hint',
		});
		const error = this.contentEl.createEl('p', { cls: 'panbridge-error', attr: { role: 'alert' } });
		const update = () => {
			error.setText('');
			try { preview.setDesc(buildRemoteRoot(appName, folder)); }
			catch { preview.setDesc('/apps/应用名称/仓库子目录'); }
		};
		update();
		const actions = new Setting(this.contentEl);
		actions.addButton((button) => button.setButtonText('取消').onClick(() => this.close()));
		actions.addButton((button) => button.setButtonText(this.currentRoot ? '确认切换' : '保存目录').setCta().onClick(async () => {
			if (this.saving) return;
			try {
				const root = buildRemoteRoot(appName, folder);
				this.saving = true;
				button.setDisabled(true);
				await this.apply(root);
				this.close();
				new Notice('目录已保存。请在同步中心检查连接并确认同步范围。');
			} catch (reason) {
				error.setText(reason instanceof SyncConfigurationError ? reason.message : '目录未保存。请等待当前任务完成后重试。');
			} finally { this.saving = false; button.setDisabled(false); }
		}));
	}
	onClose(): void { this.contentEl.empty(); }
}
