export async function commitStagedFile<T>(options: {
	existing: T | null;
	staged: T;
	targetPath: string;
	backupPath: string;
	rename(this: void, file: T, path: string): Promise<void>;
	remove(this: void, file: T): Promise<void>;
}): Promise<void> {
	const { existing, staged, targetPath, backupPath, rename, remove } = options;
	if (existing === null) {
		await rename(staged, targetPath);
		return;
	}
	await rename(existing, backupPath);
	try {
		await rename(staged, targetPath);
	} catch (error) {
		try {
			await rename(existing, targetPath);
		} catch {
			// Preserve the original commit failure; the excluded backup remains recoverable.
		}
		throw error;
	}
	try {
		await remove(existing);
	} catch {
		// A failed cleanup leaves an excluded backup instead of failing a successful commit.
	}
}
