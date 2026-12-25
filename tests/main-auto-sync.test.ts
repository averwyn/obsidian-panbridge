import { afterEach, describe, expect, it, vi } from 'vitest';
import BaiduSyncPlugin from '../src/main';
import { DebouncedSyncTrigger } from '../src/sync/auto-sync-policy';
import { SyncStatus } from '../src/sync/sync-status';
import { DEFAULT_SETTINGS } from '../src/settings';
import type { App, PluginManifest } from 'obsidian';

vi.mock('obsidian', () => ({
	Plugin: class {}, PluginSettingTab: class {}, Modal: class {}, FuzzySuggestModal: class {},
}));
vi.mock('../src/auth/authorization-controller', () => ({ BaiduAuthorizationController: class {} }));
vi.mock('../src/netdisk/netdisk-controller', () => ({ NetdiskController: class {} }));
vi.mock('../src/commands', () => ({ registerCommands: () => undefined }));
vi.mock('../src/ui/sync-entry-points', () => ({ registerSyncEntryPoints: () => undefined }));
const pendingReview = vi.hoisted(() => ({ close: (_accepted: boolean) => {} }));
vi.mock('../src/ui/sync-review-modal', () => ({
	SyncReviewModal: class {
		accepted = false;
		setCloseCallback(callback: () => void) {
			pendingReview.close = (accepted) => { this.accepted = accepted; callback(); };
			return this;
		}
		open() {}
	},
}));

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('saving automatic sync settings', () => {
	it('cancels an already scheduled change sync when automatic change sync is disabled', async () => {
		vi.useFakeTimers();
		const sync = vi.fn();
		const trigger = new DebouncedSyncTrigger(sync, 30_000, { setTimeout, clearTimeout });
		trigger.notify();
		const saveData = vi.fn(async () => undefined);
		const plugin = {
			settings: { autoSyncOnChange: false }, changeTrigger: trigger,
			saveData, syncStatus: new SyncStatus(),
		} as unknown as BaiduSyncPlugin;

		await BaiduSyncPlugin.prototype.saveSettings.call(plugin);
		await vi.runAllTimersAsync();

		expect(sync).not.toHaveBeenCalled();
		expect(saveData).toHaveBeenCalledOnce();
	});

	it('retains a scheduled change sync when saving settings while the trigger remains enabled', async () => {
		vi.useFakeTimers();
		const sync = vi.fn();
		const trigger = new DebouncedSyncTrigger(sync, 30_000, { setTimeout, clearTimeout });
		trigger.notify();
		const plugin = {
			settings: { autoSyncOnChange: true }, changeTrigger: trigger,
			saveData: async () => undefined, syncStatus: new SyncStatus(),
		} as unknown as BaiduSyncPlugin;

		await BaiduSyncPlugin.prototype.saveSettings.call(plugin);
		await vi.runAllTimersAsync();

		expect(sync).toHaveBeenCalledOnce();
	});

	it('cancels a disabled trigger before waiting for settings persistence', async () => {
		vi.useFakeTimers();
		const sync = vi.fn();
		const trigger = new DebouncedSyncTrigger(sync, 30_000, { setTimeout, clearTimeout });
		trigger.notify();
		let finishSave: () => void = () => undefined;
		const pendingSave = new Promise<void>((resolve) => { finishSave = resolve; });
		const plugin = {
			settings: { autoSyncOnChange: false }, changeTrigger: trigger,
			saveData: () => pendingSave, syncStatus: new SyncStatus(),
		} as unknown as BaiduSyncPlugin;

		const saving = BaiduSyncPlugin.prototype.saveSettings.call(plugin);
		await vi.runAllTimersAsync();
		finishSave();
		await saving;

		expect(sync).not.toHaveBeenCalled();
	});

	it('can save disabled defaults before the change trigger has been initialized', async () => {
		const plugin = {
			settings: { autoSyncOnChange: false },
			saveData: async () => undefined, syncStatus: new SyncStatus(),
		} as unknown as BaiduSyncPlugin;
		await expect(BaiduSyncPlugin.prototype.saveSettings.call(plugin)).resolves.toBeUndefined();
	});
});

describe('startup sync callback', () => {
	it.each([false, true])('checks the current startup setting (%s) before syncing', async (enabled) => {
		vi.useFakeTimers();
		vi.stubGlobal('window', { setTimeout, clearTimeout, setInterval, clearInterval });
		const sync = vi.fn();
		const settings = { autoSyncOnStartup: true };
		const plugin = {
			settings, syncNow: sync, loadSettings: async () => undefined,
			app: {
				vault: { on: () => ({}) },
				workspace: { onLayoutReady: (ready: () => void) => ready() },
			},
			registerEvent: () => undefined,
			registerInterval: (timer: number) => window.clearInterval(timer),
			register: () => undefined,
			addSettingTab: () => undefined,
		} as unknown as BaiduSyncPlugin;

		await BaiduSyncPlugin.prototype.onload.call(plugin);
		settings.autoSyncOnStartup = enabled;
		await vi.advanceTimersByTimeAsync(2_000);

		expect(sync).toHaveBeenCalledTimes(enabled ? 1 : 0);
	});
});

describe('edits during synchronization', () => {
	it('runs one follow-up for user edits made while a sync is busy', async () => {
		vi.useFakeTimers();
		let running = false;
		let finish: () => void = () => undefined;
		const pending = new Promise<void>((resolve) => { finish = resolve; });
		const sync = vi.fn(async () => { running = true; await pending; running = false; });
		const plugin = new BaiduSyncPlugin({} as App, {} as PluginManifest);
		Object.assign(plugin, {
			settings: { ...DEFAULT_SETTINGS, autoSyncOnChange: true },
			app: { vault: { configDir: 'vault-config' } },
			netdiskController: { isSyncing: () => running, syncNow: sync, readLocalHash: async () => 'edited' },
			changeTrigger: new DebouncedSyncTrigger(() => internal.flushChangeSync(), 30_000, { setTimeout, clearTimeout }),
		});
		const internal = plugin as unknown as { handleVaultChange(file: { path: string }): void; flushChangeSync(): Promise<void> };
		plugin.syncNow();
		internal.handleVaultChange({ path: 'note.md' });
		internal.handleVaultChange({ path: 'another.md' });
		finish();
		await vi.advanceTimersByTimeAsync(30_000);
		expect(sync).toHaveBeenCalledTimes(2);
	});
});

describe('changing the destination', () => {
	function harness() {
		const plugin = new BaiduSyncPlugin({} as App, {} as PluginManifest);
		Object.assign(plugin, {
			settings: { ...structuredClone(DEFAULT_SETTINGS), syncBaseline: { 'note.md': 'base' } },
			netdiskController: { isSyncing: () => false },
			saveData: vi.fn(async () => undefined),
		});
		return plugin;
	}
	it('keeps a legacy two-way device enabled and pauses an unrecognized saved direction', async () => {
		const plugin = harness();
		const legacy = { deviceId: 'device-test', deletePropagationEnabled: true, autoSyncOnChange: true };
		Object.assign(plugin, { loadData: async () => legacy });
		await plugin.loadSettings();
		expect(plugin.settings).toMatchObject({ ...legacy, syncDirection: 'two-way', autoSyncPaused: false });
		Object.assign(plugin, { loadData: async () => ({ ...legacy, syncDirection: 'newer-setting' }) });
		await plugin.loadSettings();
		expect(plugin.settings).toMatchObject({ syncDirection: 'two-way', autoSyncPaused: true, deletePropagationEnabled: false });
	});
	it('blocks other runs until the modal closes and passes the accepted scan only once', async () => {
		const plugin = harness();
		const plan = { direction: 'two-way', snapshot: 'abc' };
		const run = vi.fn(async () => undefined);
		Object.assign(plugin, { netdiskController: { isSyncing: () => false, previewSync: async () => plan, syncNow: run } });
		await plugin.previewSync();
		expect(plugin.isSyncRunning()).toBe(true);
		plugin.syncNow();
		pendingReview.close(false);
		expect(plugin.isSyncRunning()).toBe(false);
		expect(run).not.toHaveBeenCalled();
		await plugin.previewSync();
		pendingReview.close(true);
		expect(run).toHaveBeenCalledExactlyOnceWith(plan);
	});
	it('clears the old context and retains automatic preferences while pausing them', async () => {
		const plugin = harness(); plugin.settings.autoSyncOnChange = true;
		await plugin.changeRemoteRoot('/apps/test/new/');
		expect(plugin.settings.remoteRoot).toBe('/apps/test/new');
		expect(plugin.settings.syncBaseline).toEqual({});
		expect(plugin.settings.autoSyncPaused).toBe(true);
		expect(plugin.settings.autoSyncOnChange).toBe(true);
	});
	it('does not change the destination while a task is running', async () => {
		const plugin = harness(); const previous = structuredClone(plugin.settings);
		vi.spyOn(plugin, 'isSyncRunning').mockReturnValue(true);
		await expect(plugin.changeRemoteRoot('/apps/test/new')).rejects.toThrow();
		expect(plugin.settings).toEqual(previous);
	});
	it('rolls back a failed save and releases the configuration lock', async () => {
		const plugin = harness(); const previous = structuredClone(plugin.settings);
		vi.spyOn(plugin, 'saveData').mockImplementation(async () => {
			expect(plugin.isSyncRunning()).toBe(true);
			throw new Error('disk full');
		});
		await expect(plugin.changeRemoteRoot('/apps/test/new')).rejects.toThrow();
		expect(plugin.settings).toEqual(previous);
		expect(plugin.isSyncRunning()).toBe(false);
	});
	it('keeps automatic sync paused if resuming cannot be persisted', async () => {
		const plugin = harness(); plugin.settings.autoSyncPaused = true;
		vi.spyOn(plugin, 'saveData').mockRejectedValue(new Error('disk full'));
		await expect(plugin.setAutoSyncPaused(false)).rejects.toThrow();
		expect(plugin.settings.autoSyncPaused).toBe(true);
	});
	it('persists the direction per device, disarms deletes and preserves the known common version', async () => {
		const plugin = harness();
		const save = vi.spyOn(plugin, 'saveData');
		Object.assign(plugin.settings, { autoSyncOnChange: true, deletePropagationEnabled: true,
			confirmedDeletionScope: 'scope', lastSuccessfulSyncAt: 99 });
		await plugin.changeSyncDirection('download-only');
		expect(plugin.settings).toMatchObject({
			syncDirection: 'download-only', deletePropagationEnabled: false, confirmedDeletionScope: '',
			autoSyncPaused: true, autoSyncOnChange: true, syncBaseline: { 'note.md': 'base' }, lastSuccessfulSyncAt: 0,
		});
		await plugin.changeSyncDirection('two-way');
		expect(plugin.settings.deletePropagationEnabled).toBe(false);
		expect(save).toHaveBeenCalledTimes(2);
	});
	it('does not silently change direction on a busy device or a failed settings write', async () => {
		const plugin = harness();
		const before = structuredClone(plugin.settings);
		vi.spyOn(plugin, 'isSyncRunning').mockReturnValueOnce(true);
		await expect(plugin.changeSyncDirection('upload-only')).rejects.toThrow();
		vi.spyOn(plugin, 'saveData').mockRejectedValueOnce(new Error('disk full'));
		await expect(plugin.changeSyncDirection('download-only')).rejects.toThrow();
		expect(plugin.settings).toEqual(before);
		expect(plugin.isSyncRunning()).toBe(false);
	});
});
