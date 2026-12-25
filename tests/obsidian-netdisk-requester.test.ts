import { beforeEach, describe, expect, it, vi } from 'vitest';

const requestUrlMock = vi.hoisted(() => vi.fn());

vi.mock('obsidian', () => ({
	requestUrl: requestUrlMock,
}));

import {
	requestBaiduNetdiskBytes,
	requestBaiduNetdiskRange,
} from '../src/netdisk/obsidian-netdisk-requester';

describe('Obsidian Netdisk requester', () => {
	beforeEach(() => {
		requestUrlMock.mockReset();
	});

	it('sends Baidu required user agent for whole-file downloads', async () => {
		requestUrlMock.mockResolvedValue({
			status: 200,
			arrayBuffer: new ArrayBuffer(8),
		});

		await requestBaiduNetdiskBytes('https://d.pcs.baidu.com/file');

		expect(requestUrlMock).toHaveBeenCalledWith({
			url: 'https://d.pcs.baidu.com/file',
			method: 'GET',
			headers: { 'User-Agent': 'pan.baidu.com' },
			throw: false,
		});
	});

	it('sends Baidu required user agent with byte-range downloads', async () => {
		requestUrlMock.mockResolvedValue({
			status: 206,
			arrayBuffer: new ArrayBuffer(4),
		});

		await requestBaiduNetdiskRange(
			'https://d.pcs.baidu.com/file',
			0,
			3,
		);

		expect(requestUrlMock).toHaveBeenCalledWith({
			url: 'https://d.pcs.baidu.com/file',
			method: 'GET',
			headers: {
				Range: 'bytes=0-3',
				'User-Agent': 'pan.baidu.com',
			},
			throw: false,
		});
	});
});
