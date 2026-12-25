import { App, FuzzySuggestModal, Notice } from 'obsidian';

export class DeletedFileRestoreModal extends FuzzySuggestModal<string> {
	constructor(
		app: App,
		private readonly paths: string[],
		private readonly restore: (path: string) => Promise<void>,
		private readonly readOnly = false,
	) {
		super(app);
		this.setPlaceholder(
			readOnly
				? '同步期间只读查看；暂不能恢复'
				: '选择要恢复的文件',
		);
	}

	getItems(): string[] {
		return this.paths;
	}

	getItemText(path: string): string {
		return path;
	}

	onChooseItem(path: string): void {
		if (this.readOnly) {
			new Notice('同步期间仅支持只读查看删除记录，请在同步完成后恢复。');
			return;
		}
		void this.restore(path);
	}
}
