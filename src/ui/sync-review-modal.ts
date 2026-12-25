import { App, Modal, Setting, type ButtonComponent } from 'obsidian';
import { directions, mayDelete, type SyncChange, type SyncReview } from '../sync/sync-review';

const labels: Record<SyncChange['action'], string> = {
	upload: '上传', download: '下载', conflict: '冲突，保留版本',
	'record-delete': '向其他设备传播删除', 'delete-local': '移除本地副本',
	'delete-conflict': '归档修改并移除本地副本', 'skip-delete-disabled': '跳过删除记录',
	'skip-too-large': '过大，跳过', 'skip-direction': '反向变化，跳过',
	'skip-unknown': '缺少网盘摘要，保留两边', protected: '版本有分歧，保留两边',
	managed: '核对已有冲突与处理结果', 'managed-delete': '根据冲突记录可能移除本地副本',
	verify: '下载校验后再比较', 'verify-delete': '校验后可能传播删除',
};

function group(item: SyncChange): string {
	if (mayDelete(item)) return '删除';
	if (item.action === 'upload' || item.action === 'download') return labels[item.action];
	if (item.action === 'verify') return '待校验';
	if (['managed', 'conflict', 'protected', 'skip-unknown'].includes(item.action)) return '需核对';
	return '跳过';
}

function sizeLabel(size: number): string {
	if (size < 1024) return size + ' B';
	return size < 1024 * 1024 ? (size / 1024).toFixed(1) + ' KiB' : (size / 1048576).toFixed(1) + ' MiB';
}

export class SyncReviewModal extends Modal {
	accepted = false;

	constructor(app: App, private readonly review: SyncReview, private readonly root: string) { super(app); }

	onOpen(): void {
		const { changes, bulkDeletes, direction } = this.review;
		this.setTitle('预览同步');
		this.modalEl.addClass('panbridge-modal');
		const panel = this.contentEl;
		panel.addClass('panbridge-panel');
		new Setting(panel).setName(directions[direction]).setDesc(this.root);
		const totals = new Map<string, number>();
		for (const item of changes) {
			const key = group(item);
			totals.set(key, (totals.get(key) ?? 0) + 1);
		}
		panel.createEl('p', {
			text: changes.length ? [...totals].map(([key, count]) => key + ' ' + count).join(' · ') : '两端内容一致，没有发现需要传输的文件。',
		});
		if (bulkDeletes) panel.createEl('p', {
			cls: 'panbridge-error', attr: { role: 'alert' },
			text: `批量删除保护已触发。有 ${bulkDeletes} 项可能移除本地副本或向其他设备传播删除。请检查是否误选目录或移动了文件夹。`,
		});
		if (changes.length) this.renderList();
		panel.createEl('p', {
			cls: 'panbridge-hint',
			text: '预览未传输笔记或附件。执行时会重新比较全部文件，筛选只影响显示。网盘缺少摘要时，实际操作以校验结果为准。',
		});
		let acknowledged = false;
		let confirm: ButtonComponent;
		if (bulkDeletes) new Setting(panel)
			.setName(`我已核对这 ${bulkDeletes} 项可能的删除`)
			.addToggle((toggle) => toggle.setValue(false).onChange((value) => {
				acknowledged = value;
				confirm.setDisabled(!value);
			}));
		const actions = new Setting(panel);
		actions.addButton((button) => button.setButtonText('取消').onClick(() => this.close()));
		actions.addButton((button) => {
			confirm = button.setButtonText(bulkDeletes ? '确认删除并同步' : '执行同步')
				.setDisabled(Boolean(bulkDeletes)).onClick(() => {
					if (bulkDeletes && !acknowledged) return;
					this.accepted = true;
					this.close();
				});
			if (bulkDeletes) button.setWarning();
			else button.setCta();
		});
	}

	private renderList(): void {
		const { changes, bulkDeletes } = this.review;
		let selected = bulkDeletes ? '删除' : '全部';
		let needle = '';
		let limit = 100;
		const controls = new Setting(this.contentEl).setName('筛选文件');
		const count = this.contentEl.createEl('p', { attr: { 'aria-live': 'polite' } });
		const list = this.contentEl.createEl('ul', { cls: 'panbridge-path-list' });
		const more = new Setting(this.contentEl);
		const render = () => {
			const shown = changes.filter((item) => (selected === '全部' || selected === group(item)) &&
				item.path.toLowerCase().includes(needle));
			list.empty();
			for (const item of shown.slice(0, limit)) {
				const entry = list.createEl('li');
				entry.createEl('strong', { text: labels[item.action], cls: mayDelete(item) ? 'panbridge-error' : '' });
				entry.createSpan({ text: '　' + item.path + (item.size !== undefined ? ' · ' + sizeLabel(item.size) : '') });
			}
			count.setText(shown.length ? `显示 ${Math.min(limit, shown.length)} / ${shown.length} 个文件` : '没有匹配的文件。');
			more.settingEl.hidden = shown.length <= limit;
		};
		controls.addDropdown((dropdown) => {
			for (const key of new Set(['全部', ...changes.map(group)])) dropdown.addOption(key, key);
			dropdown.setValue(selected).onChange((value) => { selected = value; limit = 100; render(); });
		});
		controls.addSearch((search) => search.setPlaceholder('搜索文件路径')
			.onChange((value) => { needle = value.trim().toLowerCase(); limit = 100; render(); }));
		more.addButton((button) => button.setButtonText('再显示 100 个').onClick(() => { limit += 100; render(); }));
		render();
	}

	onClose(): void { this.contentEl.empty(); }
}
