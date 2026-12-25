import { shouldSyncPath } from '../sync/path-policy';

export function buildLocalScope(
	files: { path: string }[], configDir: string, excludedPatterns: string[],
): { included: string[]; excluded: string[] } {
	const included: string[] = [];
	const excluded: string[] = [];
	for (const file of files) {
		(shouldSyncPath(file.path, configDir, excludedPatterns) ? included : excluded).push(file.path);
	}
	included.sort((a, b) => a.localeCompare(b));
	excluded.sort((a, b) => a.localeCompare(b));
	return { included, excluded };
}

export function filterLocalScope(paths: string[], query: string): string[] {
	const value = query.trim().toLocaleLowerCase();
	return value ? paths.filter((path) => path.toLocaleLowerCase().includes(value)) : paths;
}
