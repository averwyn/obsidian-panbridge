import { describe, expect, it, vi } from 'vitest';
import {
	appendBinaryWithRuntimeFallback,
	appendBinaryWithFallback,
	invokeBinaryAppendWithOptions,
} from '../src/sync/binary-append';

describe('appendBinaryWithFallback', () => {
	it('uses the vault append implementation when it is available', async () => {
		const primary = vi.fn(async () => undefined);
		const fallback = vi.fn(async () => undefined);

		await appendBinaryWithFallback(primary, fallback);

		expect(primary).toHaveBeenCalledOnce();
		expect(fallback).not.toHaveBeenCalled();
	});

	it('uses the adapter append implementation when the vault implementation is unavailable', async () => {
		const fallback = vi.fn(async () => undefined);

		await appendBinaryWithFallback(undefined, fallback);

		expect(fallback).toHaveBeenCalledOnce();
	});

	it('reports an explicit compatibility error when neither implementation exists', async () => {
		await expect(appendBinaryWithFallback(undefined, undefined))
			.rejects.toThrow('Binary append is unavailable in this Obsidian runtime.');
	});

	it('prefers the supported vault implementation on mobile', async () => {
		const vaultAppend = vi.fn(async () => undefined);
		const adapterAppend = vi.fn(async () => undefined);

		await appendBinaryWithRuntimeFallback(vaultAppend, adapterAppend);

		expect(vaultAppend).toHaveBeenCalledOnce();
		expect(adapterAppend).not.toHaveBeenCalled();
	});

	it('identifies an adapter failure on mobile without exposing its message', async () => {
		const adapterAppend = vi.fn(async () => { throw new TypeError('internal path'); });

		await expect(appendBinaryWithRuntimeFallback(undefined, adapterAppend))
			.rejects.toMatchObject({ name: 'BinaryAppendError', stage: 'append-adapter', causeName: 'TypeError' });
	});

	it('keeps a short cause message for local diagnostics', async () => {
		const vaultAppend = vi.fn(async () => { throw new TypeError('appendFile is not implemented'); });

		await expect(appendBinaryWithRuntimeFallback(vaultAppend, undefined))
			.rejects.toMatchObject({
				name: 'BinaryAppendError',
				stage: 'append-vault',
				causeName: 'TypeError',
				causeMessage: 'appendFile is not implemented',
			});
	});

	it('always supplies an options object to Obsidian binary append APIs', async () => {
		const append = vi.fn(async () => undefined);
		const bytes = new ArrayBuffer(1);

		await invokeBinaryAppendWithOptions(append, 'temp.part', bytes);

		expect(append).toHaveBeenCalledWith('temp.part', bytes, {});
	});
});
