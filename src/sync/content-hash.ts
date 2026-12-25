import SparkMD5 from 'spark-md5';

export function md5ArrayBuffer(bytes: ArrayBuffer): string {
	return SparkMD5.ArrayBuffer.hash(bytes);
}

export function createMd5Accumulator(): {
	append(bytes: ArrayBuffer): void;
	end(): string;
} {
	const accumulator = new SparkMD5.ArrayBuffer();
	return {
		append: (bytes) => { accumulator.append(bytes); },
		end: () => accumulator.end(),
	};
}

export const BAIDU_UPLOAD_BLOCK_BYTES = 4 * 1024 * 1024;

export function md5Blocks(bytes: ArrayBuffer, blockSize = BAIDU_UPLOAD_BLOCK_BYTES): string[] {
	if (!Number.isInteger(blockSize) || blockSize <= 0) throw new Error('Block size must be positive.');
	const count = Math.max(1, Math.ceil(bytes.byteLength / blockSize));
	return Array.from({ length: count }, (_, index) =>
		md5ArrayBuffer(bytes.slice(index * blockSize, Math.min(bytes.byteLength, (index + 1) * blockSize))),
	);
}
