import { describe, expect, it, vi } from 'vitest';
import { NetdiskController } from '../src/netdisk/netdisk-controller';

const notices = vi.hoisted(() => [] as string[]);
vi.mock('obsidian', () => ({
	App: class {},
	Notice: class { constructor(message: string) { notices.push(message); } },
	Modal: class {},
	TFile: class {},
	Platform: { isMobile: false },
	normalizePath: (path: string) => path,
}));

function makeHarness() {
	notices.length = 0;
	const states: Array<{ status: string; busy: boolean }> = [];
	const settings = { remoteRoot: '/apps/test/vault', accountName: '', accountId: 'verified-account' };
	const tokenManager = { getAccessToken: vi.fn(async () => 'test-token') };
	const client = {
		getUserInfo: vi.fn(async () => ({ displayName: '测试账号', userId: 'test-user' })),
		ensureDirectory: vi.fn(async () => undefined),
		uploadSmallFile: vi.fn(async () => ({ fileId: 'test-file' })),
		downloadFile: vi.fn(async () => new TextEncoder().encode('hello').buffer),
	};
	const deletionController = { restoreDeletedPath: vi.fn(async () => true) };
	const conflictController = { resolveAction: vi.fn(async () => true) };
	const controller = Object.assign(
		Object.create(NetdiskController.prototype) as Pick<NetdiskController, 'verifyConnection' | 'testTransfer' | 'isSyncing' | 'restoreDeletedPath' | 'resolveConflictAction'>,
		{
			syncing: false,
			tokenManager,
			client,
			deletionController,
			conflictController,
			syncNotifier: { update: () => undefined },
			getSettings: () => settings,
			saveSettings: async () => undefined,
			setSyncStatus: (status: string) => states.push({ status, busy: controller.isSyncing() }),
		},
	);
	return { controller, settings, tokenManager, client, states, deletionController, conflictController };
}

describe('NetdiskController diagnostics', () => {
	it.each(['verifyConnection', 'testTransfer'] as const)('%s stops before network access for an unset root', async (method) => {
		const { controller, settings, tokenManager, client } = makeHarness();
		settings.remoteRoot = '';
		const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		try {
			await controller[method]();
			expect(tokenManager.getAccessToken).not.toHaveBeenCalled();
			expect(client.ensureDirectory).not.toHaveBeenCalled();
			expect(notices.at(-1)).toContain('/apps/');
		} finally { logged.mockRestore(); }
	});

	it('does not upload a diagnostic file before account verification', async () => {
		const { controller, settings, client } = makeHarness();
		settings.accountId = '';
		const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		try {
			await controller.testTransfer();
			expect(client.uploadSmallFile).not.toHaveBeenCalled();
			expect(notices.at(-1)).toContain('检查连接');
		} finally { logged.mockRestore(); }
	});
	it.each(['verifyConnection', 'testTransfer'] as const)('%s skips requests while another operation is running', async (method) => {
		const { controller, tokenManager } = makeHarness();
		Object.assign(controller, { syncing: true });

		await controller[method]();
		expect(tokenManager.getAccessToken).not.toHaveBeenCalled();
		expect(controller.isSyncing()).toBe(true);
		expect(notices.at(-1)).toContain('请稍候');
	});

	it('publishes connection progress and releases its lock before the final status', async () => {
		const { controller, settings, states } = makeHarness();
		await controller.verifyConnection();

		expect(settings.accountId).toBe('test-user');
		expect(states[0]).toMatchObject({ busy: true });
		expect(states[0]?.status).toContain('正在检查连接');
		expect(states.at(-1)).toMatchObject({ busy: false });
		expect(states.at(-1)?.status).toContain('连接检查成功');
		expect(notices.at(-1)).toContain('测试传输');
		expect(controller.isSyncing()).toBe(false);
	});

	it('publishes verified transfer success with a next step and releases its lock', async () => {
		const { controller, states, client } = makeHarness();
		await controller.testTransfer();

		expect(client.uploadSmallFile).toHaveBeenCalledTimes(1);
		expect(client.downloadFile).toHaveBeenCalledTimes(1);
		expect(states[0]).toMatchObject({ busy: true });
		expect(states[0]?.status).toContain('正在测试传输');
		expect(states.at(-1)).toMatchObject({ busy: false });
		expect(states.at(-1)?.status).toContain('传输测试通过');
		expect(notices.at(-1)).toContain('同步');
		expect(controller.isSyncing()).toBe(false);
	});

	it.each(['verifyConnection', 'testTransfer'] as const)('%s reports a safe failure and releases its lock', async (method) => {
		const { controller, tokenManager, states } = makeHarness();
		tokenManager.getAccessToken.mockRejectedValue(new Error('private-token-must-not-display'));
		const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		try {
			await controller[method]();
			expect(controller.isSyncing()).toBe(false);
			expect(states.at(-1)).toMatchObject({ busy: false });
			expect(states.at(-1)?.status).toContain('失败');
			expect(notices.at(-1)).not.toContain('private-token-must-not-display');
			expect(notices.at(-1)).toContain('重试');
		} finally {
			logged.mockRestore();
		}
	});

	it('keeps a second diagnostic from issuing a duplicate request during an in-flight check', async () => {
		const { controller, tokenManager } = makeHarness();
		let finish: (token: string) => void = () => undefined;
		tokenManager.getAccessToken.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));

		const check = controller.verifyConnection();
		const transfer = controller.testTransfer();
		expect(tokenManager.getAccessToken).toHaveBeenCalledTimes(1);
		finish('test-token');
		await Promise.all([check, transfer]);
		expect(controller.isSyncing()).toBe(false);
	});

	it.each([true, false])('publishes restoration outcome %s after releasing the busy state', async (restored) => {
		const { controller, deletionController, states } = makeHarness();
		deletionController.restoreDeletedPath.mockResolvedValue(restored);

		await expect(controller.restoreDeletedPath('note.md')).resolves.toBe(restored);
		expect(states[0]).toEqual({ status: '正在恢复 note.md…', busy: true });
		expect(states.at(-1)).toEqual({
			status: restored ? '恢复完成：note.md' : '恢复未完成：note.md',
			busy: false,
		});
	});

	it.each([true, false])('publishes conflict resolution outcome %s after releasing the busy state', async (resolved) => {
		const { controller, conflictController, states } = makeHarness();
		conflictController.resolveAction.mockResolvedValue(resolved);

		await expect(controller.resolveConflictAction('conflict-id', { kind: 'accept-delete', label: '接受删除' }))
			.resolves.toBe(resolved);
		expect(states[0]).toEqual({ status: '正在处理同步冲突…', busy: true });
		expect(states.at(-1)).toEqual({
			status: resolved ? '同步冲突已处理。' : '同步冲突未处理。',
			busy: false,
		});
	});

	it('publishes an unlocked restore failure when restoration throws', async () => {
		const { controller, deletionController, states } = makeHarness();
		deletionController.restoreDeletedPath.mockRejectedValue(new Error('Restore failed.'));

		await expect(controller.restoreDeletedPath('note.md')).rejects.toThrow('Restore failed.');
		expect(states.at(-1)).toEqual({ status: '恢复未完成：note.md', busy: false });
		expect(notices).toEqual([]);
	});

	it('publishes an unlocked conflict failure without duplicating the notice', async () => {
		const { controller, conflictController, states } = makeHarness();
		conflictController.resolveAction.mockRejectedValue(new Error('Resolve failed.'));
		const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		try {
			await expect(controller.resolveConflictAction('conflict-id', { kind: 'accept-delete', label: '接受删除' }))
				.resolves.toBe(false);
			expect(states.at(-1)).toEqual({ status: '同步冲突处理失败。', busy: false });
			expect(notices).toEqual(['无法处理该冲突；文件版本和网盘原文均已保留。']);
		} finally {
			logged.mockRestore();
		}
	});
});
