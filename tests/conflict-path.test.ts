import { describe, expect, it } from 'vitest';
import { makeConflictPath } from '../src/sync/conflict-path';

describe('makeConflictPath', () => {
	it('places a sanitized device and timestamp before the extension', () => {
		expect(makeConflictPath('folder/note.md', 'Android phone/1', new Date('2026-07-16T15:32:00Z')))
			.toBe('folder/note.sync-conflict-Android-phone-1-20260716T153200Z.md');
	});
});
