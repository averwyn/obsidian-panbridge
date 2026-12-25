import { describe, expect, it } from 'vitest';
import { createMd5Accumulator, md5ArrayBuffer, md5Blocks } from '../src/sync/content-hash';

describe('md5ArrayBuffer', () => {
	it('matches the standard hello vector used by the live transfer test', () => {
		const bytes = new TextEncoder().encode('hello');
		expect(md5ArrayBuffer(bytes.buffer)).toBe('5d41402abc4b2a76b9719d911017c592');
	});
});

describe('md5Blocks', () => {
	it('hashes each block independently', () => {
		const bytes = new TextEncoder().encode('abcdef');
		expect(md5Blocks(bytes.buffer, 3)).toEqual([
			'900150983cd24fb0d6963f7d28e17f72',
			'4ed9407630eb1000c0f6b63842defa7d',
		]);
	});
});

describe('createMd5Accumulator', () => {
	it('matches the whole-file hash when bytes arrive in chunks', () => {
		const accumulator = createMd5Accumulator();
		accumulator.append(new TextEncoder().encode('hel').buffer);
		accumulator.append(new TextEncoder().encode('lo').buffer);
		expect(accumulator.end()).toBe('5d41402abc4b2a76b9719d911017c592');
	});
});
