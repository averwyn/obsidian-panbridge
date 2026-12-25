import { describe, expect, it, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import { NetdiskController } from '../src/netdisk/netdisk-controller';
import { DEFAULT_SETTINGS } from '../src/settings';
import { md5ArrayBuffer } from '../src/sync/content-hash';

const request = vi.hoisted(() => vi.fn());
vi.mock('obsidian', () => ({
	App: class {}, Modal: class {}, Notice: class {}, TFile: class {},
	Platform: { isMobile: false }, normalizePath: (path: string) => path, requestUrl: request,
}));

const root = '/apps/ExampleApp/共享笔记';
const encode = (text: string) => new TextEncoder().encode(text).buffer;
const decode = (value: ArrayBuffer) => new TextDecoder().decode(value);

// Simulate only the remote HTTP contract. The two controllers use separate vaults,
// caches and settings, and the real request adapters, planner and conflict stores.
function fakeNetdisk() {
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
						isdir: 0, path: name, fs_id: file.id, size: file.bytes.byteLength, md5: md5ArrayBuffer(file.bytes),
					})),
				] } };
			}
			case 'precreate': return { json: { errno: 0, uploadid: 'upload', block_list: [0] } };
			case 'upload': {
				const payload = decode(body as ArrayBuffer);
				const bytes = encode(payload.slice(payload.indexOf('\r\n\r\n') + 4, payload.lastIndexOf('\r\n--')));
				parts.set(path, bytes);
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
