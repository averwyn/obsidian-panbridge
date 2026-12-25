import { App, Notice } from 'obsidian';
import type { BaiduSyncSettings } from '../settings';
import { AuthorizationCodeModal } from '../ui/authorization-code-modal';
import { exchangeAuthorizationCode } from './oauth-client';
import { BaiduOAuthError, buildAuthorizationUrl } from './oauth-protocol';
import {
	getRequiredSecret,
	saveOAuthTokens,
	SecretNotConfiguredError,
} from './oauth-secret-store';
import { requestBaiduOAuthJson } from './obsidian-oauth-requester';

export const ACCESS_TOKEN_SECRET_ID = 'panbridge-access-token';
export const REFRESH_TOKEN_SECRET_ID = 'panbridge-refresh-token';

export class BaiduAuthorizationController {
	private modal: AuthorizationCodeModal | null = null;
	private submitting = false;
	private disposed = false;
	isAuthorizing(): boolean { return this.modal !== null || this.submitting; }
	dispose(): void { this.disposed = true; this.modal?.close(); }
	constructor(
		private readonly app: App,
		private readonly getSettings: () => BaiduSyncSettings,
		private readonly saveSettings: () => Promise<void>,
		private readonly stateChanged: () => void = () => undefined,
	) {}

	start(): void {
		if (this.disposed || this.isAuthorizing()) return;
		try {
			const settings = this.getSettings();
			if (!settings.apiKey.trim()) {
				new Notice('请先在插件设置中填写百度应用标识，再连接账号。');
				return;
			}
			const authorizationUrl = buildAuthorizationUrl(settings.apiKey);
			if ([ACCESS_TOKEN_SECRET_ID, REFRESH_TOKEN_SECRET_ID].includes(settings.clientSecretId)) {
				new Notice('请选择应用密钥，不能使用插件的访问令牌或刷新令牌。');
				return;
			}
			getRequiredSecret(
				this.app.secretStorage,
				settings.clientSecretId,
				'Baidu SecretKey',
			);

			activeWindow.open(
				authorizationUrl,
				'_blank',
				'noopener,noreferrer',
			);

			this.modal = new AuthorizationCodeModal(this.app, async (code) =>
				this.complete(code),
			);
			this.modal.setCloseCallback(() => { this.modal = null; this.stateChanged(); }).open();
			this.stateChanged();
		} catch (error) {
			this.modal = null;
			this.stateChanged();
			if (error instanceof SecretNotConfiguredError) {
				new Notice('未找到百度应用密钥。请在插件设置中保存或选择密钥，再连接账号。');
				return;
			}
			if (error instanceof BaiduOAuthError) {
				new Notice('无法发起百度授权。请检查插件设置中的百度应用标识。');
				return;
			}

			new Notice('无法打开百度授权页面。请检查网络和浏览器设置后重试。');
		}
	}

	private async complete(code: string): Promise<void> {
		const settings = this.getSettings();
		const apiKey = settings.apiKey.trim();
		const clientSecretId = settings.clientSecretId;
		const clientSecret = getRequiredSecret(
			this.app.secretStorage,
			settings.clientSecretId,
			'Baidu SecretKey',
		);

		this.submitting = true;
		try {
			const tokens = await exchangeAuthorizationCode(
				{
					apiKey,
					clientSecret,
					code,
				},
				requestBaiduOAuthJson,
			);
			if (this.disposed) return;
			// Persist the unverified state before replacing credentials, so a failed
			// metadata save cannot reload old account state with another account's token.
			settings.accountId = '';
			settings.accountName = '';
			settings.autoSyncPaused = true;
			settings.tokenExpiresAt = 0;
			settings.authorizedApiKey = '';
			settings.authorizedSecretId = '';
			await this.saveSettings();
			if (this.disposed) return;
			saveOAuthTokens(
				this.app.secretStorage,
				{
					accessTokenId: ACCESS_TOKEN_SECRET_ID,
					refreshTokenId: REFRESH_TOKEN_SECRET_ID,
				},
				tokens,
			);
			settings.tokenExpiresAt = Date.now() + tokens.expiresIn * 1000;
			settings.authorizedApiKey = apiKey;
			settings.authorizedSecretId = clientSecretId;
			settings.grantedScope = tokens.scope;
			await this.saveSettings();
			new Notice('百度网盘账号已连接。请在同步中心选择“检查连接”，或在插件设置中选择“验证网盘空间”。');
		} catch (error) {
			if (
				error instanceof SecretNotConfiguredError ||
				(error instanceof Error && error.name === 'BaiduOAuthError')
			) {
				throw error;
			}

			throw new Error(
				'暂时无法完成百度授权。请检查网络连接后重试。',
			);
		} finally {
			this.submitting = false;
			this.stateChanged();
		}
	}
}
