import { App, Modal, Notice, Setting, type ButtonComponent } from 'obsidian';
import type BaiduSyncPlugin from '../main';
import { ACCESS_TOKEN_SECRET_ID, REFRESH_TOKEN_SECRET_ID } from '../auth/authorization-controller';
import { getSyncCenterGuide } from './sync-center-model';
import { getAutoSyncPreset } from './auto-sync-preset';
import { addDirectionControl } from './sync-direction';

export type SyncCenterHost = Pick<BaiduSyncPlugin,
	'settings' | 'syncStatus' | 'isSyncRunning' | 'syncNow' | 'connectBaiduNetdisk' |
	'verifyBaiduNetdisk' | 'testBaiduTransfer' | 'previewSyncScope' | 'previewSync' | 'changeSyncDirection' |
	'manageSyncConflicts' | 'restoreDeletedFile' | 'setAutoSyncPaused'>;

export class SyncCenterModal extends Modal {
	private unsubscribe: (() => void) | null = null;
	private refreshView: () => void = () => undefined;
	private busy = false;
	private opened = false;

	constructor(app: App, private readonly host: SyncCenterHost) { super(app); }

	onOpen(): void {
		this.opened = true;
		this.setTitle('百度同步中心');
		this.modalEl.addClass('panbridge-modal');
		this.contentEl.addClass('panbridge-panel');
		const account = new Setting(this.contentEl).setName('账号与网盘目录');
		const guide = this.contentEl.createEl('p', { cls: 'panbridge-hint' });
		const status = new Setting(this.contentEl).setName('当前状态');
		status.settingEl.addClass('panbridge-current');
		status.descEl.setAttribute('role', 'status');
		const lastSuccess = this.contentEl.createEl('p', { cls: 'panbridge-hint' });
		const refreshDirection = addDirectionControl(new Setting(this.contentEl), this.host);
		const automatic = new Setting(this.contentEl).setName('自动同步');
		let pause: ButtonComponent;
		automatic.addButton((button) => {
			pause = button.onClick(() => this.perform(() =>
				this.host.setAutoSyncPaused(!this.host.settings.autoSyncPaused), true));
		});
		const sync = new Setting(this.contentEl).setName('同步文件');
		let preview: ButtonComponent;
		sync.addButton((button) => {
			preview = button.setButtonText('预览同步').onClick(() => this.perform(() => this.host.previewSync()));
		});
		let syncButton: ButtonComponent;
		sync.addButton((button) => {
			syncButton = button.setButtonText('立即同步').setCta().onClick(() => {
				this.host.syncNow();
				this.refreshView();
			});
		});
		sync.addButton((button) => button.setButtonText('查看本地范围')
			.onClick(() => this.host.previewSyncScope()));
		const connection = this.contentEl.createEl('details', { cls: 'panbridge-disclosure' });
		connection.createEl('summary', { text: '连接与排查' });
		const help = new Setting(connection).setName('连接检查');
		let connect: ButtonComponent;
		let verify: ButtonComponent;
		let transfer: ButtonComponent;
		help.addButton((button) => {
			connect = button.setButtonText('连接账号').onClick(() => this.host.connectBaiduNetdisk());
		});
		help.addButton((button) => {
			verify = button.setButtonText('检查连接').onClick(() =>
				this.perform(() => this.host.verifyBaiduNetdisk()));
		});
		help.addButton((button) => {
			transfer = button.setButtonText('测试传输').onClick(() =>
				this.perform(() => this.host.testBaiduTransfer()));
		});
		const recovery = new Setting(this.contentEl).setName('冲突与恢复');
		let conflicts: ButtonComponent;
		let restore: ButtonComponent;
		recovery.addButton((button) => {
			conflicts = button.setButtonText('处理冲突').onClick(() =>
				this.perform(() => this.host.manageSyncConflicts(), true));
		});
		recovery.addButton((button) => {
			restore = button.setButtonText('恢复文件').onClick(() =>
				this.perform(() => this.host.restoreDeletedFile(), true));
		});
		const result = new Setting(this.contentEl).setName('最近同步结果');
		const filter = new Setting(this.contentEl).setName('文件记录');
		let errorsOnly = false;
		let errorFilter: ButtonComponent;
		filter.addButton((button) => {
			errorFilter = button.onClick(() => { errorsOnly = !errorsOnly; this.refreshView(); });
		});
		const detailsCaption = this.contentEl.createEl('p');
		const details = this.contentEl.createEl('ol', { cls: 'panbridge-detail-list' });
		this.contentEl.createEl('p', {
			text: '自动同步模式、设备名称和排除规则可在插件设置中调整。',
			cls: 'panbridge-hint',
		});
		let previousDetails = '';
		let previousStep = '';
		let previousAttempt = -1;
		this.refreshView = () => {
			const settings = this.host.settings;
			const readSecret = (id: string) => Boolean(id && this.app.secretStorage.getSecret(id));
			const guidance = getSyncCenterGuide(settings, {
				hasClientSecret: readSecret(settings.clientSecretId),
				hasAccessToken: readSecret(ACCESS_TOKEN_SECRET_ID),
				hasRefreshToken: readSecret(REFRESH_TOKEN_SECRET_ID),
			});
			const running = this.busy || this.host.isSyncRunning();
			const oneWay = settings.syncDirection !== 'two-way';
			help.setDesc(settings.syncDirection === 'download-only'
				? '仅下载需要已存在的网盘目录。检查连接不会新建目录，测试传输已停用。'
				: '检查连接会准备网盘目录。测试传输会写入并读取一个隐藏测试文件。');
			refreshDirection(running);
			preview.setDisabled(running || !guidance.canSync);
			recovery.setDesc(oneWay ? '处理冲突或恢复已删除文件前，请先切换到双向同步。'
				: running ? '当前任务结束前，仅可查看已缓存的冲突与删除记录。' : '');
			account.setDesc(`${settings.accountName || '账号待检查'} · ${this.app.vault.getName()}\n${settings.remoteRoot || '尚未填写网盘目录'}`);
			guide.setText(guidance.message);
			guide.hidden = guidance.step === 'ready';
			if (previousStep !== guidance.step) {
				connection.open = guidance.step !== 'ready';
				previousStep = guidance.step;
			}
			status.setDesc(this.host.syncStatus.current);
			status.settingEl.setAttribute('data-outcome', running ? 'running' : settings.lastSyncOutcome);
			lastSuccess.setText(settings.lastSuccessfulSyncAt
				? `上次完整同步成功：${new Date(settings.lastSuccessfulSyncAt).toLocaleString()}`
				: '尚无完整同步成功记录。');
			const preset = getAutoSyncPreset(settings);
			automatic.setDesc(preset === 'manual' ? '仅手动' : settings.autoSyncPaused
				? `已暂停${running ? '；当前任务会继续完成' : ''}`
				: preset === 'daily' ? '日常同步 · 编辑后 30 秒，每 5 分钟' : '自定义模式');
			pause.buttonEl.hidden = preset === 'manual';
			pause.setButtonText(settings.autoSyncPaused ? '恢复自动同步' : '暂停自动同步').setDisabled(this.busy);
			const errors = settings.lastSyncErrors;
			syncButton.setDisabled(running || !guidance.canSync)
				.setButtonText(running ? '请稍候…' : errors.length ? '重试同步' : '立即同步');
			connect.setDisabled(running || !guidance.canAuthorize);
			verify.setDisabled(running || !guidance.canVerify);
			transfer.setDisabled(running || !guidance.canSync || settings.syncDirection === 'download-only');
			conflicts.setDisabled(this.busy || !guidance.canSync || oneWay);
			restore.setDisabled(this.busy || !guidance.canSync || oneWay);
			result.setDesc(settings.lastSyncSummary || '尚未运行同步。');
			if (previousAttempt !== settings.lastSyncAttemptAt) {
				errorsOnly = errors.length > 0;
				previousAttempt = settings.lastSyncAttemptAt;
			}
			filter.settingEl.toggle(errors.length > 0);
			filter.setDesc('重试会重新比较本地与网盘，只传输仍需更新的文件。');
			errorFilter.setButtonText(errorsOnly ? '显示全部' : `只看失败（${errors.length}）`);
			const shown = errorsOnly ? errors : settings.lastSyncDetails;
			const recent = shown.slice(-100);
			const signature = JSON.stringify([errorsOnly, shown.length, recent]);
			if (signature !== previousDetails) {
				previousDetails = signature;
				details.empty();
				for (const detail of recent) details.createEl('li', { text: detail });
				detailsCaption.setText(recent.length
					? `${errorsOnly ? '失败记录' : '最近一次记录'}（显示 ${recent.length} / ${shown.length} 条）`
					: '尚无文件操作记录。');
			}
		};
		this.unsubscribe = this.host.syncStatus.subscribe(() => this.refreshView());
		this.refreshView();
	}

	onClose(): void {
		this.opened = false;
		this.unsubscribe?.();
		this.unsubscribe = null;
		this.refreshView = () => undefined;
		this.contentEl.empty();
	}

	private async perform(action: () => Promise<void>, allowDuringSync = false): Promise<void> {
		if (this.busy || (!allowDuringSync && this.host.isSyncRunning())) return;
		this.busy = true;
		this.refreshView();
		try {
			await action();
		} catch {
			new Notice('操作未完成，请检查连接后重试。');
		} finally {
			this.busy = false;
			if (this.opened) this.refreshView();
		}
	}
}
