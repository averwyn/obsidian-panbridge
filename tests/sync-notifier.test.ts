import { describe, expect, it, vi } from 'vitest';
import { SyncNotifier, type SyncNoticeHandle } from '../src/sync/sync-notifier';

function makeHarness(enabled = true) {
	let isEnabled = enabled;
	const notices: Array<{
		message: string;
		duration: number;
		handle: SyncNoticeHandle;
	}> = [];
	const notifier = new SyncNotifier(
		() => isEnabled,
		(message, duration) => {
			const handle = {
				setMessage: vi.fn(),
				hide: vi.fn(),
			};
			notices.push({ message, duration, handle });
			return handle;
		},
	);
	return {
		notifier,
		notices,
		setEnabled: (value: boolean) => { isEnabled = value; },
	};
}

describe('SyncNotifier', () => {
	it('keeps one visible notice updated throughout a running sync', () => {
		const harness = makeHarness();

		harness.notifier.start('开始同步');
		harness.notifier.update('正在下载');

		expect(harness.notices).toHaveLength(1);
		expect(harness.notices[0]?.duration).toBe(0);
		expect(harness.notices[0]?.handle.setMessage).toHaveBeenCalledWith('正在下载');
	});

	it('replaces the persistent progress notice with a timed completion notice', () => {
		const harness = makeHarness();

		harness.notifier.start('开始同步');
		harness.notifier.finish('同步完成', 8_000);

		expect(harness.notices[0]?.handle.hide).toHaveBeenCalledOnce();
		expect(harness.notices[1]).toMatchObject({
			message: '同步完成',
			duration: 8_000,
		});
	});

	it('creates no notices when disabled and hides progress if disabled mid-sync', () => {
		const harness = makeHarness(false);

		harness.notifier.start('不会显示');
		expect(harness.notices).toEqual([]);

		harness.setEnabled(true);
		harness.notifier.start('开始同步');
		harness.setEnabled(false);
		harness.notifier.update('正在下载');

		expect(harness.notices).toHaveLength(1);
		expect(harness.notices[0]?.handle.hide).toHaveBeenCalledOnce();
	});

	it('hides a persistent progress notice when the plugin unloads', () => {
		const harness = makeHarness();

		harness.notifier.start('开始同步');
		harness.notifier.stop();
		harness.notifier.finish('不应在卸载后显示');

		expect(harness.notices[0]?.handle.hide).toHaveBeenCalledOnce();
		expect(harness.notices).toHaveLength(1);
	});
});
