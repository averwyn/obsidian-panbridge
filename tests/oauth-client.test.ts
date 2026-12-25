import { describe, expect, it } from 'vitest';
import { exchangeAuthorizationCode } from '../src/auth/oauth-client';

describe('exchangeAuthorizationCode', () => {
	it('exchanges the code through the injected requester and validates the response', async () => {
		let requestedUrl = '';
		const tokens = await exchangeAuthorizationCode(
			{
				apiKey: 'api-key',
				clientSecret: 'client-secret',
				code: 'authorization-code',
			},
			async (url) => {
				requestedUrl = url;
				return {
					access_token: 'access-token',
					refresh_token: 'refresh-token',
					expires_in: 3600,
					scope: 'basic netdisk',
				};
			},
		);

		const url = new URL(requestedUrl);
		expect(url.searchParams.get('code')).toBe('authorization-code');
		expect(url.searchParams.get('client_secret')).toBe('client-secret');
		expect(tokens.accessToken).toBe('access-token');
		expect(tokens.refreshToken).toBe('refresh-token');
	});
});
