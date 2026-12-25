import { describe, expect, it } from 'vitest';
import { getCachedLocalHash } from '../src/sync/local-hash-cache';

describe('getCachedLocalHash', () => {
	it('reuses a hash only when file size and modification time still match', () => {
		const cache = {
			'large.pdf': { hash: 'cached', size: 70_000_000, mtime: 1234 },
		};

		expect(getCachedLocalHash(cache, 'large.pdf', 70_000_000, 1234)).toBe('cached');
		expect(getCachedLocalHash(cache, 'large.pdf', 70_000_001, 1234)).toBeNull();
		expect(getCachedLocalHash(cache, 'large.pdf', 70_000_000, 1235)).toBeNull();
		expect(getCachedLocalHash(cache, 'missing.pdf', 70_000_000, 1234)).toBeNull();
	});
});
