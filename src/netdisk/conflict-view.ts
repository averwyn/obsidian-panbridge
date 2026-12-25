import type { ConflictState } from '../sync/conflict-record';

export interface ConflictView {
	states: ConflictState[];
	readOnly: boolean;
	source: 'cache' | 'remote';
	available: boolean;
}

interface ConflictViewSource {
	cached(): ConflictState[] | null;
	refresh(): Promise<ConflictState[] | null>;
}

export async function loadConflictView(
	syncing: boolean,
	source: ConflictViewSource,
): Promise<ConflictView> {
	const cached = source.cached();
	if (syncing) {
		return {
			states: cached ?? [],
			readOnly: true,
			source: 'cache',
			available: true,
		};
	}
	if (cached !== null) {
		return {
			states: cached,
			readOnly: false,
			source: 'cache',
			available: true,
		};
	}
	const refreshed = await source.refresh();
	return {
		states: refreshed ?? [],
		readOnly: false,
		source: 'remote',
		available: refreshed !== null,
	};
}
