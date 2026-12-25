import { describe, expect, it } from 'vitest';
import {
	getRequiredSecret,
	saveOAuthTokens,
} from '../src/auth/oauth-secret-store';

class FakeSecretStorage {
	readonly values = new Map<string, string>();

	getSecret(id: string): string | null {
		return this.values.get(id) ?? null;
	}

	setSecret(id: string, secret: string): void {
		this.values.set(id, secret);
	}
}

describe('getRequiredSecret', () => {
	it('reads and trims the SecretKey from secret storage', () => {
		const storage = new FakeSecretStorage();
		storage.setSecret('client-secret', '  secret-value  ');

		expect(
			getRequiredSecret(storage, 'client-secret', 'Baidu SecretKey'),
		).toBe('secret-value');
	});

	it('rejects a missing SecretKey', () => {
		const storage = new FakeSecretStorage();

		expect(() =>
			getRequiredSecret(storage, 'client-secret', 'Baidu SecretKey'),
		).toThrow('Baidu SecretKey is not configured.');
	});
});

describe('saveOAuthTokens', () => {
	it('stores access and refresh tokens only in secret storage', () => {
		const storage = new FakeSecretStorage();

		saveOAuthTokens(
			storage,
			{
				accessTokenId: 'access-token-secret',
				refreshTokenId: 'refresh-token-secret',
			},
			{
				accessToken: 'access-token-value',
				refreshToken: 'refresh-token-value',
				expiresIn: 3600,
				scope: 'basic netdisk',
			},
		);

		expect(storage.values).toEqual(
			new Map([
				['access-token-secret', 'access-token-value'],
				['refresh-token-secret', 'refresh-token-value'],
			]),
		);
	});
});
