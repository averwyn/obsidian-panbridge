import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import { DEFAULT_SETTINGS } from '../src/settings';
import { SyncStatus } from '../src/sync/sync-status';
import { SyncCenterModal, type SyncCenterHost } from '../src/ui/sync-center-modal';
import { SyncReviewModal } from '../src/ui/sync-review-modal';

interface ElementView {
	hidden?: boolean;
	open?: boolean;
	text: string;
	tag: string;
	attributes: Record<string, string>;
	children: ElementView[];
	rows: RowView[];
	setText(text: string): void;
	setAttribute(name: string, value: string): void;
	addClass(name: string): void;
	createEl(tag: string, options?: { text?: string; cls?: string }): ElementView;
	empty(): void;
}
interface ButtonView {
	buttonEl: { hidden: boolean };
	text: string;
	disabled: boolean;
	setButtonText(text: string): ButtonView;
	setDisabled(disabled: boolean): ButtonView;
	setCta(): ButtonView;
	onClick(action: () => void | Promise<void>): ButtonView;
	click(): Promise<void>;
}
interface RowView {
	name: string; descEl: ElementView; buttons: ButtonView[];
	search?: (value: string) => void;
	select?: (value: string) => void;
	check?: (value: boolean) => void;
}
const notices = vi.hoisted(() => [] as string[]);

vi.mock('../src/auth/authorization-controller', () => ({
	ACCESS_TOKEN_SECRET_ID: 'panbridge-access-token',
	REFRESH_TOKEN_SECRET_ID: 'panbridge-refresh-token',
}));
vi.mock('obsidian', () => {
	class Element implements ElementView {
		text = '';
		tag = '';
		attributes: Record<string, string> = {};
		children: ElementView[] = [];
		rows: RowView[] = [];
		setText(text: string) { this.text = text; }
		setAttribute(name: string, value: string) { this.attributes[name] = value; }
		addClass(_name: string) {}
		toggle(show: boolean) { this.hidden = !show; }
		hidden = false;
		createSpan(options: { text: string }) { return this.createEl('span', options); }
		createEl(tag: string, options: { text?: string } = {}) {
			const child = new Element();
			child.tag = tag; child.text = options.text ?? '';
			this.children.push(child);
			return child;
		}
		empty() { this.text = ''; this.children = []; this.rows = []; }
	}
	return {
		PluginSettingTab: class {},
		Notice: class { constructor(message: string) { notices.push(message); } },
		Modal: class {
			contentEl = new Element();
			modalEl = new Element();
			constructor(readonly app: App) {}
			setTitle(_title: string) {}
			close() {}
		},
		Setting: class {
			settingEl = new Element();
			row: RowView = { name: '', descEl: new Element(), buttons: [] };
			get descEl() { return this.row.descEl; }
			constructor(content: ElementView) { content.rows.push(this.row); }
			setName(name: string) { this.row.name = name; return this; }
			setDesc(text: string) { this.row.descEl.setText(text); return this; }
			addDropdown(callback: (dropdown: object) => void) {
				const control = { addOption: () => control, setValue: () => control,
					onChange: (handler: RowView['select']) => { this.row.select = handler; return control; }, setDisabled: () => control };
				callback(control); return this;
			}
			addSearch(callback: (search: object) => void) {
				const control = { setPlaceholder: () => control,
					onChange: (handler: RowView['search']) => { this.row.search = handler; return control; } };
				callback(control); return this;
			}
			addToggle(callback: (toggle: object) => void) {
				const control = { setValue: () => control,
					onChange: (handler: RowView['check']) => { this.row.check = handler; return control; } };
				callback(control); return this;
			}
			addButton(callback: (button: ButtonView) => void) {
				let action: () => void | Promise<void> = () => undefined;
				const button: ButtonView & { setWarning(): ButtonView } = {
					setWarning() { return this; },
					text: '', disabled: false, buttonEl: { hidden: false },
					setButtonText(text) { this.text = text; return this; },
					setDisabled(disabled) { this.disabled = disabled; return this; },
					setCta() { return this; },
					onClick(callback) { action = callback; return this; },
					async click() { if (!this.disabled) await action(); },
				};
				this.row.buttons.push(button); callback(button); return this;
			}
		},
	};
});

class TrackedSyncStatus extends SyncStatus {
	activeSubscriptions = 0;
	override subscribe(listener: (value: string) => void): () => void {
		this.activeSubscriptions += 1;
		const unsubscribe = super.subscribe(listener);
		return () => { this.activeSubscriptions -= 1; unsubscribe(); };
	}
}

function deferred() {
	let finish: () => void = () => undefined;
	const promise = new Promise<void>((resolve) => { finish = resolve; });
	return { promise, finish };
}

function makeHarness() {
	let running = false;
	const secrets = new Map([
		['panbridge-client-secret', 'private-application-secret'],
		['panbridge-access-token', 'private-access-token'],
		['panbridge-refresh-token', 'private-refresh-token'],
	]);
	const syncStatus = new TrackedSyncStatus();
	const host: SyncCenterHost = {
		settings: { ...DEFAULT_SETTINGS, apiKey: 'public-app-key',
			authorizedApiKey: 'public-app-key', authorizedSecretId: DEFAULT_SETTINGS.clientSecretId,
			accountId: 'account', accountName: '我的账号', remoteRoot: '/apps/personal/vault',
			lastSyncAt: 1, tokenExpiresAt: 1, lastSyncDetails: [] },
		syncStatus,
		isSyncRunning: () => running,
		syncNow: vi.fn(() => { running = true; syncStatus.set('正在同步…'); }),
		connectBaiduNetdisk: vi.fn(),
		verifyBaiduNetdisk: vi.fn(async () => undefined),
		testBaiduTransfer: vi.fn(async () => undefined),
		previewSyncScope: vi.fn(),
		previewSync: vi.fn(async () => undefined),
		changeSyncDirection: vi.fn(async () => undefined),
		manageSyncConflicts: vi.fn(async () => undefined),
		restoreDeletedFile: vi.fn(async () => undefined),
		setAutoSyncPaused: vi.fn(async (paused: boolean) => { host.settings.autoSyncPaused = paused; syncStatus.set(syncStatus.current); }),
	};
	const app = { secretStorage: { getSecret: (id: string) => secrets.get(id) ?? null },
		vault: { getName: () => '工作笔记' } } as unknown as App;
	const modal = new SyncCenterModal(app, host);
	const content = modal.contentEl as unknown as ElementView;
	const rows = (element: ElementView): RowView[] => [...element.rows, ...element.children.flatMap(rows)];
	const row = (name: string) => rows(content).find((entry) => entry.name === name)!;
	const button = (text: string) => rows(content).flatMap((entry) => entry.buttons)
		.find((entry) => entry.text === text)!;
	return { host, syncStatus, secrets, modal, content, row, button,
		setRunning: (value: boolean) => { running = value; } };
}

function visibleText(content: ElementView): string {
	return [content.text, ...content.rows.flatMap((row) =>
		[row.name, row.descEl.text, ...row.buttons.map((button) => button.text)]),
		...content.children.map(visibleText)].join('\n');
}

beforeEach(() => { notices.length = 0; });

it('filters the display without changing the plan and requires a positive deletion acknowledgement', async () => {
	const changes = [
		...['A.md', 'B.md', 'C.md'].map((path) => ({ path, action: 'delete-local' as const })),
		{ path: 'New.md', action: 'upload' as const, size: 5120 },
	];
	const modal = new SyncReviewModal({} as App, { changes, bulkDeletes: 3,
		direction: 'two-way', snapshot: 'test' }, '/apps/test/notes');
	modal.onOpen();
	const content = modal.contentEl as unknown as ElementView;
	const filters = content.rows.find((row) => row.search)!;
	const toggle = content.rows.find((row) => row.check)!;
	const confirm = content.rows.flatMap((row) => row.buttons).find((button) => button.text === '确认删除并同步')!;
	expect(visibleText(content)).toContain('A.md');
	expect(visibleText(content)).not.toContain('New.md');
	await confirm.click();
	expect(modal.accepted).toBe(false);
	filters.select!('全部');
	filters.search!('new');
	expect(visibleText(content)).toContain('New.md · 5.0 KiB');
	expect(visibleText(content)).not.toContain('A.md');
	toggle.check!(true);
	toggle.check!(false);
	expect(confirm.disabled).toBe(true);
	toggle.check!(true);
	await confirm.click();
	expect(modal.accepted).toBe(true);
	expect(changes).toHaveLength(4);
});

describe('SyncCenterModal', () => {
	it('offers a separate read-only comparison and prevents uploads from download-only devices', async () => {
		const h = makeHarness();
		h.host.settings.syncDirection = 'download-only';
		h.modal.onOpen();
		await h.button('预览同步').click();
		expect(h.host.previewSync).toHaveBeenCalledOnce();
		expect(h.host.syncNow).not.toHaveBeenCalled();
		expect(h.button('测试传输').disabled).toBe(true);
		expect(h.button('处理冲突').disabled).toBe(true);
		expect(h.button('恢复文件').disabled).toBe(true);
		expect(h.row('同步方向').descEl.text).toContain('不上传');
		h.setRunning(true); h.syncStatus.set('正在传输');
		expect(h.button('预览同步').disabled).toBe(true);
	});
	it('shows setup guidance and the pause button only when relevant', () => {
		const h = makeHarness(); h.modal.onOpen();
		const guide = h.content.children.find((element) => element.tag === 'p')!;
		const pause = h.row('自动同步').buttons[0]!.buttonEl;
		expect(guide.hidden).toBe(true);
		expect(pause.hidden).toBe(true);
		h.host.settings.accountId = '';
		h.host.settings.autoSyncOnChange = true;
		h.syncStatus.set('需要检查账号');
		expect(guide.hidden).toBe(false);
		expect(pause.hidden).toBe(false);
		h.modal.onClose();
	});

	it('collapses connection tools for a configured vault and expands them during setup', () => {
		const h = makeHarness(); h.modal.onOpen();
		const connection = h.content.children.find((element) => element.tag === 'details')!;
		expect(connection.open).toBe(false);
		h.host.settings.accountId = ''; h.syncStatus.set('需要检查账号');
		expect(connection.open).toBe(true);
	});

	it('shows failed files first and retries with a new synchronization', async () => {
		const h = makeHarness();
		h.host.settings.lastSyncOutcome = 'partial';
		h.host.settings.lastSyncDetails = ['已上传 ok.md', '下载失败 bad.md'];
		h.host.settings.lastSyncErrors = ['下载失败 bad.md'];
		h.modal.onOpen();
		const details = h.content.children.find((element) => element.tag === 'ol')!;
		expect(details.children.map((item) => item.text)).toEqual(['下载失败 bad.md']);
		await h.button('显示全部').click();
		expect(details.children).toHaveLength(2);
		await h.button('重试同步').click();
		expect(h.host.syncNow).toHaveBeenCalledOnce();
	});

	it('pauses and restores the existing automatic mode without stopping a running task', async () => {
		const h = makeHarness();
		h.host.settings.autoSyncOnChange = true;
		h.setRunning(true); h.modal.onOpen();
		await h.button('暂停自动同步').click();
		expect(h.host.settings.autoSyncOnChange).toBe(true);
		expect(h.host.settings.autoSyncPaused).toBe(true);
		expect(h.row('自动同步').descEl.text).toContain('当前任务会继续完成');
		await h.button('恢复自动同步').click();
		expect(h.host.settings.autoSyncPaused).toBe(false);
		expect(h.host.syncNow).not.toHaveBeenCalled();
	});
	it('shows the account, vault and destination without exposing stored secrets', () => {
		const h = makeHarness(); h.modal.onOpen();
		expect(h.row('账号与网盘目录').descEl.text)
			.toBe('我的账号 · 工作笔记\n/apps/personal/vault');
		for (const secret of h.secrets.values()) expect(visibleText(h.content)).not.toContain(secret);
		expect(h.row('当前状态').descEl.attributes.role).toBe('status');
		for (const action of [h.host.syncNow, h.host.verifyBaiduNetdisk, h.host.testBaiduTransfer,
			h.host.manageSyncConflicts, h.host.restoreDeletedFile]) expect(action).not.toHaveBeenCalled();
	});

	it.each(['application', 'secret', 'tokens', 'account', 'directory'])(
		'blocks syncing when the required %s is missing', async (missing) => {
			const h = makeHarness();
			if (missing === 'application') h.host.settings.apiKey = '';
			if (missing === 'secret') h.secrets.delete('panbridge-client-secret');
			if (missing === 'tokens') {
				h.secrets.delete('panbridge-access-token'); h.secrets.delete('panbridge-refresh-token');
			}
			if (missing === 'account') h.host.settings.accountId = '';
			if (missing === 'directory') h.host.settings.remoteRoot = '   ';
			h.modal.onOpen();
			expect(h.button('立即同步').disabled).toBe(true);
			await h.button('立即同步').click();
			expect(h.host.syncNow).not.toHaveBeenCalled();
		},
	);

	it('keeps synchronization available with an expired access token and a refresh token', () => {
		const h = makeHarness(); h.secrets.delete('panbridge-access-token'); h.modal.onOpen();
		expect(h.button('立即同步').disabled).toBe(false);
		expect(visibleText(h.content)).toContain('过期令牌会尝试自动刷新');
		expect(visibleText(h.content)).not.toContain('第 2 步');
	});

	it('blocks duplicate or overlapping network operations until a connection check finishes', async () => {
		const h = makeHarness(); const pending = deferred();
		h.host.verifyBaiduNetdisk = vi.fn(() => pending.promise); h.modal.onOpen();
		const first = h.button('检查连接').click();
		for (const text of ['请稍候…', '连接账号', '检查连接', '测试传输', '处理冲突', '恢复文件']) {
			expect(h.button(text).disabled).toBe(true); await h.button(text).click();
		}
		expect(h.host.verifyBaiduNetdisk).toHaveBeenCalledOnce();
		expect(h.host.syncNow).not.toHaveBeenCalled();
		expect(h.host.testBaiduTransfer).not.toHaveBeenCalled();
		expect(h.button('查看本地范围').disabled).toBe(false);
		pending.finish(); await first;
		expect(h.button('检查连接').disabled).toBe(false);
		expect(h.button('立即同步').disabled).toBe(false);
	});

	it('updates running and completed states while keeping read-only recovery reachable', async () => {
		const h = makeHarness(); h.modal.onOpen();
		const sync = h.button('立即同步'); await sync.click(); await sync.click();
		expect(h.host.syncNow).toHaveBeenCalledOnce();
		expect(sync.text).toBe('请稍候…'); expect(sync.disabled).toBe(true);
		expect(h.row('当前状态').descEl.text).toBe('正在同步…');
		expect(h.button('检查连接').disabled).toBe(true);
		expect(h.button('处理冲突').disabled).toBe(false);
		expect(h.button('恢复文件').disabled).toBe(false);
		h.host.settings.lastSyncSummary = '上传 2 个文件';
		h.host.settings.lastSyncDetails = ['upload 新笔记.md'];
		h.setRunning(false); h.syncStatus.set('同步完成');
		expect(h.row('当前状态').descEl.text).toBe('同步完成');
		expect(h.row('最近同步结果').descEl.text).toBe('上传 2 个文件');
		expect(visibleText(h.content)).toContain('upload 新笔记.md');
		expect(sync.disabled).toBe(false);
	});

	it.each([
		{ label: '处理冲突', action: 'manageSyncConflicts' },
		{ label: '恢复文件', action: 'restoreDeletedFile' },
	] as const)('opens one read-only $label view during sync despite repeated clicks', async ({ label, action }) => {
		const h = makeHarness(); const pending = deferred();
		h.host[action] = vi.fn(() => pending.promise);
		h.setRunning(true); h.modal.onOpen();
		const button = h.button(label);
		const first = button.click();
		try {
			expect(button.disabled).toBe(true);
			await button.click();
			expect(h.host[action]).toHaveBeenCalledOnce();
			expect(h.button('处理冲突').disabled).toBe(true);
			expect(h.button('恢复文件').disabled).toBe(true);
		} finally {
			pending.finish(); await first;
		}
		expect(button.disabled).toBe(false);
		expect(h.button('请稍候…').disabled).toBe(true);
	});

	it('unsubscribes on close and does not repaint after a pending operation finishes', async () => {
		const h = makeHarness(); const pending = deferred();
		h.host.testBaiduTransfer = vi.fn(() => pending.promise); h.modal.onOpen();
		const oldStatus = h.row('当前状态').descEl;
		const operation = h.button('测试传输').click();
		expect(h.syncStatus.activeSubscriptions).toBe(1);
		h.modal.onClose();
		expect(h.syncStatus.activeSubscriptions).toBe(0);
		h.syncStatus.set('已关闭后的状态'); pending.finish(); await operation;
		expect(h.content.rows).toEqual([]); expect(h.content.children).toEqual([]);
		expect(oldStatus.text).not.toBe('已关闭后的状态');
		h.modal.onOpen(); expect(h.syncStatus.activeSubscriptions).toBe(1);
		expect(h.row('当前状态').descEl.text).toBe('已关闭后的状态');
	});

	it('restores retry controls after an error without showing raw credentials', async () => {
		const h = makeHarness();
		h.host.testBaiduTransfer = vi.fn(async () => { throw new Error('private-access-token'); });
		h.modal.onOpen(); await h.button('测试传输').click();
		expect(h.button('测试传输').disabled).toBe(false);
		expect(h.button('立即同步').disabled).toBe(false);
		expect(notices.at(-1)).toBe('操作未完成，请检查连接后重试。');
		expect(notices.join(' ')).not.toContain('private-access-token');
	});

	it('limits details to the latest one hundred entries and reports the full count', () => {
		const h = makeHarness();
		h.host.settings.lastSyncDetails = Array.from({ length: 105 }, (_, index) => `upload ${index}.md`);
		h.modal.onOpen();
		const details = h.content.children.find((element) => element.tag === 'ol')!;
		expect(details.children).toHaveLength(100);
		expect(details.children[0]?.text).toBe('upload 5.md');
		expect(visibleText(h.content)).toContain('显示 100 / 105 条');
	});
});
