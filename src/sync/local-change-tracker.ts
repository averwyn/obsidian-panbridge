/** Keep edits received during a task, including edits concurrent with the plugin's own writes. */
export class LocalChangeTracker {
	private readonly changes = new Map<string, number>();
	private readonly ownWrites = new Map<string, string | null>();
	private revision = 0;
	private generation = 0;

	get pending(): boolean { return this.changes.size > 0; }
	changed(path: string): void { this.changes.set(path, ++this.revision); }
	written(path: string, hash: string | null): void { this.ownWrites.set(path, hash); }
	clear(): void {
		this.generation++;
		this.changes.clear();
		this.ownWrites.clear();
	}

	async consume(readHash: (path: string) => Promise<string | null>): Promise<boolean> {
		const generation = this.generation;
		let external = false;
		for (const [path, revision] of [...this.changes]) {
			if (!this.ownWrites.has(path)) external = true;
			else {
				try {
					if (await readHash(path) !== this.ownWrites.get(path)) external = true;
				} catch { external = true; }
			}
			if (generation !== this.generation) return false;
			// An event arriving during the read belongs to the next check.
			if (this.changes.get(path) === revision) this.changes.delete(path);
		}
		return external;
	}
}
