import { describe, expect, it } from 'vitest';
import { shouldSyncPath } from '../src/sync/path-policy';

describe('shouldSyncPath', () => {
	const configDir = 'config';

	it.each([
		'config/app.json',
		'config/workspace.json',
		'.trash/deleted.md',
		'.baidu-sync/deletions/event.json',
		'notes/draft.tmp',
		'notes/.sync-conflict-123.md',
		'.baidu-sync-connection-test.txt',
		'_baidu-sync-download-123-abc.pdf',
		'folder/_baidu-sync-download-123-abc.zip',
		'../escape.md',
		'folder/../escape.md',
		'project/.env',
		'.git/config',
		'/.trash/note.md',
		'C:/outside.md',
		'folder//note.md',
		'folder/invalid./note.md',
		'folder/note.md:stream',
		'notes/line\nbreak.md',
	])('excludes unsafe or temporary path %s', (path) => {
		expect(shouldSyncPath(path, configDir)).toBe(false);
	});

	it.each([
		'notes/example.md',
		'canvas/plan.canvas',
		'attachments/photo.jpg',
		'attachments/reference.pdf',
	])('includes normal vault path %s', (path) => {
		expect(shouldSyncPath(path, configDir)).toBe(true);
	});

	it('normalizes Windows separators before applying exclusions', () => {
		expect(shouldSyncPath('config\\workspace-mobile.json', configDir)).toBe(false);
	});

	it('supports a nested custom configuration directory', () => {
		expect(shouldSyncPath('system/config/app.json', 'system/config')).toBe(false);
	});

	it.each([
		['private/secret.md', ['private/**']],
		['attachments/archive.zip', ['*.zip']],
		['draft.md', ['draft.md']],
	])('supports user exclusion pattern for %s', (path, patterns) => {
		expect(shouldSyncPath(path, configDir, patterns)).toBe(false);
	});

	it('does not treat regex characters in exclusion patterns as expressions', () => {
		expect(shouldSyncPath('notes/file1.md', configDir, ['file[0-9].md'])).toBe(true);
	});

	it('matches a file name at any depth but never matches its parent folders', () => {
		const exclusions = ['*.zip', 'draft?.md'];
		expect(shouldSyncPath('资料/Work/DrAfT1.MD', configDir, exclusions)).toBe(false);
		expect(shouldSyncPath('Files/REPORT.ZIP', configDir, exclusions)).toBe(false);
		expect(shouldSyncPath('Files/REPORT.ZIP/note.md', configDir, exclusions)).toBe(true);
		expect(shouldSyncPath('Files/EDIT.TMP', configDir, exclusions)).toBe(false);
	});
});
