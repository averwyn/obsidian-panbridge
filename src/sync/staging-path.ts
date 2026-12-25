export function makeIndexedStagingPath(targetPath: string, timestamp: number, random: string): string {
	const name = targetPath.slice(targetPath.lastIndexOf('/') + 1);
	const dot = name.lastIndexOf('.');
	const extension = dot > 0 && dot < name.length - 1
		? name.slice(dot + 1).replace(/[^A-Za-z0-9]/gu, '').slice(0, 16)
		: 'bin';
	return `_baidu-sync-download-${timestamp}-${random}.${extension || 'bin'}`;
}
