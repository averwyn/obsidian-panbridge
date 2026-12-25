import { describe, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import {
	ConflictActionModal,
	ConflictListModal,
} from '../src/ui/conflict-modals';
import type { ConflictState } from '../src/sync/conflict-record';
import type { ConflictAction } from '../src/ui/conflict-actions';

const noticeState = vi.hoisted(() => ({ messages: [] as string[] }));
vi.mock('obsidian', () => ({
	FuzzySuggestModal: class {
		constructor(_app: App) {}
		setPlaceholder(_placeholder: string) {}
	},
	Notice: class {
		constructor(message: string) {
			noticeState.messages.push(message);
		}
	},
}));

const state = {
	manifest: {
		path: 'notes/example.md',
		kind: 'content-content',
	},
	status: 'open',
	headHashes: ['a'.repeat(32), 'b'.repeat(32)],
} as ConflictState;

describe('conflict modals', () => {
	it('lists the path and blocks resolution in read-only mode', () => {
		const choose = vi.fn();
		const modal = new ConflictListModal(
			{} as App,
			[state],
			choose,
			true,
		);

		expect(modal.getItemText(state)).toContain('notes/example.md');
		modal.onChooseItem(state);

		expect(choose).not.toHaveBeenCalled();
		expect(noticeState.messages.at(-1)).toContain('只读');
	});

	it('passes a selected conflict action to the resolver', () => {
		const action: ConflictAction = {
			kind: 'accept-delete',
			label: '接受删除',
		};
		const choose = vi.fn(async () => undefined);
		const modal = new ConflictActionModal(
			{} as App,
			[action],
			choose,
		);

		expect(modal.getItemText(action)).toBe(action.label);
		modal.onChooseItem(action);

		expect(choose).toHaveBeenCalledWith(action);
	});
});
