import { describe, expect, it } from 'vitest';
import { resolveSyncAction } from '../src/sync/sync-policy';

describe('resolveSyncAction', () => {
	it('uploads when only the local file changed', () => {
		expect(resolveSyncAction({ baseHash: 'base', localHash: 'local', remoteHash: 'base' })).toBe('upload');
	});

	it('downloads when only the remote file changed', () => {
		expect(resolveSyncAction({ baseHash: 'base', localHash: 'base', remoteHash: 'remote' })).toBe('download');
	});

	it('skips when both sides have the same content', () => {
		expect(resolveSyncAction({ baseHash: 'base', localHash: 'same', remoteHash: 'same' })).toBe('skip');
	});

	it('creates a conflict when both sides changed differently', () => {
		expect(resolveSyncAction({ baseHash: 'base', localHash: 'local', remoteHash: 'remote' })).toBe('conflict');
	});

	it('keeps a modified local file when the remote file was deleted', () => {
		expect(resolveSyncAction({ baseHash: 'base', localHash: 'local', remoteHash: null })).toBe('conflict');
	});

	it('restores a locally deleted file because delete propagation is disabled', () => {
		expect(resolveSyncAction({ baseHash: 'base', localHash: null, remoteHash: 'base' })).toBe('download');
	});

	it('restores a remotely deleted file because delete propagation is disabled', () => {
		expect(resolveSyncAction({ baseHash: 'base', localHash: 'base', remoteHash: null })).toBe('upload');
	});

	it('uploads a new local file', () => {
		expect(resolveSyncAction({ baseHash: null, localHash: 'local', remoteHash: null })).toBe('upload');
	});

	it('downloads a new remote file', () => {
		expect(resolveSyncAction({ baseHash: null, localHash: null, remoteHash: 'remote' })).toBe('download');
	});
});
