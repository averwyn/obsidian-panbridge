import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Setting, type App } from 'obsidian';
import type BaiduSyncPlugin from '../src/main';
import { DEFAULT_SETTINGS } from '../src/settings';
import { BaiduSyncSettingTab } from '../src/ui/settings-tab';
import { SyncStatus } from '../src/sync/sync-status';

const captured = vi.hoisted(() => ({
	rows: [] as Array<{
		name: string; description: string;
		buttons: Array<{ text: string; click?: () => void }>;
		dropdown?: { value: string; change?: (value: string) => Promise<void> };
		toggle?: { value: boolean; change?: (value: boolean) => Promise<void> };
	}>,
}));

vi.mock('obsidian', () => {
	class Component {
		setValue() { return this; }
		setPlaceholder() { return this; }
		onChange() { return this; }
	}
	return {
		Modal: class {},
		PluginSettingTab: class {
			app = {};
			containerEl = { empty: () => { captured.rows.length = 0; } };
			hide() {}
		},
		SecretComponent: Component,
		Setting: class {
			row: typeof captured.rows[number] = { name: '', description: '', buttons: [] };
			descEl = { setText: (text: string) => { this.row.description = text; } };
			constructor() { captured.rows.push(this.row); }
			setName(name: string) { this.row.name = name; return this; }
			setDesc(description: string) { this.row.description = description; return this; }
			setHeading() { return this; }
			addText(callback: (control: Component) => void) { callback(new Component()); return this; }
			addTextArea(callback: (control: Component) => void) { callback(new Component()); return this; }
			addToggle(callback: (control: object) => void) {
				const toggle: NonNullable<typeof this.row.toggle> = { value: false };
				const control = {
					setDisabled: () => control,
					setValue: (value: boolean) => { toggle.value = value; return control; },
					onChange: (change: (value: boolean) => Promise<void>) => { toggle.change = change; return control; },
				};
				this.row.toggle = toggle; callback(control); return this;
			}
			addComponent(callback: (container: object) => void) { callback({}); return this; }
			addButton(callback: (control: object) => void) {
				const button: typeof this.row.buttons[number] = { text: '' };
				const control = {
					setButtonText: (text: string) => { button.text = text; return control; },
					setCta: () => control,
					onClick: (click: () => void) => { button.click = click; return control; },
				};
				this.row.buttons.push(button); callback(control); return this;
			}
			addDropdown(callback: (control: object) => void) {
				const dropdown: NonNullable<typeof this.row.dropdown> = { value: '' };
				const control = {
					setDisabled: () => control,
					addOption: () => control,
					setValue: (value: string) => { dropdown.value = value; return control; },
					onChange: (change: (value: string) => Promise<void>) => { dropdown.change = change; return control; },
				};
				this.row.dropdown = dropdown; callback(control); return this;
			}
		},
	};
});

function harness() {
	const unload: Array<() => void> = [];
	const plugin = {
		settings: { ...DEFAULT_SETTINGS }, saveSettings: vi.fn(async () => undefined),
		openSyncCenter: vi.fn(),
		changeSyncDirection: vi.fn(async () => undefined),
		previewSync: vi.fn(),
		isSyncRunning: () => false,
		syncStatus: new SyncStatus('尚未同步'),
		register: (cleanup: () => void) => { unload.push(cleanup); },
	};
	return { plugin, unload, tab: new BaiduSyncSettingTab({} as App, plugin as unknown as BaiduSyncPlugin) };
}

beforeEach(() => { captured.rows.length = 0; });

it.each(['legacy', 'declarative'])('exposes the direction and the online preview in %s settings', async (path) => {
	const { tab, plugin } = harness();
	if (path === 'legacy') tab.display();
	else for (const definition of tab.getSettingDefinitions()) {
		definition.render?.(new Setting({} as HTMLElement).setName(definition.name));
	}
	const direction = captured.rows.find((row) => row.name === '同步方向')?.dropdown;
	expect(direction?.value).toBe('two-way');
	await direction?.change?.('download-only');
	expect(plugin.changeSyncDirection).toHaveBeenCalledWith('download-only');
	const preview = captured.rows.find((row) => row.name === '手动同步')?.buttons.find((b) => b.text === '预览同步');
	preview?.click?.();
	expect(plugin.previewSync).toHaveBeenCalledOnce();
});

describe('settings tab sync controls', () => {
	it.each(['legacy', 'declarative'])('resets previous delete permission when the %s toggle is enabled', async (path) => {
		const { plugin, tab } = harness();
		plugin.settings.confirmedDeletionScope = 'old-scope';
		if (path === 'legacy') tab.display();
		else tab.getSettingDefinitions().find((entry) => entry.name === '传播删除')?.render?.(
			new Setting({} as HTMLElement).setName('传播删除'));
		await captured.rows.find((row) => row.name === '传播删除')?.toggle?.change?.(true);
		expect(plugin.settings.confirmedDeletionScope).toBe('');
		expect(plugin.settings.deletePropagationEnabled).toBe(true);
		expect(plugin.saveSettings).toHaveBeenCalledOnce();
	});
	it.each(['legacy', 'declarative'])('places the destination before authorization for %s settings', (path) => {
		const { tab } = harness();
		if (path === 'legacy') tab.display();
		else for (const definition of tab.getSettingDefinitions()) {
			definition.render?.(new Setting({} as HTMLElement).setName(definition.name));
		}
		const folder = captured.rows.find((entry) => entry.name === '远端目录');
		expect(folder?.buttons[0]?.text).toBe('设置目录');
		expect(folder?.description).toContain('应用名称');
		expect(captured.rows.indexOf(folder!)).toBeLessThan(captured.rows.findIndex((row) => row.name === '百度账号连接'));
	});

	it('can dispose every declarative setting after closing the settings page', () => {
		const { tab } = harness();
		const cleanups: unknown[] = [];
		for (const definition of tab.getSettingDefinitions()) {
			const cleanup = definition.render?.(new Setting({} as HTMLElement).setName(definition.name));
			if (cleanup) cleanups.push(cleanup);
		}
		expect(() => {
			for (const cleanup of cleanups) (cleanup as () => void)();
			tab.hide();
		}).not.toThrow();
	});

	it('reflects a pause changed from the sync center in an already open settings tab', () => {
		const { plugin, tab } = harness(); tab.display();
		const toggle = captured.rows.find((row) => row.name === '暂停自动同步')?.toggle;
		expect(toggle?.value).toBe(false);
		plugin.settings.autoSyncPaused = true; plugin.syncStatus.set('已暂停');
		expect(toggle?.value).toBe(true);
	});
	it.each([
		['legacy', 'hide'], ['legacy', 'unload'],
		['declarative', 'hide'], ['declarative', 'unload'],
	])('stops updating a %s status row after %s', (path, cleanup) => {
		const { plugin, tab, unload } = harness();
		if (path === 'legacy') tab.display();
		else {
			const definition = tab.getSettingDefinitions().find((entry) => entry.name === '当前同步状态');
			definition?.render?.(new Setting({} as HTMLElement).setName('当前同步状态'));
		}
		const row = captured.rows.find((entry) => entry.name === '当前同步状态');
		plugin.syncStatus.set('同步进行中');
		expect(row?.description).toBe('同步进行中');
		if (cleanup === 'hide') tab.hide();
		else for (const callback of unload) callback();
		plugin.syncStatus.set('不应更新隐藏页面');
		expect(row?.description).toBe('同步进行中');
	});

	it.each(['legacy', 'declarative'])('opens the sync center from the %s settings entry', (path) => {
		const { plugin, tab } = harness();
		if (path === 'legacy') tab.display();
		else {
			const definition = tab.getSettingDefinitions().find((entry) => entry.name === '同步中心');
			expect(definition).toBeDefined();
			definition?.render?.(new Setting({} as HTMLElement).setName('同步中心'));
		}
		const row = captured.rows.find((entry) => entry.name === '同步中心');
		expect(row).toBeDefined();
		row?.buttons[0]?.click?.();
		expect(plugin.openSyncCenter).toHaveBeenCalledOnce();
	});

	it.each(['legacy', 'declarative'])('saves a selected daily preset and refreshes the %s controls', async (path) => {
		const { plugin, tab } = harness();
		const update = vi.fn();
		if (path === 'legacy') tab.display();
		else {
			Object.assign(tab, { update });
			const definition = tab.getSettingDefinitions().find((entry) => entry.name === '自动同步模式');
			definition?.render?.(new Setting({} as HTMLElement).setName('自动同步模式'));
		}
		const dropdown = captured.rows.find((entry) => entry.name === '自动同步模式')?.dropdown;
		expect(dropdown?.value).toBe('manual');
		await dropdown?.change?.('daily');
		expect(plugin.settings).toMatchObject({
			autoSyncOnStartup: true, autoSyncOnChange: true,
			autoSyncIntervalMinutes: 5, changeDebounceSeconds: 30,
		});
		expect(plugin.saveSettings).toHaveBeenCalledOnce();
		if (path === 'declarative') expect(update).toHaveBeenCalledOnce();
		else expect(captured.rows.find((entry) => entry.name === '自动同步模式')?.dropdown?.value).toBe('daily');
	});

	it('does not save or change settings when selecting custom', async () => {
		const { plugin, tab } = harness();
		tab.display();
		const before = { ...plugin.settings };
		const dropdown = captured.rows.find((entry) => entry.name === '自动同步模式')?.dropdown;
		expect(dropdown).toBeDefined();
		await dropdown?.change?.('custom');
		expect(plugin.settings).toEqual(before);
		expect(plugin.saveSettings).not.toHaveBeenCalled();
	});

	it.each(['legacy', 'declarative'])('updates the %s preset when a detailed toggle changes', async (path) => {
		const { plugin, tab } = harness();
		Object.assign(plugin.settings, {
			autoSyncOnStartup: true, autoSyncOnChange: true,
			autoSyncIntervalMinutes: 5, changeDebounceSeconds: 30,
		});
		if (path === 'legacy') tab.display();
		else {
			for (const definition of tab.getSettingDefinitions()) {
				if (['自动同步模式', '启动时同步'].includes(definition.name)) {
					definition.render?.(new Setting({} as HTMLElement).setName(definition.name));
				}
			}
		}
		const toggle = captured.rows.find((entry) => entry.name === '启动时同步')?.toggle;
		expect(toggle).toBeDefined();
		await toggle?.change?.(false);
		expect(captured.rows.find((entry) => entry.name === '自动同步模式')?.dropdown?.value).toBe('custom');
		expect(plugin.settings.autoSyncOnStartup).toBe(false);
		expect(plugin.saveSettings).toHaveBeenCalledOnce();
	});

	it('explains automatic refresh for an expired access token', () => {
		const { plugin, tab } = harness();
		plugin.settings.tokenExpiresAt = 1;
		plugin.settings.accountName = '已授权账号';
		const definition = tab.getSettingDefinitions().find((entry) => entry.name === '百度账号连接');
		const description = definition && 'desc' in definition ? definition.desc : '';
		expect(description).toContain('尝试刷新');
		expect(description).not.toContain('尚未连接');
	});
});
