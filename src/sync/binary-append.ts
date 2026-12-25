export class BinaryAppendUnavailableError extends Error {
	constructor() {
		super('Binary append is unavailable in this Obsidian runtime.');
		this.name = 'BinaryAppendUnavailableError';
	}
}

export class BinaryAppendError extends Error {
	readonly causeName: string;
	readonly causeMessage: string;

	constructor(readonly stage: 'append-vault' | 'append-adapter', cause: unknown) {
		super(`Binary append failed during ${stage}.`);
		this.name = 'BinaryAppendError';
		this.causeName = cause instanceof Error ? cause.name : 'UnknownError';
		this.causeMessage = cause instanceof Error ? sanitizeCauseMessage(cause.message) : '';
	}
}

export class StreamedDownloadProcessingError extends Error {
	readonly causeName: string;
	readonly causeMessage: string;

	constructor(readonly stage: 'normalize-chunk' | 'hash-chunk', cause: unknown) {
		super(`Streamed download processing failed during ${stage}.`);
		this.name = 'StreamedDownloadProcessingError';
		this.causeName = cause instanceof Error ? cause.name : 'UnknownError';
		this.causeMessage = cause instanceof Error ? sanitizeCauseMessage(cause.message) : '';
	}
}

function sanitizeCauseMessage(message: string): string {
	return message
		.replace(/access_token=[^&\s]+/giu, 'access_token=[redacted]')
		.replace(/\s+/gu, ' ')
		.trim()
		.slice(0, 120);
}

export async function appendBinaryWithFallback(
	primary: (() => Promise<void>) | undefined,
	fallback: (() => Promise<void>) | undefined,
): Promise<void> {
	if (primary) {
		await primary();
		return;
	}
	if (fallback) {
		await fallback();
		return;
	}
	throw new BinaryAppendUnavailableError();
}

export async function invokeBinaryAppendWithOptions<T>(
	append: (target: T, data: ArrayBuffer, options: Record<string, never>) => Promise<void>,
	target: T,
	data: ArrayBuffer,
): Promise<void> {
	await append(target, data, {});
}

export async function appendBinaryWithRuntimeFallback(
	vaultAppend: (() => Promise<void>) | undefined,
	adapterAppend: (() => Promise<void>) | undefined,
): Promise<void> {
	const operation = vaultAppend ?? adapterAppend;
	const stage = vaultAppend ? 'append-vault' : 'append-adapter';
	if (operation) {
		try {
			await operation();
			return;
		} catch (error) {
			throw new BinaryAppendError(stage, error);
		}
	}
	await appendBinaryWithFallback(undefined, undefined);
}
