import { describe, expect, it } from 'vitest';
import { buildLocalScope, filterLocalScope } from '../src/ui/sync-scope-model';

describe('local scope preview', () => {
	it('shows the exact exclusions used by the sync engine', () => {
		const scope = buildLocalScope([
			{ path: 'notes/a.md' }, { path: '.custom-config/data.json' },
			{ path: 'private/a.md' }, { path: 'notes/old.conflict-copy.md' },
		], '.custom-config', ['private/**']);
		expect(scope.included).toEqual(['notes/a.md']);
		expect(scope.excluded).toHaveLength(3);
	});
	it('filters by path without interpreting user input as a regex', () => {
		expect(filterLocalScope(['a/[note].md', 'a/book.md'], '[NOTE]')).toEqual(['a/[note].md']);
	});
});
