import type { OAuthTokens, TokenRefreshInput } from './oauth-protocol';
import {
	getRequiredSecret,
	saveOAuthTokens,
	type SecretStoragePort,
	type TokenSecretIds,
} from './oauth-secret-store';

const REFRESH_EARLY_MS = 5 * 60 * 1000;

export interface TokenManagerOptions {
	storage: SecretStoragePort;
	secretIds: TokenSecretIds;
	isAuthorizedApp?: () => boolean;
	apiKey: () => string;
	clientSecretId: () => string;
	expiresAt: () => number;
	now?: () => number;
	refresh: (input: TokenRefreshInput) => Promise<OAuthTokens>;
	saveTokenMetadata: (value: { expiresAt: number; scope: string }) => Promise<void>;
}

export class TokenManager {
	private readonly now: () => number;
	private refreshInFlight: Promise<string> | null = null;

	constructor(private readonly options: TokenManagerOptions) {
		this.now = options.now ?? Date.now;
	}

	async getAccessToken(): Promise<string> {
		if (this.options.isAuthorizedApp?.() === false) {
			throw new Error('Reconnect the configured Baidu application.');
		}
		const accessToken = this.options.storage.getSecret(this.options.secretIds.accessTokenId)?.trim();
		if (accessToken && this.options.expiresAt() > this.now() + REFRESH_EARLY_MS) return accessToken;

		this.refreshInFlight ??= this.refreshToken().finally(() => {
			this.refreshInFlight = null;
		});
		return this.refreshInFlight;
	}

	private async refreshToken(): Promise<string> {
		const refreshToken = getRequiredSecret(
			this.options.storage,
			this.options.secretIds.refreshTokenId,
			'Baidu refresh token',
		);
		const clientSecret = getRequiredSecret(
			this.options.storage,
			this.options.clientSecretId(),
			'Baidu SecretKey',
		);
		const tokens = await this.options.refresh({
			apiKey: this.options.apiKey(),
			clientSecret,
			refreshToken,
		});
		saveOAuthTokens(this.options.storage, this.options.secretIds, tokens);
		await this.options.saveTokenMetadata({
			expiresAt: this.now() + tokens.expiresIn * 1000,
			scope: tokens.scope,
		});
		return tokens.accessToken;
	}
}
