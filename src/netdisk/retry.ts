export interface RetryOptions {
	attempts?: number;
	baseDelayMs?: number;
	shouldRetry?: (error: unknown) => boolean;
	delay?: (milliseconds: number) => Promise<void>;
}

export async function withRetry<T>(operation: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
	const attempts = Math.max(1, Math.floor(options.attempts ?? 3));
	const shouldRetry = options.shouldRetry ?? (() => true);
	const delay = options.delay ?? ((milliseconds) => new Promise<void>((resolve) => {
		window.setTimeout(resolve, milliseconds);
	}));
	for (let attempt = 1; ; attempt += 1) {
		try {
			return await operation();
		} catch (error) {
			if (attempt >= attempts || !shouldRetry(error)) throw error;
			await delay((options.baseDelayMs ?? 750) * 2 ** (attempt - 1));
		}
	}
}
