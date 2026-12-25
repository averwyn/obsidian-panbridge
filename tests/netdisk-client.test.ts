import { describe, expect, it } from 'vitest';
import {
	BaiduNetdiskClient,
	BaiduNetdiskError,
	BaiduRangeResponseError,
	BaiduTransferError,
} from '../src/netdisk/netdisk-client';

describe('BaiduNetdiskClient', () => {
	it('rejects overlapping pages instead of interpreting a changing directory as a complete snapshot', async () => {
		const root = '/apps/test/notes';
		const page = Array.from({ length: 1000 }, (_, i) => ({ path: root + '/' + i, isdir: 0, fs_id: i + 1, size: 1 }));
		const client = new BaiduNetdiskClient(async ({ url }) => ({ errno: 0,
			list: new URL(url).searchParams.get('start') === '0' ? page : [page[999]] }));
		await expect(client.listFiles('token', root)).rejects.toThrow(/directory changed/);
	});

	it.each([
		'http://d.pcs.baidu.com/file', 'https://pcs.baidu.com.invalid/file',
		'https://download.invalid/file', 'https://user@d.pcs.baidu.com/file',
		'https://d.pcs.baidu.com:9999/file', 'bad url',
	])('rejects untrusted download links before sending credentials to %s', async (dlink) => {
		let calls = 0;
		const client = new BaiduNetdiskClient(
			async () => ({ errno: 0, list: [{ fs_id: 1, dlink }] }),
			async () => { calls++; return new ArrayBuffer(0); },
			async () => { calls++; return { status: 206, bytes: new ArrayBuffer(1) }; },
		);
		await expect(client.downloadFile('token', '1')).rejects.toBeInstanceOf(BaiduNetdiskError);
		await expect(client.downloadFileChunks('token', '1', 1)[Symbol.asyncIterator]().next())
			.rejects.toBeInstanceOf(BaiduNetdiskError);
		expect(calls).toBe(0);
	});

	it.each(['../other', 'nested/unexpected', '.', 'folder\\file'])(
		'rejects an invalid child before scanning outside the remote folder: %s', async (name) => {
			const root = '/apps/app/vault';
			const client = new BaiduNetdiskClient(async () => ({
				errno: 0, list: [{ isdir: 1, path: `${root}/${name}` }],
			}));
			await expect(client.listFiles('token', root)).rejects.toBeInstanceOf(BaiduNetdiskError);
		},
	);

	it('validates the account and parses stable user fields', async () => {
		const client = new BaiduNetdiskClient(async (request) => {
			const url = new URL(request.url);
			expect(url.pathname).toBe('/rest/2.0/xpan/nas');
			expect(url.searchParams.get('method')).toBe('uinfo');
			expect(url.searchParams.get('access_token')).toBe('token');
			return { errno: 0, baidu_name: 'Test user', uk: 12345, vip_type: 0 };
		});

		await expect(client.getUserInfo('token')).resolves.toEqual({
			displayName: 'Test user',
			userId: '12345',
			vipType: 0,
		});
	});

	it('uploads one block and creates the remote test file', async () => {
		const requests: Array<{ url: string; method?: string; body?: string | ArrayBuffer }> = [];
		const client = new BaiduNetdiskClient(async (request) => {
			requests.push(request);
			const method = new URL(request.url).searchParams.get('method');
			if (method === 'precreate') return { errno: 0, uploadid: 'upload-id', block_list: [0] };
			// The PCS superfile2 success response contains md5/request_id and may omit errno.
			if (method === 'upload') return { md5: 'block-md5', request_id: 123 };
			return { errno: 0, fs_id: 987 };
		});

		const result = await client.uploadSmallFile(
			'token',
			'/apps/BaiduSyncPersonal/vault-sync/.baidu-sync-test.txt',
			new TextEncoder().encode('hello').buffer,
			'block-md5',
		);

		expect(result.fileId).toBe('987');
		expect(requests.map((request) => new URL(request.url).searchParams.get('method')))
			.toEqual(['precreate', 'upload', 'create']);
		expect(requests[1]?.body).toBeInstanceOf(ArrayBuffer);
	});

	it('gets a download link and returns downloaded bytes', async () => {
		const client = new BaiduNetdiskClient(
			async (request) => {
				const url = new URL(request.url);
				expect(url.searchParams.get('fsids')).toBe('[987]');
				return { errno: 0, list: [{ fs_id: 987, dlink: 'https://d.pcs.baidu.com/file' }] };
			},
			async (url) => {
				expect(new URL(url).searchParams.get('access_token')).toBe('token');
				return new TextEncoder().encode('hello').buffer;
			},
		);

		const bytes = await client.downloadFile('token', '987');
		expect(new TextDecoder().decode(bytes)).toBe('hello');
	});

	it('downloads a large file as validated byte ranges', async () => {
		const ranges: string[] = [];
		const source = new TextEncoder().encode('abcdefghij');
		const client = new BaiduNetdiskClient(
			async () => ({ errno: 0, list: [{ fs_id: 988, dlink: 'https://d.pcs.baidu.com/file' }] }),
			undefined,
			async (url, start, end) => {
				expect(new URL(url).searchParams.get('access_token')).toBe('token');
				ranges.push(`bytes=${start}-${end}`);
				return { status: 206, bytes: source.slice(start, end + 1).buffer };
			},
		);

		const chunks: string[] = [];
		for await (const chunk of client.downloadFileChunks('token', '988', 10, 4)) {
			chunks.push(new TextDecoder().decode(chunk));
		}
		expect(ranges).toEqual(['bytes=0-3', 'bytes=4-7', 'bytes=8-9']);
		expect(chunks).toEqual(['abcd', 'efgh', 'ij']);
	});

	it('rejects a range response when the server ignores partial download', async () => {
		const client = new BaiduNetdiskClient(
			async () => ({ errno: 0, list: [{ fs_id: 989, dlink: 'https://d.pcs.baidu.com/file' }] }),
			undefined,
			async () => ({ status: 200, bytes: new ArrayBuffer(10) }),
		);

		const consume = async () => {
			for await (const chunk of client.downloadFileChunks('token', '989', 10, 4)) { void chunk; }
		};
		await expect(consume()).rejects.toMatchObject({
			name: 'BaiduRangeResponseError',
			status: 200,
			expectedBytes: 4,
			actualBytes: 10,
		});
		await expect(consume()).rejects.toBeInstanceOf(BaiduRangeResponseError);
	});

	it('skips the part upload when precreate reports a rapid upload', async () => {
		const methods: Array<string | null> = [];
		const client = new BaiduNetdiskClient(async (request) => {
			const method = new URL(request.url).searchParams.get('method');
			methods.push(method);
			if (method === 'precreate') {
				return { errno: 0, uploadid: 'rapid-upload-id', block_list: [] };
			}
			if (method === 'upload') throw new Error('part upload must be skipped');
			return { errno: 0, fs_id: 321 };
		});

		await expect(client.uploadSmallFile(
			'token',
			'/apps/BaiduSyncPersonal/vault-sync/.baidu-sync-test.txt',
			new TextEncoder().encode('hello').buffer,
			'5d41402abc4b2a76b9719d911017c592',
		)).resolves.toEqual({ fileId: '321' });
		expect(methods).toEqual(['precreate', 'create']);
	});

	it('reports which transfer stage returned a safe Baidu errno', async () => {
		const client = new BaiduNetdiskClient(async (request) => {
			const method = new URL(request.url).searchParams.get('method');
			if (method === 'precreate') {
				return { errno: 0, uploadid: 'upload-id', block_list: [0] };
			}
			return { errno: 2 };
		});

		try {
			await client.uploadSmallFile(
				'token',
				'/apps/BaiduSyncPersonal/vault-sync/test.txt',
				new TextEncoder().encode('hello').buffer,
				'5d41402abc4b2a76b9719d911017c592',
			);
			throw new Error('expected transfer to fail');
		} catch (error) {
			expect(error).toBeInstanceOf(BaiduTransferError);
			expect(error).toMatchObject({ stage: 'part upload', errno: 2 });
			expect(String(error)).not.toContain('token');
		}
	});

	it('lists files recursively below the configured remote root', async () => {
		const client = new BaiduNetdiskClient(async (request) => {
			const dir = new URL(request.url).searchParams.get('dir');
			if (dir === '/apps/BaiduSyncPersonal/vault-sync') {
				return {
					errno: 0,
					list: [
						{ isdir: 1, path: `${dir}/folder`, server_filename: 'folder' },
						{ isdir: 0, path: `${dir}/root.md`, fs_id: 10, size: 4, md5: 'd41d8cd98f00b204e9800998ecf8427e' },
					],
				};
			}
			return {
				errno: 0,
				list: [{ isdir: 0, path: `${dir}/nested.md`, fs_id: 11, size: 6, md5: '5d41402abc4b2a76b9719d911017c592' }],
			};
		});

		await expect(client.listFiles('token', '/apps/BaiduSyncPersonal/vault-sync'))
			.resolves.toEqual([
				{ path: '/apps/BaiduSyncPersonal/vault-sync/folder/nested.md', fileId: '11', size: 6, md5: '5d41402abc4b2a76b9719d911017c592' },
				{ path: '/apps/BaiduSyncPersonal/vault-sync/root.md', fileId: '10', size: 4, md5: 'd41d8cd98f00b204e9800998ecf8427e' },
			]);
	});

	it('keeps a remote file with missing md5 visible to prevent overwrite', async () => {
		const root = '/apps/BaiduSyncPersonal/vault-sync';
		const client = new BaiduNetdiskClient(async () => ({
			errno: 0,
			list: [{ isdir: 0, path: `${root}/unknown.bin`, fs_id: 12, size: 8 }],
		}));

		await expect(client.listFiles('token', root)).resolves.toEqual([
			{ path: `${root}/unknown.bin`, fileId: '12', size: 8, md5: null },
		]);
	});

	it('treats a malformed remote md5 as unknown so content can be verified', async () => {
		const root = '/apps/BaiduSyncPersonal/vault-sync';
		const client = new BaiduNetdiskClient(async () => ({
			errno: 0,
			list: [{ isdir: 0, path: `${root}/empty.md`, fs_id: 13, size: 0, md5: '0' }],
		}));

		await expect(client.listFiles('token', root)).resolves.toEqual([
			{ path: `${root}/empty.md`, fileId: '13', size: 0, md5: null },
		]);
	});

	it('uploads every requested part with its matching part sequence', async () => {
		const partSequences: string[] = [];
		const client = new BaiduNetdiskClient(async (request) => {
			const url = new URL(request.url);
			const method = url.searchParams.get('method');
			if (method === 'precreate') return { errno: 0, uploadid: 'multi-id', block_list: [0, 1] };
			if (method === 'upload') {
				partSequences.push(url.searchParams.get('partseq') ?? '');
				return { md5: `part-${partSequences.length}` };
			}
			return { errno: 0, fs_id: 99 };
		});
		const bytes = new TextEncoder().encode('abcdef').buffer;

		await client.uploadFile('token', '/apps/BaiduSyncPersonal/vault-sync/multi.bin', bytes, [
			'900150983cd24fb0d6963f7d28e17f72',
			'4ed9407630eb1000c0f6b63842defa7d',
		], 3);

		expect(partSequences).toEqual(['0', '1']);
	});

	it('creates every missing directory segment in order', async () => {
		const created: string[] = [];
		const existing = new Set(['/apps']);
		const client = new BaiduNetdiskClient(async (request) => {
			const url = new URL(request.url);
			const path = url.searchParams.get('dir') ?? '';
			expect(path).not.toBe('/apps');
			if (url.searchParams.get('method') === 'list') {
				return existing.has(path) ? { errno: 0, list: [] } : { errno: -9 };
			}
			const body = new URLSearchParams(typeof request.body === 'string' ? request.body : '');
			created.push(body.get('path') ?? '');
			existing.add(body.get('path') ?? '');
			return { errno: 0 };
		});

		await client.ensureDirectory('token', '/apps/BaiduSyncPersonal/vault-sync');
		expect(created).toEqual([
			'/apps/BaiduSyncPersonal',
			'/apps/BaiduSyncPersonal/vault-sync',
		]);
	});

	it('never includes the access token in API error messages', async () => {
		const secret = 'sensitive-access-token';
		const client = new BaiduNetdiskClient(async () => ({ errno: 111, errmsg: secret }));

		await expect(client.getUserInfo(secret)).rejects.toBeInstanceOf(BaiduNetdiskError);
		try {
			await client.getUserInfo(secret);
		} catch (error) {
			expect(String(error)).not.toContain(secret);
		}
	});
});
