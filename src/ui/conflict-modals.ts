import { App, FuzzySuggestModal, Notice } from 'obsidian';
import type { ConflictState } from '../sync/conflict-record';
import type { ConflictAction } from './conflict-actions';

export class ConflictListModal extends FuzzySuggestModal<ConflictState> {
	constructor(
		app: App,
		private readonly states: ConflictState[],
		private readonly choose: (state: ConflictState) => void,
		private readonly readOnly: boolean,
	) {
		super(app);
		this.setPlaceholder(
			readOnly
				? '同步期间只读查看；暂不能处理冲突'
				: '选择要处理的同步冲突',
		);
	}

	getItems(): ConflictState[] {
		return this.states;
	}

	getItemText(state: ConflictState): string {
		return `${state.manifest.path} · ${describeKind(state)} · ${state.headHashes.length} 个版本`;
	}

	onChooseItem(state: ConflictState): void {
		if (this.readOnly) {
			new Notice('同步期间仅支持只读查看冲突，请在同步完成后处理。');
			return;
		}
		this.choose(state);
	}
}

export class ConflictActionModal extends FuzzySuggestModal<ConflictAction> {
	constructor(
		app: App,
		private readonly actions: ConflictAction[],
		private readonly choose: (action: ConflictAction) => Promise<void>,
	) {
		super(app);
		this.setPlaceholder('选择冲突处理方式');
	}

	getItems(): ConflictAction[] {
		return this.actions;
	}

	getItemText(action: ConflictAction): string {
		return action.label;
	}

	onChooseItem(action: ConflictAction): void {
		void this.choose(action);
	}
}

function describeKind(state: ConflictState): string {
	switch (state.manifest.kind) {
		case 'delete-modify':
			return '删除与修改';
		case 'create-create':
			return '同名新文件';
		case 'binary':
			return '二进制冲突';
		case 'content-content':
			return '内容冲突';
	}
}
