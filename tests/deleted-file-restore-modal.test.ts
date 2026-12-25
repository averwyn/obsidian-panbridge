import { describe, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import { DeletedFileRestoreModal } from '../src/ui/deleted-file-restore-modal';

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

describe('DeletedFileRestoreModal', () => {
	it('shows cached deletion paths without restoring them in read-only mode', () => {
		const restore = vi.fn(async () => undefined);
		const modal = new DeletedFileRestoreModal(
			{} as App,
			['cached.md'],
			restore,
			true,
		);

		modal.onChooseItem('cached.md');

		expect(restore).not.toHaveBeenCalled();
		expect(noticeState.messages.at(-1)).toContain('只读');
	});

	it('restores the selected path when the modal is writable', () => {
		const restore = vi.fn(async () => undefined);
		const modal = new DeletedFileRestoreModal(
			{} as App,
			['cached.md'],
			restore,
			false,
		);

		modal.onChooseItem('cached.md');

		expect(restore).toHaveBeenCalledWith('cached.md');
	});
});
