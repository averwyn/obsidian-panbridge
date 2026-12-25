export function shouldSyncPath(path: string, configDir: string, excludedPatterns: string[] = []): boolean {
	// Only accept the same relative, indexed paths on every device. In particular,
	// a remote hidden file must not be written into a different device's config.
	if (path.includes('\\') || path.includes(':') ||
		[...path].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return false;
	const normalizedConfigDir = configDir
		.replaceAll('\\', '/')
		.replace(/^\/+|\/+$/g, '')
		.toLowerCase();
	const pathLower = path.toLowerCase();
	const segments = path.split('/');
	const fileName = segments[segments.length - 1] ?? '';
	const isConfigPath =
		normalizedConfigDir.length > 0 &&
		(pathLower === normalizedConfigDir ||
			pathLower.startsWith(`${normalizedConfigDir}/`));

	if (
		segments.some((segment) => !segment || segment.startsWith('.') || segment.endsWith('.') || segment !== segment.trim()) ||
		isConfigPath ||
		excludedPatterns.some((pattern) => matchesExclusion(path, fileName, pattern))
	) {
		return false;
	}

	const lowerName = fileName.toLowerCase();
	return !(
		lowerName.endsWith('.tmp') ||
		lowerName.startsWith('_baidu-sync-download-') ||
		lowerName.includes('.sync-conflict-') ||
		lowerName.includes('.conflict-')
	);
}

function matchesExclusion(path: string, fileName: string, patternValue: string): boolean {
	const pattern = patternValue.trim().replaceAll('\\', '/').replace(/^\/+/, '');
	if (!pattern) return false;
	const candidate = pattern.includes('/') ? path : fileName;
	let source = '';
	for (let index = 0; index < pattern.length; index += 1) {
		const character = pattern.charAt(index);
		if (character === '*' && pattern[index + 1] === '*') {
			source += '.*';
			index += 1;
		} else if (character === '*') {
			source += '[^/]*';
		} else if (character === '?') {
			source += '[^/]';
		} else {
			source += character.replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&');
		}
	}
	return new RegExp(`^${source}$`, 'iu').test(candidate);
}
