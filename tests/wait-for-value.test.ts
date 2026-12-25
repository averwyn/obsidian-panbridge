import { describe, expect, it, vi } from 'vitest';
import { waitForValue } from '../src/sync/wait-for-value';

describe('waitForValue', () => {
	it('returns an immediately created value without waiting', async () => {
		const wait = vi.fn(async () => undefined);
		expect(await waitForValue('file', () => null, wait)).toBe('file');
		expect(wait).not.toHaveBeenCalled();
	});

	it('waits for an asynchronously indexed value', async () => {
		let attempts = 0;
		const wait = vi.fn(async () => undefined);
		const value = await waitForValue<string>(null, () => (++attempts === 2 ? 'file' : null), wait, 3);
		expect(value).toBe('file');
		expect(wait).toHaveBeenCalledTimes(2);
	});

	it('fails explicitly when the value never appears', async () => {
		await expect(waitForValue(null, () => null, async () => undefined, 2))
			.rejects.toThrow('Created vault file was not indexed in time.');
	});
});
