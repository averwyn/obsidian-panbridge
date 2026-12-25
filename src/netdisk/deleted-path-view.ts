export interface DeletedPathView {
	paths: string[];
	readOnly: boolean;
	source: 'cache' | 'remote';
	available: boolean;
}

interface DeletedPathSource {
	cached(): string[] | null;
	refresh(): Promise<string[] | null>;
}

export async function loadDeletedPathView(
	syncing: boolean,
	source: DeletedPathSource,
): Promise<DeletedPathView> {
	const cached = source.cached();
	if (syncing) {
		return {
			paths: cached ?? [],
			readOnly: true,
			source: 'cache',
			available: true,
		};
	}
	if (cached !== null) {
		return {
			paths: cached,
			readOnly: false,
			source: 'cache',
			available: true,
		};
	}
	const refreshed = await source.refresh();
	return {
		paths: refreshed ?? [],
		readOnly: false,
		source: 'remote',
		available: refreshed !== null,
	};
}
