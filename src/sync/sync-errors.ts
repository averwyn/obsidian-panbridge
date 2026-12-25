export class LocalFileChangedError extends Error {
	constructor() {
		super('The local file changed after it was scanned. Retry synchronization.');
		this.name = 'LocalFileChangedError';
	}
}

export class RemoteFileChangedError extends Error {
	constructor() {
		super('The remote file changed after it was scanned.');
		this.name = 'RemoteFileChangedError';
	}
}
