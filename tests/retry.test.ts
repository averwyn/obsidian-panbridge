import { describe, expect, it, vi } from 'vitest';
import { withRetry } from '../src/netdisk/retry';

describe('withRetry', () => {
	it('retries a transient failure and returns the successful result', async () => {
		let attempts = 0;
		const result = await withRetry(async () => {
			attempts += 1;
			if (attempts < 3) throw new Error('temporary');
			return 'ok';
		}, { attempts: 3, delay: vi.fn(async () => undefined) });
		expect(result).toBe('ok');
		expect(attempts).toBe(3);
	});

	it('does not retry when the error is not retryable', async () => {
		let attempts = 0;
		await expect(withRetry(async () => {
			attempts += 1;
			throw new Error('permanent');
		}, { attempts: 3, shouldRetry: () => false, delay: vi.fn(async () => undefined) }))
			.rejects.toThrow('permanent');
		expect(attempts).toBe(1);
	});
});
