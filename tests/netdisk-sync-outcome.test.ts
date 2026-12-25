import { afterEach, describe, expect, it, vi } from 'vitest';
import { NetdiskController } from '../src/netdisk/netdisk-controller';
import { DEFAULT_SETTINGS } from '../src/settings';

vi.mock('obsidian', () => ({ App: class {}, Notice: class {}, Modal: class {}, TFile: class {}, Platform: { isMobile: false } }));
afterEach(() => { vi.restoreAllMocks(); });

function harness(withFailedDownload = false) {
	const settings = { ...structuredClone(DEFAULT_SETTINGS), accountId: 'verified', remoteRoot: '/apps/test/vault',
		lastSuccessfulSyncAt: 100, lastSyncAt: 100 };
	const statuses: Array<{ status: string; busy: boolean }> = [];
	const save = vi.fn(async () => undefined);
	const client = {
		ensureDirectory: async () => undefined,
		listFiles: async () => withFailedDownload
			? [{ path: '/apps/test/vault/note.md', size: 4, md5: '0123456789abcdef0123456789abcdef', fileId: 'remote' }] : [],
		downloadFile: async () => { throw new Error('network failure'); },
	};
	const controller = Object.assign(Object.create(NetdiskController.prototype) as Pick<NetdiskController, 'syncNow' | 'isSyncing'>, {
		syncing: false, getSettings: () => settings, saveSettings: save,
		app: { vault: { configDir: 'custom-config', getFiles: () => [] } },
		tokenManager: { getAccessToken: async () => 'fixture-token' }, client,
		deletionController: { prepareScope: () => 'scope', createEventStore: () => ({ list: async () => [] }) },
		conflictController: { createRegistry: () => ({ list: async () => [] }) },
		syncNotifier: { start: () => undefined, update: () => undefined, finish: () => undefined },
		setSyncStatus: (status: string) => statuses.push({ status, busy: controller.isSyncing() }),
	});
	return { controller, settings, statuses, save };
}

describe('persisted synchronization outcome', () => {
	it('treats a prior read-only scan as cache, not as permission to delete', async () => {
		const h = harness();
		await h.controller.syncNow();
		expect(h.settings.deletionScope).toBe('scope');
		expect(h.settings.confirmedDeletionScope).toBe('');
		h.settings.deletePropagationEnabled = true;
		await h.controller.syncNow();
		expect(h.settings.lastSyncSummary).toContain('传播删除范围已确认');
		expect(h.settings.confirmedDeletionScope).toBe('scope');
		await h.controller.syncNow();
		expect(h.settings.lastSyncSummary).not.toContain('传播删除范围已确认');
	});
	it.each(['transfer', 'save'])('does not arm deletion after a %s failure', async (cause) => {
		const h = harness(cause === 'transfer');
		h.settings.deletePropagationEnabled = true;
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		if (cause === 'save') h.save.mockRejectedValueOnce(new Error('disk full'));
		await h.controller.syncNow();
		expect(h.settings.confirmedDeletionScope).toBe('');
	});
	it('does not advance complete-success time when a file fails', async () => {
		const h = harness(true);
		await h.controller.syncNow();
		expect(h.settings.lastSyncOutcome).toBe('partial');
		expect(h.settings.lastSuccessfulSyncAt).toBe(100);
		expect(h.settings.lastSyncErrors).toHaveLength(1);
		expect(h.settings.lastSyncErrors[0]).toContain('note.md');
		expect(h.statuses.at(-1)?.status.slice(0, 32)).toContain('1 个文件同步失败');
		expect(h.statuses.at(-1)?.busy).toBe(false);
	});
	it('records a clean run and releases the busy state before announcing it', async () => {
		const h = harness();
		await h.controller.syncNow();
		expect(h.settings.lastSyncOutcome).toBe('success');
		expect(h.settings.lastSuccessfulSyncAt).toBeGreaterThan(100);
		expect(h.settings.lastSyncAttemptAt).toBe(h.settings.lastSuccessfulSyncAt);
		expect(h.statuses.at(-1)).toMatchObject({ busy: false });
	});
	it('retains the previous success time if completed state cannot be persisted', async () => {
		const h = harness();
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		h.save.mockRejectedValueOnce(new Error('disk full'));
		await h.controller.syncNow();
		expect(h.settings.lastSyncOutcome).toBe('failed');
		expect(h.settings.lastSuccessfulSyncAt).toBe(100);
		expect(h.settings.lastSyncErrors).toHaveLength(1);
	});
});
