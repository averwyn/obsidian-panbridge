import { describe, expect, it, vi } from 'vitest';
import { loadConflictView } from '../src/netdisk/conflict-view';
import type { ConflictState } from '../src/sync/conflict-record';

const cached = [{ status: 'open' }] as ConflictState[];

describe('loadConflictView', () => {
	it('uses the local cache without refreshing during sync', async () => {
		const refresh = vi.fn(async () => [] as ConflictState[]);

		await expect(loadConflictView(true, {
			cached: () => cached,
			refresh,
		})).resolves.toEqual({
			states: cached,
			readOnly: true,
			source: 'cache',
			available: true,
		});
		expect(refresh).not.toHaveBeenCalled();
	});

	it('refreshes when no usable cache exists outside sync', async () => {
		const refresh = vi.fn(async () => cached);

		await expect(loadConflictView(false, {
			cached: () => null,
			refresh,
		})).resolves.toEqual({
			states: cached,
			readOnly: false,
			source: 'remote',
			available: true,
		});
	});

	it('reports an unavailable failed refresh', async () => {
		await expect(loadConflictView(false, {
			cached: () => null,
			refresh: async () => null,
		})).resolves.toMatchObject({
			states: [],
			available: false,
		});
	});
});
