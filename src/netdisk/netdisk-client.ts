export interface NetdiskRequest {
	url: string;
	method?: 'GET' | 'POST';
	body?: string | ArrayBuffer;
	headers?: Record<string, string>;
}

export type NetdiskRequester = (request: NetdiskRequest) => Promise<unknown>;
export type BinaryRequester = (url: string) => Promise<ArrayBuffer>;
export interface BinaryRangeResponse {
	status: number;
	bytes: ArrayBuffer;
}
export type BinaryRangeRequester = (
	url: string,
	start: number,
	end: number,
) => Promise<BinaryRangeResponse>;

export interface BaiduUserInfo {
	displayName: string;
	userId: string;
	vipType: number;
}

export interface RemoteNetdiskFile {
	path: string;
	fileId: string;
	size: number;
	md5: string | null;
}

export class BaiduNetdiskError extends Error {
	constructor(readonly errno: number, message = 'Baidu Netdisk rejected the request.') {
		super(message);
		this.name = 'BaiduNetdiskError';
	}
}

export type TransferStage =
	| 'precreate'
	| 'part upload'
	| 'create file'
	| 'get download link'
	| 'download';

export class BaiduTransferError extends Error {
	constructor(
		readonly stage: TransferStage,
		readonly errno: number,
	) {
		super(`Baidu transfer failed during ${stage} (errno=${errno}).`);
		this.name = 'BaiduTransferError';
	}
}

export class BaiduRangeResponseError extends BaiduTransferError {
	override readonly name = 'BaiduRangeResponseError';

	constructor(
		readonly status: number,
		readonly expectedBytes: number,
		readonly actualBytes: number,
	) {
		super('download', -1);
	}
}

const NAS_ENDPOINT = 'https://pan.baidu.com/rest/2.0/xpan/nas';
const FILE_ENDPOINT = 'https://pan.baidu.com/rest/2.0/xpan/file';
const MULTIMEDIA_ENDPOINT = 'https://pan.baidu.com/rest/2.0/xpan/multimedia';
const UPLOAD_ENDPOINT = 'https://d.pcs.baidu.com/rest/2.0/pcs/superfile2';

export class BaiduNetdiskClient {
	constructor(
		private readonly request: NetdiskRequester,
		private readonly requestBytes?: BinaryRequester,
		private readonly requestRange?: BinaryRangeRequester,
	) {}

	async getUserInfo(accessToken: string): Promise<BaiduUserInfo> {
		const response = await this.request({
			url: apiUrl(NAS_ENDPOINT, accessToken, { method: 'uinfo' }),
		});
		const value = requireSuccess(response);
		const displayName = readString(value, 'baidu_name');
		const userId = value.uk;
		const vipType = value.vip_type;
		if (displayName === null || (typeof userId !== 'number' && typeof userId !== 'string') || typeof vipType !== 'number') {
			throw new BaiduNetdiskError(-1, 'Baidu returned invalid account information.');
		}
		return { displayName, userId: String(userId), vipType };
	}

	async ensureDirectory(accessToken: string, absolutePath: string): Promise<void> {
		const segments = normalizePath(absolutePath).split('/').filter(Boolean);
		let current = '';
		for (const segment of segments) {
			current += `/${segment}`;
			// The provider owns this parent. Applications need access only to their own directory.
			if (current === '/apps') continue;
			if (await this.directoryExists(accessToken, current)) continue;
			await this.createDirectory(accessToken, current);
		}
	}

	async listFiles(accessToken: string, remoteRoot: string, recursive = true): Promise<RemoteNetdiskFile[]> {
		const root = normalizePath(remoteRoot);
		const directories = [root];
		const files: RemoteNetdiskFile[] = [];
		const seen = new Set<string>();
		while (directories.length > 0) {
			const directory = directories.shift();
			if (!directory) continue;
			let start = 0;
			while (true) {
				const response = requireSuccess(await this.request({
					url: apiUrl(FILE_ENDPOINT, accessToken, {
						method: 'list',
						dir: directory,
						start: String(start),
						limit: '1000',
						order: 'name',
						desc: '0',
					}),
				}));
				const entries = readRecordArray(response, 'list');
				for (const entry of entries) {
					const path = readString(entry, 'path');
					const name = path?.slice(directory.length + 1);
					if (!path?.startsWith(`${directory}/`) || !name || name === '.' || name === '..' ||
						name.includes('/') || name.includes('\\')) {
						throw new BaiduNetdiskError(-1, 'Baidu returned an invalid directory entry.');
					}
					if (seen.has(path)) throw new BaiduNetdiskError(-1, 'The directory changed during listing.');
					seen.add(path);
					if (entry.isdir === 1) {
						if (recursive) directories.push(path);
						continue;
					}
					const md5 = readMd5(entry, 'md5');
					const fileId = entry.fs_id;
					const size = entry.size;
					if ((typeof fileId !== 'number' && typeof fileId !== 'string') ||
						typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
						throw new BaiduNetdiskError(-1, 'Baidu returned an incomplete file entry.');
					}
					files.push({ path, fileId: String(fileId), size, md5 });
				}
				if (entries.length < 1000) break;
				start += entries.length;
			}
		}
		return files.sort((a, b) => a.path.localeCompare(b.path));
	}

	async uploadSmallFile(
		accessToken: string,
		path: string,
		bytes: ArrayBuffer,
		blockMd5: string,
	): Promise<{ fileId: string }> {
		return this.uploadFile(accessToken, path, bytes, [blockMd5], Math.max(1, bytes.byteLength));
	}

	async uploadFile(
		accessToken: string,
		path: string,
		bytes: ArrayBuffer,
		blockMd5s: string[],
		blockSize = 4 * 1024 * 1024,
		beforeCommit?: () => Promise<void>,
	): Promise<{ fileId: string }> {
		const expectedBlocks = Math.max(1, Math.ceil(bytes.byteLength / blockSize));
		if (blockMd5s.length !== expectedBlocks || blockMd5s.some((hash) => !hash.trim())) {
			throw new BaiduNetdiskError(-1, 'The upload block list does not match the file.');
		}
		const blockList = JSON.stringify(blockMd5s);
		const precreateBody = new URLSearchParams({
			path: normalizePath(path),
			size: String(bytes.byteLength),
			isdir: '0',
			autoinit: '1',
			block_list: blockList,
			rtype: '3',
		});
		const precreate = await transferStage('precreate', async () =>
			requireSuccess(await this.request({
				url: apiUrl(FILE_ENDPOINT, accessToken, { method: 'precreate' }),
				method: 'POST',
				body: precreateBody.toString(),
				headers: formHeaders(),
			})),
		);
		const uploadId = readString(precreate, 'uploadid');
		if (!uploadId) throw new BaiduNetdiskError(-1, 'Baidu returned invalid upload preparation data.');

		for (const partIndex of requestedUploadParts(precreate)) {
			if (partIndex < 0 || partIndex >= blockMd5s.length) {
				throw new BaiduNetdiskError(-1, 'Baidu requested an invalid upload part.');
			}
			const boundary = `baidu-sync-${Date.now().toString(16)}`;
			const part = bytes.slice(partIndex * blockSize, Math.min(bytes.byteLength, (partIndex + 1) * blockSize));
			await transferStage('part upload', async () => requireUploadSuccess(await this.request({
				url: apiUrl(UPLOAD_ENDPOINT, accessToken, {
					method: 'upload',
					type: 'tmpfile',
					path: normalizePath(path),
					uploadid: uploadId,
					partseq: String(partIndex),
				}),
				method: 'POST',
				body: multipartFile(part, boundary),
				headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
			})));
		}

		const createBody = new URLSearchParams({
			path: normalizePath(path),
			size: String(bytes.byteLength),
			isdir: '0',
			uploadid: uploadId,
			block_list: blockList,
			rtype: '3',
		});
		await beforeCommit?.();
		const created = await transferStage('create file', async () =>
			requireSuccess(await this.request({
				url: apiUrl(FILE_ENDPOINT, accessToken, { method: 'create' }),
				method: 'POST',
				body: createBody.toString(),
				headers: formHeaders(),
			})),
		);
		const fileId = created.fs_id;
		if (typeof fileId !== 'number' && typeof fileId !== 'string') {
			throw new BaiduNetdiskError(-1, 'Baidu returned invalid created-file data.');
		}
		return { fileId: String(fileId) };
	}

	async downloadFile(accessToken: string, fileId: string): Promise<ArrayBuffer> {
		if (!this.requestBytes) throw new BaiduNetdiskError(-1, 'Binary downloads are not configured.');
		const url = await this.getDownloadUrl(accessToken, fileId);
		return transferStage('download', () => this.requestBytes!(url));
	}

	async *downloadFileChunks(
		accessToken: string,
		fileId: string,
		size: number,
		chunkSize = 4 * 1024 * 1024,
	): AsyncIterable<ArrayBuffer> {
		if (!this.requestRange) throw new BaiduNetdiskError(-1, 'Range downloads are not configured.');
		if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(chunkSize) || chunkSize <= 0) {
			throw new BaiduNetdiskError(-1, 'Invalid range download size.');
		}
		const url = await this.getDownloadUrl(accessToken, fileId);
		for (let start = 0; start < size; start += chunkSize) {
			const end = Math.min(size - 1, start + chunkSize - 1);
			const response = await transferStage('download', () => this.requestRange!(url, start, end));
			if (response.status !== 206 || response.bytes.byteLength !== end - start + 1) {
				throw new BaiduRangeResponseError(
					response.status,
					end - start + 1,
					response.bytes.byteLength,
				);
			}
			yield response.bytes;
		}
	}

	private async getDownloadUrl(accessToken: string, fileId: string): Promise<string> {
		const numericFileId = Number(requireText(fileId));
		if (!Number.isSafeInteger(numericFileId) || numericFileId <= 0) {
			throw new BaiduNetdiskError(-1, 'Baidu returned an invalid file ID.');
		}
		const metadata = await transferStage('get download link', async () => requireSuccess(await this.request({
			url: apiUrl(MULTIMEDIA_ENDPOINT, accessToken, {
				method: 'filemetas',
				fsids: JSON.stringify([numericFileId]),
				dlink: '1',
			}),
		})));
		const first = readFirstRecord(metadata, 'list');
		const downloadLink = first ? readString(first, 'dlink') : null;
		if (!downloadLink) throw new BaiduNetdiskError(-1, 'Baidu did not return a download link.');
		const url = trustedDownloadUrl(downloadLink);
		url.searchParams.set('access_token', requireText(accessToken));
		return url.toString();
	}

	async directoryExists(accessToken: string, path: string): Promise<boolean> {
		const response = await this.request({
			url: apiUrl(FILE_ENDPOINT, accessToken, { method: 'list', dir: path, limit: '1' }),
		});
		if (isRecord(response) && response.errno === -9) return false;
		requireSuccess(response);
		return true;
	}

	private async createDirectory(accessToken: string, path: string): Promise<void> {
		const body = new URLSearchParams({ path, isdir: '1', block_list: '[]' });
		const response = await this.request({
			url: apiUrl(FILE_ENDPOINT, accessToken, { method: 'create' }),
			method: 'POST',
			body: body.toString(),
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		});
		requireSuccess(response);
	}
}

function trustedDownloadUrl(link: string): URL {
	let url: URL;
	try { url = new URL(link); }
	catch { throw new BaiduNetdiskError(-1, 'Baidu returned an invalid download URL.'); }
	const trustedHost = ['pcs.baidu.com', 'baidupcs.com', 'pan.baidu.com']
		.some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`));
	if (url.protocol !== 'https:' || !trustedHost || url.port || url.username || url.password) {
		throw new BaiduNetdiskError(-1, 'The download URL is not a trusted Baidu endpoint.');
	}
	return url;
}

async function transferStage<T>(stage: TransferStage, operation: () => Promise<T>): Promise<T> {
	try {
		return await operation();
	} catch (error) {
		if (error instanceof BaiduTransferError) throw error;
		const errno = error instanceof BaiduNetdiskError ? error.errno : -1;
		throw new BaiduTransferError(stage, errno);
	}
}

function formHeaders(): Record<string, string> {
	return { 'Content-Type': 'application/x-www-form-urlencoded' };
}

function multipartFile(bytes: ArrayBuffer, boundary: string): ArrayBuffer {
	const encoder = new TextEncoder();
	const prefix = encoder.encode(
		`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="sync-test.txt"\r\nContent-Type: application/octet-stream\r\n\r\n`,
	);
	const suffix = encoder.encode(`\r\n--${boundary}--\r\n`);
	const result = new Uint8Array(prefix.byteLength + bytes.byteLength + suffix.byteLength);
	result.set(prefix, 0);
	result.set(new Uint8Array(bytes), prefix.byteLength);
	result.set(suffix, prefix.byteLength + bytes.byteLength);
	return result.buffer;
}

function apiUrl(endpoint: string, accessToken: string, params: Record<string, string>): string {
	const url = new URL(endpoint);
	url.searchParams.set('access_token', requireText(accessToken));
	for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
	return url.toString();
}

function normalizePath(value: string): string {
	const path = requireText(value).replaceAll('\\', '/').replace(/\/{2,}/g, '/');
	if (!path.startsWith('/') || path.includes('/../') || path.endsWith('/..')) {
		throw new BaiduNetdiskError(-1, 'The remote directory path is invalid.');
	}
	return path.length > 1 ? path.replace(/\/$/, '') : path;
}

function requireSuccess(value: unknown): Record<string, unknown> {
	if (!isRecord(value) || typeof value.errno !== 'number') {
		throw new BaiduNetdiskError(-1, 'Baidu returned an invalid API response.');
	}
	if (value.errno !== 0) throw new BaiduNetdiskError(value.errno);
	return value;
}

function requireUploadSuccess(value: unknown): Record<string, unknown> {
	if (!isRecord(value)) {
		throw new BaiduNetdiskError(-1, 'Baidu returned an invalid upload response.');
	}
	if (typeof value.errno === 'number' && value.errno !== 0) {
		throw new BaiduNetdiskError(value.errno);
	}
	if (readString(value, 'md5') === null) {
		throw new BaiduNetdiskError(-1, 'Baidu returned an invalid upload response.');
	}
	return value;
}

function requireText(value: string): string {
	const result = value.trim();
	if (!result) throw new BaiduNetdiskError(-1, 'Required Baidu Netdisk configuration is missing.');
	return result;
}

function readString(value: Record<string, unknown>, key: string): string | null {
	return typeof value[key] === 'string' && value[key].trim() ? value[key] : null;
}

function readMd5(value: Record<string, unknown>, key: string): string | null {
	const candidate = readString(value, key)?.toLowerCase() ?? null;
	return candidate && /^[0-9a-f]{32}$/.test(candidate) ? candidate : null;
}

function readFirstRecord(value: Record<string, unknown>, key: string): Record<string, unknown> | null {
	const list: unknown = value[key];
	if (!Array.isArray(list) || list.length === 0) return null;
	const first: unknown = list[0];
	return isRecord(first) ? first : null;
}

function readRecordArray(value: Record<string, unknown>, key: string): Record<string, unknown>[] {
	const list: unknown = value[key];
	if (!Array.isArray(list) || !list.every(isRecord)) throw new BaiduNetdiskError(-1, 'Baidu returned an invalid file list.');
	return list;
}

function requestedUploadParts(value: Record<string, unknown>): number[] {
	const blockList: unknown = value.block_list;
	if (!Array.isArray(blockList)) {
		throw new BaiduNetdiskError(-1, 'Baidu returned invalid upload preparation data.');
	}
	return blockList.filter((part): part is number => Number.isInteger(part));
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
