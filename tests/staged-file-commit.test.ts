import { describe, expect, it } from 'vitest';
import { commitStagedFile } from '../src/sync/staged-file-commit';

describe('commitStagedFile', () => {
	it('moves an existing file aside before committing and then removes the backup', async () => {
		const events: string[] = [];
		await commitStagedFile({
			existing: 'original', staged: 'staged', targetPath: 'file.pdf', backupPath: '_backup.pdf',
			rename: async (file, path) => { events.push(`rename:${file}:${path}`); },
			remove: async (file) => { events.push(`remove:${file}`); },
		});
		expect(events).toEqual([
			'rename:original:_backup.pdf',
			'rename:staged:file.pdf',
			'remove:original',
		]);
	});

	it('restores the original when committing the staged file fails', async () => {
		const events: string[] = [];
		await expect(commitStagedFile({
			existing: 'original', staged: 'staged', targetPath: 'file.pdf', backupPath: '_backup.pdf',
			rename: async (file, path) => {
				events.push(`rename:${file}:${path}`);
				if (file === 'staged') throw new Error('commit failed');
			},
			remove: async () => undefined,
		})).rejects.toThrow('commit failed');
		expect(events).toEqual([
			'rename:original:_backup.pdf',
			'rename:staged:file.pdf',
			'rename:original:file.pdf',
		]);
	});
});
