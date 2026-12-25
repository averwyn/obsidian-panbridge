import { afterEach, describe, expect, it, vi } from 'vitest';
import { DebouncedSyncTrigger, shouldRunScheduledSync } from '../src/sync/auto-sync-policy';

afterEach(() => vi.useRealTimers());

describe('shouldRunScheduledSync', () => {
	it('is disabled when the interval is zero', () => {
		expect(shouldRunScheduledSync(0, 0, 1_000_000)).toBe(false);
	});

	it('runs only after the configured interval', () => {
		expect(shouldRunScheduledSync(1_000, 10, 600_999)).toBe(false);
		expect(shouldRunScheduledSync(1_000, 10, 601_000)).toBe(true);
	});
});

describe('DebouncedSyncTrigger', () => {
	it('collapses repeated changes into one sync', async () => {
		vi.useFakeTimers();
		const sync = vi.fn();
		const trigger = new DebouncedSyncTrigger(sync, 30_000, { setTimeout, clearTimeout });
		trigger.notify();
		await vi.advanceTimersByTimeAsync(20_000);
		trigger.notify();
		await vi.advanceTimersByTimeAsync(29_999);
		expect(sync).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(sync).toHaveBeenCalledTimes(1);
	});

	it('can cancel a pending sync during plugin unload', async () => {
		vi.useFakeTimers();
		const sync = vi.fn();
		const trigger = new DebouncedSyncTrigger(sync, 1_000, { setTimeout, clearTimeout });
		trigger.notify();
		trigger.cancel();
		await vi.runAllTimersAsync();
		expect(sync).not.toHaveBeenCalled();
	});
});
