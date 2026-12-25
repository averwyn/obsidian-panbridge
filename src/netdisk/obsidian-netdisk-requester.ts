import { requestUrl } from 'obsidian';
import type { NetdiskRequest } from './netdisk-client';
import type { BinaryRangeResponse } from './netdisk-client';

const BAIDU_DOWNLOAD_USER_AGENT = 'pan.baidu.com';

export async function requestBaiduNetdiskJson(request: NetdiskRequest): Promise<unknown> {
	// Source: https://docs.obsidian.md/Reference/TypeScript+API/requestUrl
	const response = await requestUrl({
		url: request.url,
		method: request.method ?? 'GET',
		body: request.body,
		headers: request.headers,
		throw: false,
	});
	return response.json;
}

export async function requestBaiduNetdiskBytes(url: string): Promise<ArrayBuffer> {
	const response = await requestUrl({
		url,
		method: 'GET',
		headers: { 'User-Agent': BAIDU_DOWNLOAD_USER_AGENT },
		throw: false,
	});
	if (response.status < 200 || response.status >= 300) {
		throw new Error('Baidu Netdisk download failed.');
	}
	return response.arrayBuffer;
}

export async function requestBaiduNetdiskRange(
	url: string,
	start: number,
	end: number,
): Promise<BinaryRangeResponse> {
	const response = await requestUrl({
		url,
		method: 'GET',
		headers: {
			Range: `bytes=${start}-${end}`,
			'User-Agent': BAIDU_DOWNLOAD_USER_AGENT,
		},
		throw: false,
	});
	return { status: response.status, bytes: response.arrayBuffer };
}
