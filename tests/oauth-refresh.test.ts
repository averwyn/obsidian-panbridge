import { describe, expect, it } from 'vitest';
import { buildTokenRefreshUrl } from '../src/auth/oauth-protocol';
import { refreshAccessToken } from '../src/auth/oauth-client';

describe('refreshAccessToken', () => {
	it('uses the refresh grant and accepts rotated tokens', async () => {
		let requestedUrl = '';
		const tokens = await refreshAccessToken(
			{
				apiKey: 'api-key',
				clientSecret: 'client-secret',
				refreshToken: 'old-refresh-token',
			},
			async (url) => {
				requestedUrl = url;
				return {
					access_token: 'new-access-token',
					refresh_token: 'new-refresh-token',
					expires_in: 3600,
					scope: 'basic netdisk',
				};
			},
		);

		const url = new URL(requestedUrl);
		expect(url.searchParams.get('grant_type')).toBe('refresh_token');
		expect(url.searchParams.get('refresh_token')).toBe('old-refresh-token');
		expect(tokens.refreshToken).toBe('new-refresh-token');
	});
});

describe('buildTokenRefreshUrl', () => {
	it('does not include redirect_uri or authorization code', () => {
		const url = new URL(
			buildTokenRefreshUrl({
				apiKey: 'api-key',
				clientSecret: 'client-secret',
				refreshToken: 'refresh-token',
			}),
		);

		expect(url.searchParams.has('redirect_uri')).toBe(false);
		expect(url.searchParams.has('code')).toBe(false);
	});
});
