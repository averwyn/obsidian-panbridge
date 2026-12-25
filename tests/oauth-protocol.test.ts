import { describe, expect, it } from 'vitest';
import {
	BaiduOAuthError,
	buildAuthorizationUrl,
	buildTokenExchangeUrl,
	parseTokenResponse,
} from '../src/auth/oauth-protocol';

describe('buildAuthorizationUrl', () => {
	it('creates the Baidu Netdisk out-of-band authorization URL', () => {
		const url = new URL(buildAuthorizationUrl('personal-api-key'));

		expect(url.origin + url.pathname).toBe(
			'https://openapi.baidu.com/oauth/2.0/authorize',
		);
		expect(url.searchParams.get('response_type')).toBe('code');
		expect(url.searchParams.get('client_id')).toBe('personal-api-key');
		expect(url.searchParams.get('redirect_uri')).toBe('oob');
		expect(url.searchParams.get('scope')).toBe('basic,netdisk');
	});

	it('rejects a blank API key', () => {
		expect(() => buildAuthorizationUrl('   ')).toThrow(
			'Baidu API key is not configured.',
		);
	});
});

describe('buildTokenExchangeUrl', () => {
	it('uses the same oob redirect and safely encodes credentials', () => {
		const url = new URL(
			buildTokenExchangeUrl({
				apiKey: 'api key',
				clientSecret: 'secret&value',
				code: 'authorization/code',
			}),
		);

		expect(url.searchParams.get('grant_type')).toBe('authorization_code');
		expect(url.searchParams.get('client_id')).toBe('api key');
		expect(url.searchParams.get('client_secret')).toBe('secret&value');
		expect(url.searchParams.get('code')).toBe('authorization/code');
		expect(url.searchParams.get('redirect_uri')).toBe('oob');
	});

	it('rejects a blank authorization code', () => {
		expect(() =>
			buildTokenExchangeUrl({
				apiKey: 'api-key',
				clientSecret: 'secret',
				code: ' ',
			}),
		).toThrow('Enter the authorization code shown by Baidu.');
	});
});

describe('parseTokenResponse', () => {
	it('accepts a complete token response', () => {
		expect(
			parseTokenResponse({
				access_token: 'access-token',
				refresh_token: 'refresh-token',
				expires_in: 2_592_000,
				scope: 'basic netdisk',
			}),
		).toEqual({
			accessToken: 'access-token',
			refreshToken: 'refresh-token',
			expiresIn: 2_592_000,
			scope: 'basic netdisk',
		});
	});

	it('rejects an incomplete response without echoing token-like data', () => {
		const leakedValue = 'must-not-appear';

		expect(() =>
			parseTokenResponse({ access_token: leakedValue }),
		).toThrow(BaiduOAuthError);

		try {
			parseTokenResponse({ access_token: leakedValue });
		} catch (error) {
			expect((error as Error).message).not.toContain(leakedValue);
		}
	});

	it('returns a stable error code for a rejected authorization code', () => {
		try {
			parseTokenResponse({
				error: 'invalid_grant',
				error_description: 'Authorization code contains sensitive details',
			});
		} catch (error) {
			expect(error).toBeInstanceOf(BaiduOAuthError);
			expect((error as BaiduOAuthError).code).toBe('invalid_grant');
			expect((error as Error).message).not.toContain('sensitive details');
		}
	});
});
