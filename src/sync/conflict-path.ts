export function makeConflictPath(path: string, deviceName: string, now: Date): string {
	const safeDevice = (deviceName.trim() || 'device')
		.replace(/[^a-zA-Z0-9_-]+/g, '-')
		.replace(/^-+|-+$/g, '') || 'device';
	const timestamp = now.toISOString().replace(/[-:]/g, '').replace('.000', '');
	const separator = path.lastIndexOf('/');
	const dot = path.lastIndexOf('.');
	const extensionAt = dot > separator ? dot : path.length;
	return `${path.slice(0, extensionAt)}.sync-conflict-${safeDevice}-${timestamp}${path.slice(extensionAt)}`;
}
