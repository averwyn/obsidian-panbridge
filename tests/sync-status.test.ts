import { describe, expect, it, vi } from 'vitest';
import { SyncStatus } from '../src/sync/sync-status';

describe('SyncStatus', () => {
	it('publishes live status changes and keeps the latest value', () => {
		const status = new SyncStatus('空闲');
		const listener = vi.fn();
		const unsubscribe = status.subscribe(listener);
		status.set('正在扫描文件…');
		expect(status.current).toBe('正在扫描文件…');
		expect(listener).toHaveBeenCalledWith('正在扫描文件…');
		unsubscribe();
		status.set('同步完成');
		expect(listener).toHaveBeenCalledTimes(1);
	});
});
