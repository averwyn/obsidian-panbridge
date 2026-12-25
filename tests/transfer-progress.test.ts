import { describe, expect, it } from 'vitest';
import { formatTransferProgress } from '../src/sync/transfer-progress';

describe('formatTransferProgress', () => {
	it('formats streamed download progress in MiB and percent', () => {
		expect(formatTransferProgress('Sample.pdf', 48 * 1024 * 1024, 120 * 1024 * 1024))
			.toBe('正在下载 Sample.pdf：48.0 / 120.0 MiB（40%）');
	});

	it('caps the displayed percentage at 100', () => {
		expect(formatTransferProgress('file.pdf', 11, 10)).toContain('（100%）');
	});
});
