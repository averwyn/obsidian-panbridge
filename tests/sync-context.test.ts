import { describe, expect, it, vi } from 'vitest';
import { NetdiskDeletionController } from '../src/netdisk/netdisk-deletion-controller';
import { DEFAULT_SETTINGS } from '../src/settings';
import { buildSyncPlan } from '../src/sync/sync-planner';
import { bindSyncContext, buildRemoteRoot, normalizeRemoteRoot } from '../src/sync/sync-context';

vi.mock('obsidian', () => ({ App: class {}, Notice: class {}, PluginSettingTab: class {} }));

describe('switching sync destinations', () => {
	it('does not ship a working destination or enable unattended transfers', () => {
		expect(DEFAULT_SETTINGS).toMatchObject({
			remoteRoot: '', apiKey: '', autoSyncOnStartup: false, autoSyncOnChange: false,
			autoSyncIntervalMinutes: 0, deletePropagationEnabled: false,
		});
	});

	it('builds a dedicated folder for the user-provided application and vault', () => {
		expect(buildRemoteRoot(' 我的应用 ', ' 工作/笔记 2026/ ')).toBe('/apps/我的应用/工作/笔记 2026');
	});

	it.each([['', 'Notes'], ['app/name', 'Notes'], ['app', ''], ['app', '/apps/app'],
		['app', '../Notes'], ['app', '.baidu-sync/conflicts'], ['app', 'folder\\other']])(
		'rejects unsafe app %j or folder %j', (app, folder) => {
			expect(() => buildRemoteRoot(app, folder)).toThrow();
		},
	);
	it('does not use a previous directory baseline to overwrite a same-name local file', () => {
		const settings = { ...structuredClone(DEFAULT_SETTINGS), accountId: 'account',
			remoteRoot: '/apps/test/new', deletionScope: '["account","/apps/test/old"]',
			syncBaseline: { 'note.md': 'old-content' } };
		const controller = Object.create(NetdiskDeletionController.prototype) as NetdiskDeletionController;
		controller.prepareScope(settings.remoteRoot, settings);
		const plan = buildSyncPlan(
			[{ path: 'note.md', hash: 'old-content', size: 10 }],
			[{ path: 'note.md', hash: 'different-content', size: 10, fileId: 'new-file' }],
			settings.syncBaseline,
		);
		expect(plan).toEqual([{ action: 'conflict', path: 'note.md', fileId: 'new-file', size: 10 }]);
	});

	it('migrates a baseline only when all legacy scopes match', () => {
		const scope = '["account","/apps/test/vault"]';
		const settings = { ...structuredClone(DEFAULT_SETTINGS), accountId: 'account',
			remoteRoot: '/apps/test/vault/', deletionScope: scope, conflictScope: scope,
			syncBaseline: { 'note.md': 'base' }, lastSyncAt: 123 };
		bindSyncContext(settings);
		expect(settings.syncScope).toBe(scope);
		expect(settings.syncBaseline).toEqual({ 'note.md': 'base' });
		expect(settings.lastSyncAt).toBe(123);
	});

	it('resets account-bound records and pauses automatic sync on an account change', () => {
		const settings = { ...structuredClone(DEFAULT_SETTINGS), accountId: 'new-account',
			syncScope: '["old-account","/apps/test/vault"]', remoteRoot: '/apps/test/vault',
			syncBaseline: { 'note.md': 'base' }, localHashCache: { 'note.md': { hash: 'base', size: 1, mtime: 1 } },
			lastSuccessfulSyncAt: 123, conflictResolutionCursor: { conflict: 'resolution' } };
		bindSyncContext(settings);
		expect(settings.syncBaseline).toEqual({});
		expect(settings.localHashCache).toEqual({});
		expect(settings.conflictResolutionCursor).toEqual({});
		expect(settings.lastSuccessfulSyncAt).toBe(0);
		expect(settings.autoSyncPaused).toBe(true);
	});

	it('discards a baseline whose legacy destination cannot be established', () => {
		const settings = { ...structuredClone(DEFAULT_SETTINGS), accountId: 'account', remoteRoot: '/apps/test/vault', syncBaseline: { 'note.md': 'unknown' } };
		bindSyncContext(settings);
		expect(settings.syncBaseline).toEqual({});
		expect(settings.autoSyncPaused).toBe(true);
	});

	it.each(['', '/', '/apps', '/other/test', '/apps/test/../secret', '/apps/test//vault', '/apps/test/./vault', '/apps/test\\vault', '/apps/test/ bad', '/apps/test/a\nb'])(
		'rejects invalid destination %j', (value) => expect(() => normalizeRemoteRoot(value)).toThrow(),
	);
	it('normalizes whitespace and trailing separators without rewriting the folder name', () => {
		expect(normalizeRemoteRoot(' /apps/我的应用/笔记/// ')).toBe('/apps/我的应用/笔记');
	});
});
