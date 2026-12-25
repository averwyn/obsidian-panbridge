import type { BaiduSyncSettings } from '../settings';
import { matchesAuthorizedApp } from '../auth/app-binding';
import { normalizeRemoteRoot } from '../sync/sync-context';

type GuideSettings = Pick<BaiduSyncSettings, 'apiKey' | 'clientSecretId' | 'authorizedApiKey' |
	'authorizedSecretId' | 'remoteRoot' | 'accountId' | 'lastSyncAt'>;
export interface SyncCenterAuth {
	hasClientSecret: boolean;
	hasAccessToken: boolean;
	hasRefreshToken: boolean;
}

export function getSyncCenterGuide(settings: GuideSettings, auth: SyncCenterAuth) {
	const canAuthorize = Boolean(settings.apiKey.trim()) && auth.hasClientSecret;
	const hasAuthorization = matchesAuthorizedApp(settings) && (auth.hasAccessToken || auth.hasRefreshToken);
	let validRoot = false;
	try { normalizeRemoteRoot(settings.remoteRoot); validRoot = true; } catch { /* Display setup guidance. */ }
	const canVerify = canAuthorize && hasAuthorization && validRoot;
	const canSync = canVerify && Boolean(settings.accountId);
	let step: 'configure' | 'authorize' | 'verify' | 'first-sync' | 'ready';
	let message: string;
	if (!canAuthorize || !validRoot) {
		step = 'configure';
		message = '第 1 步：打开设置 → PanBridge for Baidu Netdisk，填写自己的 AppKey、选择 SecretKey，并设置网盘目录。';
	} else if (!hasAuthorization) {
		step = 'authorize';
		message = '第 2 步：选择“连接账号”，在浏览器授权后，返回 Obsidian 粘贴一次性授权码。';
	} else if (!settings.accountId) {
		step = 'verify';
		message = '第 3 步：选择“检查连接”，确认账号并准备上方网盘目录。';
	} else if (!settings.lastSyncAt) {
		step = 'first-sync';
		message = '第 4 步：查看本地范围并确认网盘目录，备份后运行首次同步。手动同步稳定后，再到设置中选择自动同步模式。';
	} else {
		step = 'ready';
		message = '可以开始同步。遇到冲突或误删时，使用下方的“处理冲突”或“恢复文件”。授权有效性将在联网时检查，过期令牌会尝试自动刷新。';
	}
	return { step, message, canAuthorize, canVerify, canSync };
}
