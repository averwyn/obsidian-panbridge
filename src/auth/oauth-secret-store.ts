import type { OAuthTokens } from './oauth-protocol';

export interface SecretStoragePort {
	getSecret(id: string): string | null;
	setSecret(id: string, secret: string): void;
}

export interface TokenSecretIds {
	accessTokenId: string;
	refreshTokenId: string;
}

export class SecretNotConfiguredError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'SecretNotConfiguredError';
	}
}

export function getRequiredSecret(
	storage: SecretStoragePort,
	id: string,
	label: string,
): string {
	const value = storage.getSecret(id)?.trim();
	if (!value) {
		throw new SecretNotConfiguredError(`${label} is not configured.`);
	}

	return value;
}

export function saveOAuthTokens(
	storage: SecretStoragePort,
	secretIds: TokenSecretIds,
	tokens: OAuthTokens,
): void {
	storage.setSecret(secretIds.accessTokenId, tokens.accessToken);
	storage.setSecret(secretIds.refreshTokenId, tokens.refreshToken);
}
