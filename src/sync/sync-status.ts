export class SyncStatus {
	private value: string;
	private readonly listeners = new Set<(value: string) => void>();

	constructor(initialValue = '空闲，等待同步。') {
		this.value = initialValue;
	}

	get current(): string {
		return this.value;
	}

	set(value: string): void {
		this.value = value;
		for (const listener of this.listeners) listener(value);
	}

	subscribe(listener: (value: string) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
}
