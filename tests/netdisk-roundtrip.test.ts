import { describe, expect, it, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import { NetdiskController } from '../src/netdisk/netdisk-controller';
import { DEFAULT_SETTINGS } from '../src/settings';
import { md5ArrayBuffer } from '../src/sync/content-hash';

const request = vi.hoisted(() => vi.fn<(options: { url: string; body?: string | ArrayBuffer }) => Promise<unknown>>());
vi.mock('obsidian', () => ({
	App: class {}, Modal: class {}, Notice: class {}, TFile: class {},
	Platform: { isMobile: false }, normalizePath: (path: string) => path, requestUrl: request,
}));

const root = '/apps/ExampleApp/共享笔记';
const encode = (text: string) => new TextEncoder().encode(text).buffer;
const decode = (value: ArrayBuffer) => new TextDecoder().decode(value);

// Simulate only the remote HTTP contract. The two controllers use separate vaults,
// caches and settings, and the real request adapters, planner and conflict stores.
function fakeNetdisk(beforeCreate?: (files: Map<string, { id: number; bytes: ArrayBuffer }>, path: string) => void,
	omitMd5 = false) {
	const files = new Map<string, { id: number; bytes: ArrayBuffer }>();
	const folders = new Set<string>();
	const parts = new Map<string, ArrayBuffer>();
	let id = 0;
	request.mockReset().mockImplementation(async ({ url, body }: { url: string; body?: string | ArrayBuffer }) => {
		const endpoint = new URL(url);
		const params = endpoint.searchParams;
		const form = new URLSearchParams(typeof body === 'string' ? body : '');
		const path = form.get('path') ?? params.get('path') ?? '';
		expect(params.get('access_token')).toBe('test-access');
		switch (params.get('method')) {
			case 'uinfo': return { json: { errno: 0, baidu_name: 'Test', uk: 123, vip_type: 0 } };
			case 'list': {
				const dir = params.get('dir')!;
				expect(dir.startsWith('/apps/ExampleApp')).toBe(true);
				if (!folders.has(dir)) return { json: { errno: -9 } };
				const child = (name: string) => name.slice(0, name.lastIndexOf('/')) === dir;
				return { json: { errno: 0, list: [
					...[...folders].filter(child).map((name) => ({ isdir: 1, path: name })),
					...[...files].filter(([name]) => child(name)).map(([name, file]) => ({
						isdir: 0, path: name, fs_id: file.id, size: file.bytes.byteLength,
						md5: omitMd5 ? undefined : md5ArrayBuffer(file.bytes),
					})),
				] } };
			}
			case 'precreate': return { json: { errno: 0, uploadid: 'upload', block_list: [0] } };
			case 'upload': {
				const payload = decode(body as ArrayBuffer);
				const bytes = encode(payload.slice(payload.indexOf('\r\n\r\n') + 4, payload.lastIndexOf('\r\n--')));
				parts.set(path, bytes);
				beforeCreate?.(files, path);
				return { json: { md5: md5ArrayBuffer(bytes) } };
			}
			case 'create': {
				if (form.get('isdir') === '1') {
					folders.add(path);
					return { json: { errno: 0 } };
				}
				const bytes = parts.get(path)!;
				expect(bytes.byteLength).toBe(Number(form.get('size')));
				expect(form.get('block_list')).toBe(JSON.stringify([md5ArrayBuffer(bytes)]));
				files.set(path, { id: ++id, bytes });
				return { json: { errno: 0, fs_id: id } };
			}
			case 'filemetas': {
				const key = params.get('fsids')!.slice(1, -1);
				return { json: { errno: 0, list: [{ dlink: `https://d.pcs.baidu.com/${key}` }] } };
			}
			default: {
				expect(endpoint.hostname).toBe('d.pcs.baidu.com');
				const file = [...files.values()].find((entry) => entry.id === Number(endpoint.pathname.slice(1)));
				return { status: 200, arrayBuffer: file!.bytes.slice(0) };
			}
		}
	});
	return files;
}

function device(deviceId: string) {
	const settings = {
		...structuredClone(DEFAULT_SETTINGS), deviceId, remoteRoot: root, apiKey: 'example',
		authorizedApiKey: 'example', authorizedSecretId: DEFAULT_SETTINGS.clientSecretId,
		tokenExpiresAt: Date.now() + 3_600_000, excludedPatterns: ['private/**'],
	};
	type File = TFile & { bytes: ArrayBuffer };
	const files = new Map<string, File>();
	const put = (path: string, bytes: ArrayBuffer) => {
		const file = Object.assign(new TFile(), {
			path, bytes, stat: { size: bytes.byteLength, mtime: (files.get(path)?.stat.mtime ?? 0) + 1 },
		});
		files.set(path, file);
		return file;
	};
	const app = {
		secretStorage: { getSecret: (key: string) => key === 'panbridge-access-token' ? 'test-access' : null },
		vault: {
			configDir: 'vault-config', getFiles: () => [...files.values()],
			getAbstractFileByPath: (path: string) => files.get(path) ?? null,
			readBinary: async (file: File) => file.bytes.slice(0),
			createBinary: async (path: string, bytes: ArrayBuffer) => put(path, bytes),
			modifyBinary: async (file: File, bytes: ArrayBuffer) => put(file.path, bytes),
		},
		fileManager: { trashFile: async (file: File) => files.delete(file.path) },
	};
	const controller = new NetdiskController(app as unknown as App, () => settings, async () => undefined);
	return { controller, settings, files, put, read: (path: string) => decode(files.get(path)!.bytes) };
}

describe('two devices using the public plugin defaults', () => {
	it('detects same-ID edits during upload when the directory response has no hash', async () => {
		let competing = false;
		const remote = fakeNetdisk((files, path) => {
			if (competing) files.get(path)!.bytes = encode('other');
		}, true);
		const a = device('desktop-device');
		await a.controller.verifyConnection();
		for (const value of ['first', 'after']) {
			a.put('note.md', encode(value));
			await a.controller.syncNow();
			expect(decode(remote.get(`${root}/note.md`)!.bytes)).toBe(value);
		}
		competing = true;
		a.put('note.md', encode('local'));
		await a.controller.syncNow();
		expect(decode(remote.get(`${root}/note.md`)!.bytes)).toBe('other');
		expect(a.settings.lastSyncOutcome).toBe('partial');
	});

	it('requires a separate confirmation on each device before propagating or applying a large deletion', async () => {
		const remote = fakeNetdisk();
		const a = device('desktop-device'), b = device('mobile-device');
		for (const name of ['甲.md', '乙.md', '丙.md']) a.put(name, encode(name));
		for (const endpoint of [a, b]) {
			await endpoint.controller.verifyConnection();
			await endpoint.controller.syncNow();
			endpoint.settings.deletePropagationEnabled = true;
			await endpoint.controller.syncNow();
		}
		a.files.clear();
		const first = await a.controller.previewSync();
		expect(first?.bulkDeletes).toBe(3);
		await a.controller.syncNow();
		expect(a.settings.lastSyncErrors.join()).toContain('批量删除保护');
		expect(remote.size).toBe(3);
		await a.controller.syncNow(first);
		expect(a.settings.lastSyncErrors).toEqual([]);
		expect(remote.size).toBe(6);
		const second = await b.controller.previewSync();
		expect(second?.bulkDeletes).toBe(3);
		expect(second?.changes.every((change) => change.action === 'delete-local')).toBe(true);
		await b.controller.syncNow();
		expect(b.files.size).toBe(3);
		expect(b.settings.lastSyncErrors.join()).toContain('批量删除保护');
		await b.controller.syncNow(second);
		expect(b.files.size).toBe(0);
		expect(remote.size).toBe(6);
	});

	it('does not reuse a stale hash after approving a deep scan of a same-size local edit', async () => {
		const remote = fakeNetdisk();
		const a = device('desktop-device');
		await a.controller.verifyConnection();
		const note = a.put('note.md', encode('before'));
		await a.controller.syncNow();
		await a.controller.syncNow();
		note.bytes = encode('edited');
		const plan = await a.controller.previewSync();
		expect(plan?.changes[0]?.action).toBe('upload');
		await a.controller.syncNow(plan);
		expect(decode(remote.get(`${root}/note.md`)!.bytes)).toBe('edited');
		request.mockClear();
		await a.controller.syncNow();
		expect(request.mock.calls.every(([r]) => !r.body)).toBe(true);
		expect(a.settings.lastSyncOutcome).toBe('success');
	});

	it('previews without changing settings or writing files and invalidates an approval after a filter change', async () => {
		const remote = fakeNetdisk();
		const a = device('desktop-device');
		await a.controller.verifyConnection();
		a.put('note.md', encode('initial'));
		const before = structuredClone(a.settings);
		request.mockClear();
		const review = await a.controller.previewSync();
		expect(review?.changes).toEqual([{ path: 'note.md', action: 'upload', size: 7 }]);
		expect(a.settings).toEqual(before);
		expect(remote.size).toBe(0);
		expect(request.mock.calls.every(([r]) => !r.body)).toBe(true);
		a.settings.excludedPatterns.push('never-used/**');
		await a.controller.syncNow(review);
		expect(a.settings.lastSyncErrors.join()).toContain('重新预览');
		expect(remote.size).toBe(0);
	});

	it('syncs new and edited notes from a sender to a receiver but never sends receiver edits back', async () => {
		const remote = fakeNetdisk();
		const a = device('desktop-device'), b = device('mobile-device');
		const path = '笔记.md';
		a.settings.syncDirection = 'upload-only';
		b.settings.syncDirection = 'download-only';
		a.put(path, encode('initial'));
		await a.controller.verifyConnection();
		await a.controller.syncNow();
		await b.controller.verifyConnection();
		await b.controller.syncNow();
		expect(b.read(path)).toBe('initial');
		a.put(path, encode('from desktop'));
		await a.controller.syncNow();
		const before = structuredClone(b.settings);
		const plan = await b.controller.previewSync();
		expect(plan?.changes).toEqual([{ path, action: 'download', size: 12 }]);
		expect(b.settings).toEqual(before);
		await b.controller.syncNow(plan);
		expect(b.read(path)).toBe('from desktop');
		b.put(path, encode('from mobile'));
		b.put('private-local.md', encode('stay here'));
		a.put(path, encode('new original'));
		await a.controller.syncNow();
		request.mockClear();
		await b.controller.syncNow();
		expect(b.read(path)).toBe('from mobile');
		expect(b.settings.lastSyncOutcome).toBe('partial');
		expect(b.settings.lastSyncSummary).toContain('需核对');
		expect(request.mock.calls.every(([r]) => !r.body)).toBe(true);
		expect([...remote.keys()]).toEqual([`${root}/${path}`]);
		expect(decode(remote.get(`${root}/${path}`)!.bytes)).toBe('new original');
	});

	it('keeps a version published by another device while upload parts were in flight', async () => {
		let interrupt = false;
		const remote = fakeNetdisk((files, path) => {
			if (interrupt) files.set(path, { id: 500, bytes: encode('remote edit') });
		});
		const a = device('desktop-device');
		await a.controller.verifyConnection();
		a.put('note.md', encode('initial'));
		await a.controller.syncNow();
		const baseline = a.settings.syncBaseline['note.md'];
		interrupt = true;
		a.put('note.md', encode('local edit'));
		await a.controller.syncNow();
		expect(decode(remote.get(`${root}/note.md`)!.bytes)).toBe('remote edit');
		expect(a.settings.lastSyncOutcome).toBe('partial');
		expect(a.settings.syncBaseline['note.md']).toBe(baseline);
		expect(a.read('note.md')).toBe('local edit');
	});

	it('syncs a note both ways, archives simultaneous edits and excludes private data', async () => {
		const remote = fakeNetdisk();
		const a = device('desktop-device');
		const b = device('mobile-device');
		const path = '我的笔记.md';
		a.put(path, encode('初始内容'));
		a.put('private/hidden.md', encode('excluded'));
		a.put('vault-config/settings.json', encode('excluded'));
		expect(request).not.toHaveBeenCalled();
		await a.controller.verifyConnection();
		await b.controller.verifyConnection();
		await a.controller.syncNow();
		expect(a.settings.lastSyncOutcome).toBe('success');
		expect([...remote.keys()]).toEqual([`${root}/${path}`]);
		await b.controller.syncNow();
		expect(b.read(path)).toBe('初始内容');
		b.put(path, encode('手机编辑'));
		await b.controller.syncNow();
		await a.controller.syncNow();
		expect(a.read(path)).toBe('手机编辑');
		a.put(path, encode('桌面版本'));
		b.put(path, encode('手机版本'));
		await a.controller.syncNow();
		await b.controller.syncNow();
		expect(b.settings.lastSyncOutcome).toBe('partial');
		expect(b.read(path)).toBe('桌面版本');
		const archived = [...remote].filter(([key]) => key.includes('/conflicts/blobs/'))
			.map(([, value]) => decode(value.bytes));
		expect(archived.sort()).toEqual(['手机版本', '桌面版本'].sort());
		const conflicts = await b.controller.listConflicts();
		expect(conflicts.states).toHaveLength(1);
		expect(conflicts.states[0]?.manifest.path).toBe(path);
		expect(JSON.stringify(b.settings)).not.toContain('test-access');
	});

	it('keeps the other copy until deletion is confirmed and restores a retained file', async () => {
		const remote = fakeNetdisk();
		const a = device('desktop-device');
		const b = device('mobile-device');
		const path = 'note.md';
		a.put(path, encode('keep me'));
		for (const current of [a, b]) {
			await current.controller.verifyConnection();
			await current.controller.syncNow();
		}
		a.settings.deletePropagationEnabled = true;
		await a.controller.syncNow();
		a.files.delete(path);
		await a.controller.syncNow();
		b.settings.deletePropagationEnabled = true;
		await b.controller.syncNow();
		expect(b.read(path)).toBe('keep me');
		expect(b.settings.lastSyncOutcome).toBe('partial');
		await b.controller.syncNow();
		expect(b.files.has(path)).toBe(false);
		expect(remote.has(`${root}/${path}`)).toBe(true);
		await expect(b.controller.restoreDeletedPath(path)).resolves.toBe(true);
		expect(b.read(path)).toBe('keep me');
		await a.controller.syncNow();
		expect(a.read(path)).toBe('keep me');
	});
});
