import {
	App,
	Notice,
	PluginSettingTab,
	SecretComponent,
	Setting,
	type DropdownComponent,
	type ToggleComponent,
} from 'obsidian';
import type BaiduSyncPlugin from '../main';
import { matchesAuthorizedApp } from '../auth/app-binding';
import { RemoteFolderModal } from './remote-folder-modal';
import { applyAutoSyncPreset, getAutoSyncPreset } from './auto-sync-preset';
import { addDirectionControl } from './sync-direction';

const RESTORE_DELETED_DESCRIPTION =
	'使用最近一次同步缓存选择一个恢复，仅下载所选文件。同步期间可只读查看；首次建立缓存需要联网。';
const MANAGE_CONFLICTS_DESCRIPTION =
	'查看全仓库未解决冲突，选择版本、保留两份或处理删除与修改。同步期间可只读查看；首次建立缓存需要联网。';
const SYNC_NOTICE_DESCRIPTION =
	'在右上角持续显示同步开始、进度、完成和失败通知。关闭后插件将在后台安静运行。';
const DELETE_PROPAGATION_DESCRIPTION =
	'仅双向同步可用。首次启用或更换账号、目录、排除规则后的第一轮只确认范围。批量删除需在预览中确认，网盘保留原文件。';
const SYNC_CENTER_DESCRIPTION =
	'同步会将所选文件的路径和原文传到百度网盘，插件不提供端到端加密。首次同步前请备份并查看本地范围。';
const APP_KEY_DESCRIPTION =
	'填写百度网盘开放平台中自己应用的 AppKey。需要可用的网盘读写权限。';
const SECRET_DESCRIPTION =
	'将该应用的 SecretKey 保存至 Obsidian 密钥存储，在此选择。更换应用后请重新连接账号。';
const AUTO_SYNC_PRESET_DESCRIPTION =
	'请先完成手动同步测试。日常同步会在启动时、编辑停止 30 秒后，以及每 5 分钟运行一次；自定义保留下方配置。';

export class BaiduSyncSettingTab extends PluginSettingTab {
	private stopStatusListening: (() => void) | null = null;
	private presetDropdown: DropdownComponent | null = null;
	private pauseToggle: ToggleComponent | null = null;
	private deleteToggle: ToggleComponent | null = null;
	private refreshDirection: (() => void) | null = null;
	private remoteFolderModal: RemoteFolderModal | null = null;

	constructor(
		app: App,
		private readonly plugin: BaiduSyncPlugin,
	) {
		super(app, plugin);
		plugin.register(() => this.stopStatusUpdates());
		plugin.register(() => this.remoteFolderModal?.close());
	}

	hide(): void {
		this.stopStatusUpdates();
		this.presetDropdown = null;
		this.pauseToggle = null;
		this.deleteToggle = null;
		this.refreshDirection = null;
		super.hide();
	}

	// Obsidian 1.13+ calls this method and skips display(). Older versions ignore it.
	// Source: https://docs.obsidian.md/plugins/guides/migrate-declarative-settings#Path%20B%3A%20dual%20support
	getSettingDefinitions() {
		return [
			{
				name: '同步中心',
				desc: SYNC_CENTER_DESCRIPTION,
				render: (setting: Setting) => this.addSyncCenterButton(setting),
			},
			this.headingDefinition('账号与连接'),
			{
				name: '百度应用标识',
				desc: APP_KEY_DESCRIPTION,
				control: {
					type: 'text',
					key: 'apiKey',
					placeholder: '应用标识',
				},
			},
			{
				name: '百度应用密钥',
				desc: SECRET_DESCRIPTION,
				render: (setting: Setting) => {
					setting.addComponent((container) =>
						new SecretComponent(this.app, container)
							.setValue(this.plugin.settings.clientSecretId)
							.onChange(async (value) => {
								this.plugin.settings.clientSecretId = value;
								await this.plugin.saveSettings();
							}),
					);
				},
			},
			{
				name: '远端目录',
				render: (setting: Setting) => this.addRemoteRoot(setting),
			},
			{
				name: '百度账号连接',
				desc: this.connectionDescription(),
				render: (setting: Setting) => this.addConnectionButton(setting),
			},
			{
				name: '验证网盘空间',
				desc: '按需刷新令牌、验证账号并准备远端文件夹。',
				render: (setting: Setting) => this.addVerifyButton(setting),
			},
			this.headingDefinition('同步操作'),
			{
				name: '同步方向',
				render: (setting: Setting) => { this.refreshDirection = addDirectionControl(setting, this.plugin); },
			},
			{
				name: '测试上传和下载',
				desc: '在远端目录写入并读取一个隐藏测试文件，不会修改仓库笔记。',
				render: (setting: Setting) => this.addTransferTestButton(setting),
			},
			{
				name: '手动同步',
				desc: this.syncDescription(),
				render: (setting: Setting) => this.addSyncButton(setting),
			},
			{
				name: '恢复已删除文件',
				desc: RESTORE_DELETED_DESCRIPTION,
				render: (setting: Setting) => this.addRestoreDeletedButton(setting),
			},
			{
				name: '处理同步冲突',
				desc: MANAGE_CONFLICTS_DESCRIPTION,
				render: (setting: Setting) => this.addManageConflictsButton(setting),
			},
			{
				name: '当前同步状态',
				desc: this.plugin.syncStatus.current,
				render: (setting: Setting) => this.bindSyncStatus(setting),
			},
			{
				name: '显示同步通知',
				desc: SYNC_NOTICE_DESCRIPTION,
				control: { type: 'toggle', key: 'showSyncNotices' },
			},
			{
				name: '传播删除',
				desc: DELETE_PROPAGATION_DESCRIPTION,
				render: (setting: Setting) => this.addDeletionToggle(setting),
			},
			{
				name: '最近同步详情',
				desc: this.detailsDescription(),
			},
			this.headingDefinition('自动同步'),
			{
				name: '暂停自动同步',
				desc: '保留当前模式；暂停期间仍可手动同步，正在运行的任务会继续完成。',
				render: (setting: Setting) => this.addPauseToggle(setting),
			},
			{
				name: '自动同步模式',
				desc: AUTO_SYNC_PRESET_DESCRIPTION,
				render: (setting: Setting) => this.addAutoSyncPreset(setting),
			},
			{
				name: '启动时同步',
				desc: 'Obsidian 工作区就绪后同步一次，默认关闭。',
				render: (setting: Setting) => this.addAutoSyncToggle(setting, 'autoSyncOnStartup'),
			},
			{
				name: '文件变化后同步',
				desc: '本地文件停止变化一段时间后运行，默认关闭。',
				render: (setting: Setting) => this.addAutoSyncToggle(setting, 'autoSyncOnChange'),
			},
			{
				name: '定时同步间隔',
				desc: '两次定时同步之间的分钟数，设为 0 表示关闭。',
				render: (setting: Setting) => this.addAutoSyncNumber(setting, 'autoSyncIntervalMinutes'),
			},
			{
				name: '变化防抖时间',
				desc: '最后一次本地文件变化后等待的秒数（5–600）。',
				render: (setting: Setting) => this.addAutoSyncNumber(setting, 'changeDebounceSeconds'),
			},
			this.headingDefinition('同步范围'),
			{
				name: '排除规则',
				desc: '每行一条，例如 private/**、*.zip。内置规则仍会排除 Obsidian 配置、回收站和同步临时文件。',
				render: (setting: Setting) => this.addExclusionPatterns(setting),
			},
			{
				name: '设备名称',
				desc: '用于区分冲突副本的简短名称，例如 Windows、手机或平板。',
				control: {
					type: 'text',
					key: 'deviceName',
					placeholder: 'Windows',
				},
			},
		];
	}

	display(): void {
		this.containerEl.empty();
		this.addSyncCenterButton(new Setting(this.containerEl)
			.setName('同步中心').setDesc(SYNC_CENTER_DESCRIPTION));
		this.addHeading('账号与连接');

		new Setting(this.containerEl)
			.setName('百度应用标识')
			.setDesc(APP_KEY_DESCRIPTION)
			.addText((text) =>
				text
					.setPlaceholder('应用标识')
					.setValue(this.plugin.settings.apiKey)
					.onChange(async (value) => {
						this.plugin.settings.apiKey = value.trim();
						await this.plugin.saveSettings();
					}),
			);

		// SecretComponent stores only a secret reference in data.json.
		// Source: https://docs.obsidian.md/plugins/guides/secret-storage
		new Setting(this.containerEl)
			.setName('百度应用密钥')
			.setDesc(SECRET_DESCRIPTION)
			.addComponent((container) =>
				new SecretComponent(this.app, container)
					.setValue(this.plugin.settings.clientSecretId)
					.onChange(async (value) => {
						this.plugin.settings.clientSecretId = value;
						await this.plugin.saveSettings();
					}),
			);

		this.addRemoteRoot(new Setting(this.containerEl).setName('远端目录'));
		new Setting(this.containerEl)
			.setName('百度账号连接')
			.setDesc(this.connectionDescription())
			.addButton((button) =>
				button
					.setButtonText('连接账号')
					.setCta()
					.onClick(() => this.plugin.connectBaiduNetdisk()),
			);

		new Setting(this.containerEl)
			.setName('验证网盘空间')
			.setDesc('按需刷新令牌、验证账号并准备远端文件夹。')
			.addButton((button) =>
				button.setButtonText('验证并准备').onClick(() => this.plugin.verifyBaiduNetdisk()),
			);

		this.addHeading('同步操作');
		this.refreshDirection = addDirectionControl(new Setting(this.containerEl), this.plugin);

		new Setting(this.containerEl)
			.setName('测试上传和下载')
			.setDesc('在远端目录写入并读取一个隐藏测试文件，不会修改仓库笔记。')
			.addButton((button) =>
				button.setButtonText('运行传输测试').onClick(() => this.plugin.testBaiduTransfer()),
			);

		this.addSyncButton(new Setting(this.containerEl).setName('手动同步').setDesc(this.syncDescription()));

		this.addRestoreDeletedButton(
			new Setting(this.containerEl)
				.setName('恢复已删除文件')
				.setDesc(RESTORE_DELETED_DESCRIPTION),
		);

		this.addManageConflictsButton(
			new Setting(this.containerEl)
				.setName('处理同步冲突')
				.setDesc(MANAGE_CONFLICTS_DESCRIPTION),
		);

		this.bindSyncStatus(new Setting(this.containerEl).setName('当前同步状态'));

		new Setting(this.containerEl)
			.setName('显示同步通知')
			.setDesc(SYNC_NOTICE_DESCRIPTION)
			.addToggle((toggle) => toggle.setValue(this.plugin.settings.showSyncNotices).onChange(async (value) => {
				this.plugin.settings.showSyncNotices = value;
				await this.plugin.saveSettings();
			}));

		this.addDeletionToggle(new Setting(this.containerEl)
			.setName('传播删除')
			.setDesc(DELETE_PROPAGATION_DESCRIPTION));

		new Setting(this.containerEl)
			.setName('最近同步详情')
			.setDesc(this.detailsDescription());

		this.addHeading('自动同步');
		this.addPauseToggle(new Setting(this.containerEl).setName('暂停自动同步')
			.setDesc('保留当前模式；暂停期间仍可手动同步，正在运行的任务会继续完成。'));
		this.addAutoSyncPreset(new Setting(this.containerEl)
			.setName('自动同步模式').setDesc(AUTO_SYNC_PRESET_DESCRIPTION));

		this.addAutoSyncToggle(new Setting(this.containerEl)
			.setName('启动时同步')
			.setDesc('Obsidian 工作区就绪后同步一次，默认关闭。'), 'autoSyncOnStartup');

		this.addAutoSyncToggle(new Setting(this.containerEl)
			.setName('文件变化后同步')
			.setDesc('本地文件停止变化一段时间后运行，默认关闭。'), 'autoSyncOnChange');

		this.addAutoSyncNumber(new Setting(this.containerEl)
			.setName('定时同步间隔')
			.setDesc('两次定时同步之间的分钟数，设为 0 表示关闭。'), 'autoSyncIntervalMinutes');

		this.addAutoSyncNumber(new Setting(this.containerEl)
			.setName('变化防抖时间')
			.setDesc('最后一次本地文件变化后等待的秒数（5–600）。'), 'changeDebounceSeconds');

		this.addHeading('同步范围');

		this.addExclusionPatterns(new Setting(this.containerEl)
			.setName('排除规则')
			.setDesc('每行一条，例如 private/**、*.zip。'));

		new Setting(this.containerEl)
			.setName('设备名称')
			.setDesc('用于区分冲突副本的简短名称，例如 Windows、手机或平板。')
			.addText((text) =>
				text
					.setPlaceholder('Windows')
					.setValue(this.plugin.settings.deviceName)
					.onChange(async (value) => {
						this.plugin.settings.deviceName = value.trim();
						await this.plugin.saveSettings();
					}),
			);

	}

	private addRemoteRoot(setting: Setting): void {
		setting.setDesc(this.plugin.settings.remoteRoot || '填写应用名称和仓库子目录，生成专属网盘路径。')
			.addButton((button) => button
			.setButtonText(this.plugin.settings.remoteRoot ? '更改目录' : '设置目录').onClick(() => {
				this.remoteFolderModal?.close();
				this.remoteFolderModal = new RemoteFolderModal(this.app, this.plugin.settings.remoteRoot, async (root) => {
					await this.plugin.changeRemoteRoot(root);
					setting.setDesc(this.plugin.settings.remoteRoot);
					button.setButtonText('更改目录');
				});
				this.remoteFolderModal.setCloseCallback(() => { this.remoteFolderModal = null; }).open();
			}));
	}

	private addSyncCenterButton(setting: Setting): void {
		setting.addButton((button) => button
			.setButtonText('打开同步中心').setCta()
			.onClick(() => this.plugin.openSyncCenter()));
	}

	private addDeletionToggle(setting: Setting): void {
		setting.addToggle((toggle) => {
			this.deleteToggle = toggle;
			toggle.setValue(this.plugin.settings.deletePropagationEnabled)
			.setDisabled(this.plugin.settings.syncDirection !== 'two-way')
			.onChange(async (enabled) => {
				const settings = this.plugin.settings;
				const previous = settings.deletePropagationEnabled;
				const oldScope = settings.confirmedDeletionScope;
				if (this.plugin.isSyncRunning() || settings.syncDirection !== 'two-way') {
					toggle.setValue(previous);
					new Notice('请等待当前任务完成后再更改删除设置。');
					return;
				}
				settings.deletePropagationEnabled = enabled;
				settings.confirmedDeletionScope = '';
				try { await this.plugin.saveSettings(); }
				catch {
					settings.deletePropagationEnabled = previous;
					settings.confirmedDeletionScope = oldScope;
					toggle.setValue(previous);
					new Notice('删除设置未保存，请重试。');
				}
			});
		});
	}

	private addPauseToggle(setting: Setting): void {
		setting.addToggle((toggle) => {
			this.pauseToggle = toggle;
			toggle.setValue(this.plugin.settings.autoSyncPaused)
				.onChange((value) => this.plugin.setAutoSyncPaused(value));
		});
	}

	private addAutoSyncPreset(setting: Setting): void {
		setting.addDropdown((dropdown) => {
			this.presetDropdown = dropdown;
			dropdown
			.addOption('manual', '仅手动')
			.addOption('daily', '日常同步')
			.addOption('custom', '自定义')
			.setValue(getAutoSyncPreset(this.plugin.settings))
			.onChange(async (value) => {
				if (value !== 'manual' && value !== 'daily') return;
				Object.assign(this.plugin.settings, applyAutoSyncPreset(this.plugin.settings, value));
				await this.plugin.saveSettings();
				this.refreshSettings();
			});
		});
	}

	private addAutoSyncToggle(setting: Setting, key: 'autoSyncOnStartup' | 'autoSyncOnChange'): void {
		setting.addToggle((toggle) => toggle.setValue(this.plugin.settings[key]).onChange(async (value) => {
			this.plugin.settings[key] = value;
			await this.saveAutoSyncDetails();
		}));
	}

	private addAutoSyncNumber(setting: Setting, key: 'autoSyncIntervalMinutes' | 'changeDebounceSeconds'): void {
		setting.addText((text) => text.setValue(String(this.plugin.settings[key])).onChange(async (value) => {
			this.plugin.settings[key] = key === 'changeDebounceSeconds'
				? Math.min(600, Math.max(5, nonNegativeNumber(value, 30)))
				: nonNegativeNumber(value, 0);
			await this.saveAutoSyncDetails();
		}));
	}

	private async saveAutoSyncDetails(): Promise<void> {
		this.presetDropdown?.setValue(getAutoSyncPreset(this.plugin.settings));
		await this.plugin.saveSettings();
	}

	private refreshSettings(): void {
		// Declarative settings require update(); older versions retain display().
		// https://docs.obsidian.md/plugins/guides/migrate-declarative-settings#Common%20pitfalls
		const runtimeTab = this as PluginSettingTab & { update?: () => void };
		if (typeof runtimeTab.update === 'function') runtimeTab.update();
		else this.display();
	}

	private addConnectionButton(setting: Setting): void {
		setting.addButton((button) =>
			button
				.setButtonText('连接账号')
				.setCta()
				.onClick(() => this.plugin.connectBaiduNetdisk()),
		);
	}

	private addVerifyButton(setting: Setting): void {
		setting.addButton((button) =>
			button.setButtonText('验证并准备').onClick(() => this.plugin.verifyBaiduNetdisk()),
		);
	}

	private addTransferTestButton(setting: Setting): void {
		setting.addButton((button) =>
			button.setButtonText('运行传输测试').onClick(() => this.plugin.testBaiduTransfer()),
		);
	}

	private headingDefinition(name: string) {
		// Render may return a cleanup callback, never a Setting instance.
		return { name, render: (setting: Setting): void => { setting.setHeading(); } };
	}

	private addHeading(name: string): void {
		// Obsidian recommends Setting.setHeading() instead of custom heading elements.
		// Source: https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines#Use%20%60setHeading%60%20instead%20of%20a%20%60%3Ch1%3E%60%2C%20%60%3Ch2%3E%60
		new Setting(this.containerEl).setName(name).setHeading();
	}

	private addSyncButton(setting: Setting): void {
		setting.addButton((button) => button.setButtonText('预览同步').onClick(() => this.plugin.previewSync()));
		setting.addButton((button) =>
			button.setButtonText('立即同步').setCta().onClick(() => this.plugin.syncNow()),
		);
	}

	private addRestoreDeletedButton(setting: Setting): void {
		setting.addButton((button) =>
			button
				.setButtonText('选择文件')
				.onClick(() => this.plugin.restoreDeletedFile()),
		);
	}

	private addManageConflictsButton(setting: Setting): void {
		setting.addButton((button) =>
			button
				.setButtonText('查看冲突')
				.onClick(() => this.plugin.manageSyncConflicts()),
		);
	}

	private bindSyncStatus(setting: Setting): void {
		this.stopStatusUpdates();
		setting.setDesc(this.plugin.syncStatus.current);
		const description = setting.descEl;
		this.stopStatusListening = this.plugin.syncStatus.subscribe((status) => {
			description.setText(status);
			this.pauseToggle?.setValue(this.plugin.settings.autoSyncPaused);
			this.refreshDirection?.();
			this.deleteToggle?.setValue(this.plugin.settings.deletePropagationEnabled)
				.setDisabled(this.plugin.settings.syncDirection !== 'two-way' || this.plugin.isSyncRunning());
		});
	}

	private stopStatusUpdates(): void {
		this.stopStatusListening?.();
		this.stopStatusListening = null;
	}

	private addExclusionPatterns(setting: Setting): void {
		setting.addTextArea((text) => text
			.setPlaceholder('private/**\n*.zip')
			.setValue(this.plugin.settings.excludedPatterns.join('\n'))
			.onChange(async (value) => {
				if (this.plugin.isSyncRunning()) {
					text.setValue(this.plugin.settings.excludedPatterns.join('\n'));
					new Notice('请在同步或预览结束后再修改排除规则。');
					return;
				}
				this.plugin.settings.excludedPatterns = parseExcludedPatterns(value);
				this.plugin.settings.confirmedDeletionScope = '';
				await this.plugin.saveSettings();
			}));
	}

	private syncDescription(): string {
		if (!this.plugin.settings.lastSyncAt) {
			return this.plugin.settings.deletePropagationEnabled
				? '尚未完成同步。删除将保留网盘原文件并传播到其他已启用设备。'
				: '尚未完成同步。删除传播尚未启用，冲突文件不会被覆盖。';
		}
		return `最近同步：${new Date(this.plugin.settings.lastSyncAt).toLocaleString()}。${this.plugin.settings.lastSyncSummary}`;
	}

	private detailsDescription(): string {
		return this.plugin.settings.lastSyncDetails.length
			? this.plugin.settings.lastSyncDetails.slice(-20).join('\n')
			: '尚无文件操作记录。';
	}

	private connectionDescription(): string {
		if (this.plugin.settings.authorizedApiKey && !matchesAuthorizedApp(this.plugin.settings)) {
			return '百度应用配置已更改，请重新连接账号。';
		}
		const account = this.plugin.settings.accountName
			? `：${this.plugin.settings.accountName}`
			: '';
		if (!this.plugin.settings.tokenExpiresAt && !this.plugin.settings.accountId && !account) {
			return '尚未连接百度账号。';
		}
		if (this.plugin.settings.tokenExpiresAt <= Date.now()) {
			return `已授权${account}，访问令牌已过期；下次验证或同步时会尝试刷新，失败后再重新连接。`;
		}
		return `已连接${account}，授权范围：${this.plugin.settings.grantedScope}。`;
	}
}

export function parseExcludedPatterns(value: string): string[] {
	return [...new Set(value.split(/\r?\n/gu).map((pattern) => pattern.trim()).filter(Boolean))];
}

function nonNegativeNumber(value: string, fallback: number): number {
	const parsed = Number(value);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}
