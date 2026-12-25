import { describe, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import { AuthorizationCodeModal } from '../src/ui/authorization-code-modal';

interface TextControl {
	inputEl: { type: string; autocomplete: string; value: string };
	change(value: string): void;
	setPlaceholder(value: string): TextControl;
	onChange(callback: (value: string) => void): TextControl;
}
interface ButtonControl {
	disabled: boolean;
	click(): Promise<void>;
	setButtonText(value: string): ButtonControl;
	setCta(): ButtonControl;
	setDisabled(value: boolean): ButtonControl;
	onClick(callback: () => Promise<void>): ButtonControl;
}
interface Content {
	texts: TextControl[];
	buttons: ButtonControl[];
	empty(): void;
	createEl(tag: string, options: { text: string }): void;
}
const notices = vi.hoisted(() => [] as string[]);
vi.mock('obsidian', () => ({
	Modal: class {
		contentEl: Content = {
			texts: [], buttons: [],
			createEl: () => undefined,
			empty() { this.texts = []; this.buttons = []; },
		};
		setTitle(_title: string) {}
		onClose() {}
		close() { this.onClose(); }
	},
	Notice: class { constructor(message: string) { notices.push(message); } },
	Setting: class {
		constructor(private readonly content: Content) {}
		setName(_name: string) { return this; }
		setDesc(_description: string) { return this; }
		addText(callback: (text: TextControl) => void) {
			let changed: (value: string) => void = () => undefined;
			const text: TextControl = {
				inputEl: { type: 'text', autocomplete: 'on', value: '' },
				setPlaceholder() { return this; },
				onChange(cb) { changed = cb; return this; },
				change(value) { this.inputEl.value = value; changed(value); },
			};
			this.content.texts.push(text);
			callback(text);
			return this;
		}
		addButton(callback: (button: ButtonControl) => void) {
			let clicked: () => Promise<void> = async () => undefined;
			const button: ButtonControl = {
				disabled: false,
				setButtonText() { return this; },
				setCta() { return this; },
				setDisabled(value) { this.disabled = value; return this; },
				onClick(cb) { clicked = cb; return this; },
				click() { return clicked(); },
			};
			this.content.buttons.push(button);
			callback(button);
			return this;
		}
	},
}));

function makeHarness(submit: (code: string) => Promise<void>) {
	const modal = new AuthorizationCodeModal({} as App, submit);
	modal.onOpen();
	const content = modal.contentEl as unknown as Content;
	return { modal, content, text: content.texts[0]!, button: content.buttons[0]! };
}

describe('AuthorizationCodeModal', () => {
	it('keeps an empty submission open and enabled without submitting', async () => {
		const submit = vi.fn(async (_code: string) => undefined);
		const { text, button, content } = makeHarness(submit);
		text.change(' \n\t ');

		await button.click();
		expect(submit).not.toHaveBeenCalled();
		expect(button.disabled).toBe(false);
		expect(content.texts).toHaveLength(1);
		expect(notices.at(-1)).toContain('授权码');
	});

	it('trims the one-time code and ignores duplicate clicks during submission', async () => {
		let finish: () => void = () => undefined;
		const pending = new Promise<void>((resolve) => { finish = resolve; });
		const submit = vi.fn((_code: string) => pending);
		const { text, button, content } = makeHarness(submit);
		text.change('  one-time-code \n');

		const first = button.click();
		const duplicate = button.click();
		expect(submit).toHaveBeenCalledExactlyOnceWith('one-time-code');
		expect(button.disabled).toBe(true);
		finish();
		await Promise.all([first, duplicate]);
		expect(content.texts).toEqual([]);
	});

	it('allows retry after failure without displaying raw secret-bearing errors', async () => {
		const submit = vi.fn(async (_code: string) => undefined)
			.mockRejectedValueOnce(Object.assign(new Error('secret-token-leak'), { name: 'BaiduOAuthError' }));
		const { text, button } = makeHarness(submit);
		text.change('first-code');
		await button.click();
		expect(button.disabled).toBe(false);
		expect(notices.at(-1)).not.toContain('secret-token-leak');

		text.change('new-code');
		await button.click();
		expect(submit).toHaveBeenLastCalledWith('new-code');
		expect(submit).toHaveBeenCalledTimes(2);
	});

	it('clears the code on close and ignores an earlier completion after reopening', async () => {
		let finish: () => void = () => undefined;
		const pending = new Promise<void>((resolve) => { finish = resolve; });
		const submit = vi.fn((_code: string) => pending);
		const { modal, text, button, content } = makeHarness(submit);
		text.change('old-code');
		const first = button.click();
		modal.onClose();
		expect(text.inputEl.value).toBe('');
		modal.onOpen();
		const reopenedButton = content.buttons[0]!;

		const emptySubmission = reopenedButton.click();
		expect(submit).toHaveBeenCalledTimes(1);
		finish();
		await Promise.all([first, emptySubmission]);
		expect(content.texts).toHaveLength(1);
		expect(reopenedButton.disabled).toBe(false);
	});

	it('uses a password input with browser autocomplete disabled', () => {
		const { text } = makeHarness(async () => undefined);
		expect(text.inputEl.type).toBe('password');
		expect(text.inputEl.autocomplete).toBe('off');
	});
});
