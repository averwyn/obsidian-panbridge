const MEBIBYTE = 1024 * 1024;

export function formatTransferProgress(path: string, transferred: number, total: number): string {
	const percent = total > 0 ? Math.min(100, Math.floor((transferred / total) * 100)) : 100;
	return `正在下载 ${path}：${(transferred / MEBIBYTE).toFixed(1)} / ${(total / MEBIBYTE).toFixed(1)} MiB（${percent}%）`;
}
