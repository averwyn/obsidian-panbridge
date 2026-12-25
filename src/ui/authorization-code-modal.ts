import { App, Modal, Notice, Setting } from 'obsidian';
import { BaiduOAuthError } from '../auth/oauth-protocol';
import { SecretNotConfiguredError } from '../auth/oauth-secret-store';

export class AuthorizationCodeModal extends Modal {
	private code = '';
	private submitting = false;
	private session = 0;
	private clearCodeInput: (() => void) | null = null;

	constructor(
		app: App,
		private readonly onSubmit: (code: string) => Promise<void>,
	) {
		super(app);
	}

	onOpen(): void {
		const session = ++this.session;
		this.code = '';
		this.submitting = false;
		this.setTitle('连接百度网盘账号');
		this.contentEl.createEl('p', {
			text: '在浏览器中完成百度授权后，将页面显示的一次性授权码粘贴到下方。',
		});

		new Setting(this.contentEl)
			.setName('一次性授权码')
			.setDesc('授权码仅用于本次连接，不会保存到插件设置。')
			.addText((text) => {
				text
					.setPlaceholder('粘贴百度页面显示的授权码')
					.onChange((value) => {
						this.code = value;
					});
				text.inputEl.type = 'password';
				text.inputEl.autocomplete = 'off';
				this.clearCodeInput = () => { text.inputEl.value = ''; };
			});

		new Setting(this.contentEl).addButton((button) =>
			button
				.setButtonText('完成连接')
				.setCta()
				.onClick(async () => {
					if (session !== this.session || this.submitting) return;
					const code = this.code.trim();
					if (!code) {
						new Notice('请先粘贴百度页面显示的一次性授权码。');
						return;
					}
					this.submitting = true;
					button.setDisabled(true);
					button.setButtonText('正在连接…');
					try {
						await this.onSubmit(code);
						if (session === this.session) this.close();
					} catch (error) {
						if (session !== this.session) return;
						new Notice(publicAuthorizationError(error));
					} finally {
						if (session === this.session) {
							this.submitting = false;
							button.setDisabled(false);
							button.setButtonText('完成连接');
						}
					}
				}),
		);
	}

	onClose(): void {
		this.session++;
		this.code = '';
		this.submitting = false;
		this.clearCodeInput?.();
		this.clearCodeInput = null;
		this.contentEl.empty();
	}
}

function publicAuthorizationError(error: unknown): string {
	if (error instanceof BaiduOAuthError) {
		switch (error.code) {
			case 'invalid_grant':
				return '授权码已失效或已使用。请重新发起连接，获取新的授权码。';
			case 'invalid_client':
			case 'missing_configuration':
				return '百度应用凭据不完整或无效。请检查插件设置中的 AppKey 和 SecretKey。';
			case 'invalid_scope':
				return '百度应用尚未获准访问网盘。请检查应用的网盘权限后重新授权。';
			default:
				return '百度未能完成授权。请检查应用配置后重新获取授权码。';
		}
	}

	if (error instanceof SecretNotConfiguredError) {
		return '未找到百度应用密钥。请在插件设置中选择已保存的密钥，再重新连接。';
	}

	return '暂时无法完成百度授权。请检查网络连接后重试。';
}
