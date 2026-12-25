import { describe, expect, it } from 'vitest';
import { getSyncCenterGuide } from '../src/ui/sync-center-model';

const configured = {
	apiKey: 'public-key', remoteRoot: '/apps/test/vault', accountId: 'account',
	clientSecretId: 'app-secret', authorizedApiKey: 'public-key', authorizedSecretId: 'app-secret',
	lastSyncAt: 1, tokenExpiresAt: 1,
};
const auth = { hasClientSecret: true, hasAccessToken: true, hasRefreshToken: true };

describe('sync center guidance', () => {
	it.each([{ apiKey: 'another' }, { clientSecretId: 'another-secret' }])(
		'requires a new connection after changing app credentials %j', (change) => {
			expect(getSyncCenterGuide({ ...configured, ...change }, auth))
				.toMatchObject({ step: 'authorize', canSync: false, canVerify: false });
		},
	);
	it('starts with application settings when the actual secret is missing', () => {
		expect(getSyncCenterGuide(configured, { ...auth, hasClientSecret: false }))
			.toMatchObject({ step: 'configure', canSync: false, canAuthorize: false });
	});
	it('does not treat saved account metadata as live authorization', () => {
		expect(getSyncCenterGuide(configured, { ...auth, hasAccessToken: false, hasRefreshToken: false }))
			.toMatchObject({ step: 'authorize', canSync: false, canAuthorize: true });
	});
	it('accepts an expired access token when a refresh token is available', () => {
		expect(getSyncCenterGuide(configured, { ...auth, hasAccessToken: false }))
			.toMatchObject({ step: 'ready', canSync: true });
	});
	it('asks to verify the account before a first sync', () => {
		expect(getSyncCenterGuide({ ...configured, accountId: '', lastSyncAt: 0 }, auth).step)
			.toBe('verify');
	});
	it('identifies the first manual sync separately from everyday use', () => {
		expect(getSyncCenterGuide({ ...configured, lastSyncAt: 0 }, auth).step).toBe('first-sync');
	});
	it.each(['', '   '])('requires a nonempty remote directory: %s', (remoteRoot) => {
		expect(getSyncCenterGuide({ ...configured, remoteRoot }, auth).canSync).toBe(false);
	});
});
