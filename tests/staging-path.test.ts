import { describe, expect, it } from 'vitest';
import { makeIndexedStagingPath } from '../src/sync/staging-path';

describe('makeIndexedStagingPath', () => {
	it('creates a non-hidden temporary file with the target extension', () => {
		const path = makeIndexedStagingPath('papers/Sample.pdf', 123, 'abc');
		expect(path).toBe('_baidu-sync-download-123-abc.pdf');
		expect(path.startsWith('.')).toBe(false);
	});

	it('uses bin when the target has no extension', () => {
		expect(makeIndexedStagingPath('attachment', 123, 'abc'))
			.toBe('_baidu-sync-download-123-abc.bin');
	});
});
