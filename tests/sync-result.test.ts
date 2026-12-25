import { describe, expect, it } from 'vitest';
import { describeSyncResult } from '../src/sync/sync-result';

const complete = { uploaded: 12, downloaded: 3, deleted: 0, pendingDeletes: 0, conflicts: 0, skippedTooLarge: 0, failed: 0 };
describe('sync completion status', () => {
	it('puts failures before transfer totals so they remain visible in a short status bar', () => {
		const result = describeSyncResult({ ...complete, failed: 2, conflicts: 1 });
		expect(result.outcome).toBe('partial');
		expect(result.headline.slice(0, 32)).toContain('2 个文件同步失败');
	});
	it.each(['conflicts', 'pendingDeletes', 'skippedTooLarge'] as const)('does not call %s a complete success', (key) => {
		expect(describeSyncResult({ ...complete, [key]: 1 }).outcome).toBe('partial');
	});
	it('accepts a clean run with no pending work', () => {
		expect(describeSyncResult(complete)).toEqual({ outcome: 'success', headline: '同步成功' });
	});
});
