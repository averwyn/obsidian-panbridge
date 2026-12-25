import { describe, expect, it } from 'vitest';
import { TokenManager } from '../src/auth/token-manager';

describe('TokenManager', () => {
	it('refreshes once when only the refresh token remains, without crossing app boundaries', async () => {
		const secrets = new Map([['client', 'secret'], ['refresh', 'refresh-token']]);
		let authorized = false;
		let calls = 0;
		const manager = new TokenManager({
			storage: mapStorage(secrets),
			secretIds: { accessTokenId: 'access', refreshTokenId: 'refresh' },
			isAuthorizedApp: () => authorized,
			apiKey: () => 'app-key', clientSecretId: () => 'client',
			expiresAt: () => 2_000_000, now: () => 1_000_000,
			saveTokenMetadata: async () => undefined,
			refresh: async () => {
				calls++;
				return { accessToken: 'new-token', refreshToken: 'rotated', expiresIn: 3600, scope: 'netdisk' };
			},
		});
		await expect(manager.getAccessToken()).rejects.toThrow();
		expect(calls).toBe(0);
		authorized = true;
		const results = await Promise.all([manager.getAccessToken(), manager.getAccessToken()]);
		expect(results).toEqual(['new-token', 'new-token']);
		expect(calls).toBe(1);
		expect(secrets.get('refresh')).toBe('rotated');
		authorized = false;
		await expect(manager.getAccessToken()).rejects.toThrow();
	});

	it('returns the existing access token when it is not near expiry', async () => {
		const secrets = new Map([
			['access', 'access-token'],
			['refresh', 'refresh-token'],
			['client', 'client-secret'],
		]);
		const manager = new TokenManager({
			storage: mapStorage(secrets),
			secretIds: { accessTokenId: 'access', refreshTokenId: 'refresh' },
			apiKey: () => 'api-key',
			clientSecretId: () => 'client',
			expiresAt: () => 2_000_000,
			now: () => 1_000_000,
			saveTokenMetadata: async () => undefined,
			refresh: async () => {
				throw new Error('refresh should not run');
			},
		});

		await expect(manager.getAccessToken()).resolves.toBe('access-token');
	});

	it('refreshes early and stores both rotated tokens', async () => {
		const secrets = new Map([
			['access', 'old-access'],
			['refresh', 'old-refresh'],
			['client', 'client-secret'],
		]);
		let metadata: { expiresAt: number; scope: string } | undefined;
		const manager = new TokenManager({
			storage: mapStorage(secrets),
			secretIds: { accessTokenId: 'access', refreshTokenId: 'refresh' },
			apiKey: () => 'api-key',
			clientSecretId: () => 'client',
			expiresAt: () => 1_050_000,
			now: () => 1_000_000,
			saveTokenMetadata: async (value) => { metadata = value; },
			refresh: async (input) => {
				expect(input.refreshToken).toBe('old-refresh');
				return {
					accessToken: 'new-access',
					refreshToken: 'new-refresh',
					expiresIn: 3600,
					scope: 'basic netdisk',
				};
			},
		});

		await expect(manager.getAccessToken()).resolves.toBe('new-access');
		expect(secrets.get('access')).toBe('new-access');
		expect(secrets.get('refresh')).toBe('new-refresh');
		expect(metadata).toEqual({ expiresAt: 4_600_000, scope: 'basic netdisk' });
	});
});

function mapStorage(values: Map<string, string>) {
	return {
		getSecret: (id: string) => values.get(id) ?? null,
		setSecret: (id: string, value: string) => { values.set(id, value); },
	};
}
