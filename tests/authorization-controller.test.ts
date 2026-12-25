import { describe, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import { BaiduAuthorizationController } from '../src/auth/authorization-controller';
import { DEFAULT_SETTINGS } from '../src/settings';

const oauth = vi.hoisted(() => ({ exchange: vi.fn() }));
vi.mock('obsidian', () => ({ App: class {}, Notice: class {}, Modal: class {} }));
vi.mock('../src/auth/oauth-client', () => ({ exchangeAuthorizationCode: oauth.exchange }));

function harness() {
	const settings = { ...structuredClone(DEFAULT_SETTINGS), apiKey: 'app', accountId: 'old-account', accountName: 'old' };
	const storage = { getSecret: () => 'test-client-secret', setSecret: vi.fn() };
	const save = vi.fn(async () => undefined);
	const controller = new BaiduAuthorizationController({ secretStorage: storage } as unknown as App, () => settings, save);
	const complete = (controller as unknown as { complete(code: string): Promise<void> }).complete.bind(controller);
	oauth.exchange.mockResolvedValue({ accessToken: 'new-access', refreshToken: 'new-refresh', scope: 'netdisk', expiresIn: 300 });
	return { settings, storage, save, controller, complete };
}

describe('account replacement', () => {
	it('persists an unverified account before new credentials are stored', async () => {
		const h = harness();
		h.save.mockImplementationOnce(async () => {
			expect(h.settings.accountId).toBe('');
			expect(h.settings.autoSyncPaused).toBe(true);
			expect(h.storage.setSecret).not.toHaveBeenCalled();
		});
		await h.complete('test-code');
		expect(h.save).toHaveBeenCalledTimes(2);
		expect(h.storage.setSecret).toHaveBeenCalledTimes(2);
		expect(h.storage.setSecret).toHaveBeenCalledWith('panbridge-access-token', 'new-access');
		expect(h.storage.setSecret).toHaveBeenCalledWith('panbridge-refresh-token', 'new-refresh');
		expect(h.settings.authorizedApiKey).toBe('app');
		expect(h.settings.authorizedSecretId).toBe(h.settings.clientSecretId);
		expect(h.settings.accountId).toBe('');
	});
	it('does not replace credentials if the unverified state cannot be saved', async () => {
		const h = harness(); h.save.mockRejectedValueOnce(new Error('disk full'));
		await expect(h.complete('test-code')).rejects.toThrow();
		expect(h.storage.setSecret).not.toHaveBeenCalled();
		expect(h.controller.isAuthorizing()).toBe(false);
	});
	it('keeps its lock during token exchange and stops applying results after unloading', async () => {
		const h = harness();
		let finish: (value: unknown) => void = () => undefined;
		oauth.exchange.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
		const pending = h.complete('test-code');
		expect(h.controller.isAuthorizing()).toBe(true);
		h.controller.dispose();
		finish({ accessToken: 'new', refreshToken: 'new', scope: 'netdisk', expiresIn: 300 });
		await pending;
		expect(h.storage.setSecret).not.toHaveBeenCalled();
		expect(h.settings.accountId).toBe('old-account');
		expect(h.controller.isAuthorizing()).toBe(false);
	});
});
