import { requestUrl } from 'obsidian';

export async function requestBaiduOAuthJson(url: string): Promise<unknown> {
	// Source: https://docs.obsidian.md/Reference/TypeScript+API/requestUrl
	const response = await requestUrl({
		url,
		method: 'GET',
		throw: false,
	});

	return response.json as unknown;
}
