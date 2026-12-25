import { Notice, Plugin, type TAbstractFile } from 'obsidian';
import { BaiduAuthorizationController } from './auth/authorization-controller';
import { registerCommands } from './commands';
import { NetdiskController } from './netdisk/netdisk-controller';
import { DebouncedSyncTrigger, shouldRunScheduledSync } from './sync/auto-sync-policy';
import {
	createSyncDeviceId,
	isSafeDeletionIdentifier,
} from './sync/deletion-event';
import { shouldSyncPath } from './sync/path-policy';
import { SyncStatus } from './sync/sync-status';
import { LocalChangeTracker } from './sync/local-change-tracker';
import { bindSyncContext, normalizeRemoteRoot, resetSyncContext } from './sync/sync-context';
import type { ConflictState } from './sync/conflict-record';
import { readConflictResolutionCursor } from './sync/conflict-resolution-cursor';
import { buildConflictActions } from './ui/conflict-actions';
import {
	ConflictActionModal,
	ConflictListModal,
} from './ui/conflict-modals';
import { DeletedFileRestoreModal } from './ui/deleted-file-restore-modal';
import { SyncCenterModal } from './ui/sync-center-modal';
import { SyncScopeModal } from './ui/sync-scope-modal';
import { SyncReviewModal } from './ui/sync-review-modal';
import { directions, isDirection, type SyncDirection, type SyncReview } from './sync/sync-review';
import { registerSyncEntryPoints } from './ui/sync-entry-points';
import { BaiduSyncSettingTab } from './ui/settings-tab';
import {
	BaiduSyncSettings,
	DEFAULT_SETTINGS,
} from './settings';

export default class BaiduSyncPlugin extends Plugin {
	settings!: BaiduSyncSettings;
	readonly syncStatus = new SyncStatus();
	private authorizationController!: BaiduAuthorizationController;
	private netdiskController!: NetdiskController;
	private changeTrigger!: DebouncedSyncTrigger;
	private lastScheduledAttemptAt = 0;
	private readonly changeTracker = new LocalChangeTracker();
	private unloaded = false;
	private configurationChanging = false;
	private syncCenterModal: SyncCenterModal | null = null;
	private syncScopeModal: SyncScopeModal | null = null;
	private reviewModal: SyncReviewModal | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.authorizationController = new BaiduAuthorizationController(
			this.app,
			() => this.settings,
			() => this.saveSettings(),
			() => { this.syncStatus.set(this.syncStatus.current); this.queueChangeSync(); },
		);
		this.netdiskController = new NetdiskController(
			this.app,
			() => this.settings,
			() => this.saveSettings(),
			(status) => {
				this.syncStatus.set(status);
				if (!this.netdiskController?.isSyncing()) this.queueChangeSync();
			},
			(path, hash) => this.changeTracker.written(path, hash),
		);
		this.changeTrigger = new DebouncedSyncTrigger(() => this.flushChangeSync(), 30_000, window);
		this.registerEvent(this.app.vault.on('create', (file) => this.handleVaultChange(file)));
		this.registerEvent(this.app.vault.on('modify', (file) => this.handleVaultChange(file)));
		this.registerEvent(this.app.vault.on('delete', (file) => this.handleVaultChange(file)));
		this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
			this.handleVaultChange({ path: oldPath } as TAbstractFile);
			this.handleVaultChange(file);
		}));
		this.registerInterval(window.setInterval(() => this.checkScheduledSync(), 60_000));
		this.app.workspace.onLayoutReady(() => {
			if (!this.settings.autoSyncOnStartup) return;
			const startupTimer = window.setTimeout(() => {
				if (this.settings.autoSyncOnStartup && !this.settings.autoSyncPaused) this.syncNow();
			}, 2_000);
			this.register(() => window.clearTimeout(startupTimer));
		});

		registerSyncEntryPoints(this);
		registerCommands(this);
		this.addSettingTab(new BaiduSyncSettingTab(this.app, this));
	}

	async loadSettings(): Promise<void> {
		// Source: https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines#Use+loadData+and+saveData
		this.settings = Object.assign(
			{},
			structuredClone(DEFAULT_SETTINGS),
			(await this.loadData()) as Partial<BaiduSyncSettings>,
		);
		let shouldPersist = false;
		if (!isDirection(this.settings.syncDirection)) {
			this.settings.syncDirection = 'two-way';
			this.settings.autoSyncPaused = true;
			this.settings.deletePropagationEnabled = false;
			this.settings.confirmedDeletionScope = '';
			shouldPersist = true;
		}
		if (this.settings.syncDirection !== 'two-way') {
			this.settings.deletePropagationEnabled = false;
			this.settings.confirmedDeletionScope = '';
		}
		if (!isSafeDeletionIdentifier(this.settings.deviceId)) {
			this.settings.deviceId = createSyncDeviceId();
			shouldPersist = true;
		}
		if (typeof this.settings.deletePropagationEnabled !== 'boolean') {
			this.settings.deletePropagationEnabled = false;
		}
		if (typeof this.settings.deletionScope !== 'string') {
			this.settings.deletionScope = '';
		}
		this.settings.autoSyncIntervalMinutes = Number(this.settings.autoSyncIntervalMinutes) || 0;
		this.settings.changeDebounceSeconds = Math.min(600, Math.max(5, Number(this.settings.changeDebounceSeconds) || 30));
		if (!Array.isArray(this.settings.excludedPatterns)) this.settings.excludedPatterns = [];
		this.settings.excludedPatterns = this.settings.excludedPatterns
			.filter((pattern): pattern is string => typeof pattern === 'string')
			.map((pattern) => pattern.trim())
			.filter(Boolean);
		if (!this.settings.localHashCache || typeof this.settings.localHashCache !== 'object') {
			this.settings.localHashCache = {};
		}
		if (!isRecord(this.settings.deletionEventCache)) {
			this.settings.deletionEventCache = {};
		}
		if (!isRecord(this.settings.deletionEventCursor)) {
			this.settings.deletionEventCursor = {};
		} else {
			for (const [path, revision] of Object.entries(this.settings.deletionEventCursor)) {
				if (!Number.isSafeInteger(revision) || revision < 1) {
					delete this.settings.deletionEventCursor[path];
				}
			}
		}
		if (!isRecord(this.settings.conflictRecordCache)) {
			this.settings.conflictRecordCache = {};
		}
		if (!isRecord(this.settings.conflictBlobCache)) {
			this.settings.conflictBlobCache = {};
		}
		if (typeof this.settings.conflictScope !== 'string') {
			this.settings.conflictScope = '';
		}
		this.settings.conflictResolutionCursor = readConflictResolutionCursor(
			this.settings.conflictResolutionCursor,
		);
		if (!Array.isArray(this.settings.lastSyncErrors)) this.settings.lastSyncErrors = [];
		if (this.settings.accountId) {
			try {
				const oldScope = this.settings.syncScope;
				bindSyncContext(this.settings);
				shouldPersist ||= oldScope !== this.settings.syncScope;
			} catch { this.settings.autoSyncPaused = true; }
		}
		if (shouldPersist) await this.saveSettings();
	}

	async saveSettings(): Promise<void> {
		if (!this.settings.autoSyncOnChange || this.settings.autoSyncPaused) {
			this.changeTrigger?.cancel();
			this.changeTracker?.clear();
		}
		await this.saveData(this.settings);
		// Refresh open views after authorization or settings change without polling.
		this.syncStatus.set(this.syncStatus.current);
	}

	openSyncCenter(): void {
		this.syncCenterModal?.close();
		const modal = new SyncCenterModal(this.app, this);
		this.syncCenterModal = modal;
		modal.setCloseCallback(() => { this.syncCenterModal = null; }).open();
	}

	previewSyncScope(): void {
		this.syncScopeModal?.close();
		const modal = new SyncScopeModal(this.app, this.settings);
		this.syncScopeModal = modal;
		modal.setCloseCallback(() => { this.syncScopeModal = null; }).open();
	}

	isSyncRunning(): boolean {
		return Boolean(this.reviewModal) || this.configurationChanging || this.netdiskController.isSyncing() ||
			Boolean(this.authorizationController?.isAuthorizing?.());
	}

	connectBaiduNetdisk(): void {
		if (this.isSyncRunning()) { new Notice('请等待当前任务完成后再连接账号。'); return; }
		this.authorizationController.start();
	}

	verifyBaiduNetdisk(): Promise<void> {
		if (!this.accountOperationsAvailable()) return Promise.resolve();
		return this.netdiskController.verifyConnection();
	}

	testBaiduTransfer(): Promise<void> {
		if (!this.accountOperationsAvailable()) return Promise.resolve();
		return this.netdiskController.testTransfer();
	}

	async previewSync(): Promise<void> {
		if (this.unloaded || this.isSyncRunning()) return;
		const review = await this.netdiskController.previewSync();
		if (!review || this.unloaded || this.isSyncRunning()) {
			this.queueChangeSync();
			return;
		}
		const modal = new SyncReviewModal(this.app, review, this.settings.remoteRoot);
		this.reviewModal = modal;
		modal.setCloseCallback(() => {
			this.reviewModal = null;
			this.syncStatus.set(this.syncStatus.current);
			if (modal.accepted) this.syncNow(review);
			else this.queueChangeSync();
		}).open();
		this.syncStatus.set(this.syncStatus.current);
	}

	syncNow(review?: SyncReview): void {
		if (this.unloaded || this.isSyncRunning()) return;
		this.changeTrigger?.cancel();
		this.changeTracker.clear();
		this.lastScheduledAttemptAt = Date.now();
		void this.netdiskController.syncNow(review).finally(() => {
			this.syncStatus.set(this.syncStatus.current);
			this.queueChangeSync();
		});
	}

	async changeSyncDirection(direction: SyncDirection): Promise<void> {
		if (this.unloaded || this.isSyncRunning() || !isDirection(direction)) throw new Error('当前无法切换同步方向。');
		const previous = this.settings;
		if (direction === previous.syncDirection) return;
		this.configurationChanging = true;
		this.settings = {
			...previous, syncDirection: direction, autoSyncPaused: true,
			deletePropagationEnabled: false, confirmedDeletionScope: '', lastSuccessfulSyncAt: 0,
			lastSyncSummary: '', lastSyncDetails: [], lastSyncErrors: [], lastSyncOutcome: 'never',
		};
		try {
			await this.saveSettings();
			this.syncStatus.set(`已切换为${directions[direction]}。自动同步已暂停，传播删除已关闭，请先预览。`);
		} catch (error) {
			this.settings = previous;
			this.changeTracker.changed('');
			throw error;
		} finally {
			this.configurationChanging = false;
			this.syncStatus.set(this.syncStatus.current);
			this.queueChangeSync();
		}
	}

	async setAutoSyncPaused(paused: boolean): Promise<void> {
		const previous = this.settings.autoSyncPaused;
		this.settings.autoSyncPaused = paused;
		try { await this.saveSettings(); }
		catch (error) {
			this.settings.autoSyncPaused = previous;
			this.syncStatus.set(this.syncStatus.current);
			this.changeTracker.changed('');
			this.queueChangeSync();
			throw error;
		}
		if (!paused && this.settings.autoSyncOnChange) {
			this.changeTracker.changed('');
			this.queueChangeSync();
		}
	}

	async changeRemoteRoot(value: string): Promise<void> {
		if (this.isSyncRunning()) throw new Error('请等待当前任务完成后再切换目录。');
		const remoteRoot = normalizeRemoteRoot(value);
		if (remoteRoot === this.settings.remoteRoot) return;
		const previous = this.settings;
		this.configurationChanging = true;
		this.settings = { ...previous, remoteRoot };
		resetSyncContext(this.settings);
		this.settings.autoSyncPaused = true;
		try {
			await this.saveSettings();
			this.syncStatus.set(previous.remoteRoot
				? '目录已切换，自动同步已暂停。请先手动同步检查结果。'
				: '目录已保存。请连接百度账号并检查连接。');
		} catch (error) {
			this.settings = previous;
			this.changeTracker.changed('');
			throw error;
		} finally {
			this.configurationChanging = false;
			this.syncStatus.set(this.syncStatus.current);
			this.queueChangeSync();
		}
	}

	restoreDeletedFile(): Promise<void> {
		if (!this.accountOperationsAvailable()) return Promise.resolve();
		return this.showDeletedFileRestore();
	}

	manageSyncConflicts(): Promise<void> {
		if (!this.accountOperationsAvailable()) return Promise.resolve();
		return this.showConflictList();
	}

	private accountOperationsAvailable(): boolean {
		if (this.reviewModal || this.configurationChanging || this.authorizationController?.isAuthorizing?.()) {
			new Notice('请等待账号连接或目录切换完成后再操作。');
			return false;
		}
		return !this.unloaded;
	}

	onunload(): void {
		this.unloaded = true;
		this.reviewModal?.close();
		this.syncCenterModal?.close();
		this.syncScopeModal?.close();
		this.changeTrigger.cancel();
		this.changeTracker.clear();
		this.netdiskController.dispose();
		this.authorizationController?.dispose?.();
	}

	private handleVaultChange(file: TAbstractFile): void {
		delete this.settings.localHashCache?.[file.path];
		if (!this.settings.autoSyncOnChange || this.settings.autoSyncPaused || this.unloaded) return;
		if (!shouldSyncPath(file.path, this.app.vault.configDir, this.settings.excludedPatterns)) return;
		this.changeTracker.changed(file.path);
		this.queueChangeSync();
	}

	private queueChangeSync(): void {
		if (this.unloaded || !this.settings.autoSyncOnChange || this.settings.autoSyncPaused ||
			!this.changeTracker?.pending || this.isSyncRunning()) return;
		this.changeTrigger?.notify(this.settings.changeDebounceSeconds * 1000);
	}

	private async flushChangeSync(): Promise<void> {
		if (this.unloaded || this.settings.autoSyncPaused || !this.settings.autoSyncOnChange || this.isSyncRunning()) return;
		const external = await this.changeTracker.consume((path) => this.netdiskController.readLocalHash(path));
		if (this.unloaded || this.settings.autoSyncPaused || !this.settings.autoSyncOnChange) return;
		if (external && this.isSyncRunning()) this.changeTracker.changed('');
		else if (external) this.syncNow();
		else this.queueChangeSync();
	}

	private checkScheduledSync(): void {
		if (this.unloaded || this.settings.autoSyncPaused || this.isSyncRunning()) return;
		const lastAttempt = Math.max(this.settings.lastSyncAt, this.lastScheduledAttemptAt);
		if (shouldRunScheduledSync(lastAttempt, this.settings.autoSyncIntervalMinutes, Date.now())) this.syncNow();
	}

	private async showDeletedFileRestore(): Promise<void> {
		const view = await this.netdiskController.listDeletedPaths();
		if (!view.available) return;
		if (view.paths.length === 0) {
			new Notice(
				view.readOnly
					? '同步期间只读查看：暂无最近同步缓存的删除记录。'
					: '没有可恢复的逻辑删除文件。',
			);
			return;
		}
		new DeletedFileRestoreModal(
			this.app,
			view.paths,
			async (path) => {
				if (!this.accountOperationsAvailable()) return;
				await this.netdiskController.restoreDeletedPath(path);
			},
			view.readOnly,
		).open();
	}

	private async showConflictList(): Promise<void> {
		const view = await this.netdiskController.listConflicts();
		if (!view.available) return;
		const openStates = view.states.filter((state) =>
			state.status === 'open');
		if (openStates.length === 0) {
			new Notice(
				view.readOnly
					? '同步期间只读查看：最近同步缓存中没有未解决冲突。'
					: '没有未解决的同步冲突。',
			);
			return;
		}
		new ConflictListModal(
			this.app,
			openStates,
			(state) => this.showConflictActions(state),
			view.readOnly,
		).open();
	}

	private showConflictActions(state: ConflictState): void {
		new ConflictActionModal(
			this.app,
			buildConflictActions(state),
			async (action) => {
				if (!this.accountOperationsAvailable()) return;
				const resolved =
					await this.netdiskController.resolveConflictAction(
						state.manifest.conflictId,
						action,
					);
				if (resolved) await this.showConflictList();
			},
		).open();
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
