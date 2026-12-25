import { describe, expect, it, vi } from 'vitest';
import { loadDeletedPathView } from '../src/netdisk/deleted-path-view';

describe('loadDeletedPathView', () => {
	it('uses the cached deletion list as a read-only view during sync', async () => {
		const refresh = vi.fn(async () => ['remote.md']);

		await expect(loadDeletedPathView(true, {
			cached: () => ['cached.md'],
			refresh,
		})).resolves.toEqual({
			paths: ['cached.md'],
			readOnly: true,
			source: 'cache',
			available: true,
		});
		expect(refresh).not.toHaveBeenCalled();
	});

	it('opens a completed-sync cache without waiting for the network', async () => {
		const refresh = vi.fn(async () => ['remote.md']);

		await expect(loadDeletedPathView(false, {
			cached: () => ['cached.md'],
			refresh,
		})).resolves.toEqual({
			paths: ['cached.md'],
			readOnly: false,
			source: 'cache',
			available: true,
		});
		expect(refresh).not.toHaveBeenCalled();
	});

	it('loads the remote list when no completed-sync cache exists', async () => {
		const refresh = vi.fn(async () => ['remote.md']);

		await expect(loadDeletedPathView(false, {
			cached: () => null,
			refresh,
		})).resolves.toEqual({
			paths: ['remote.md'],
			readOnly: false,
			source: 'remote',
			available: true,
		});
		expect(refresh).toHaveBeenCalledOnce();
	});

	it('reports an unavailable remote list without treating it as empty', async () => {
		await expect(loadDeletedPathView(false, {
			cached: () => null,
			refresh: async () => null,
		})).resolves.toEqual({
			paths: [],
			readOnly: false,
			source: 'remote',
			available: false,
		});
	});
});
