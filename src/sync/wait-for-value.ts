export async function waitForValue<T>(
	initial: T | null,
	lookup: () => T | null,
	wait: () => Promise<void>,
	maxAttempts = 80,
): Promise<T> {
	if (initial !== null) return initial;
	for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
		await wait();
		const value = lookup();
		if (value !== null) return value;
	}
	throw new Error('Created vault file was not indexed in time.');
}
