import type { ConflictResolution, ConflictState } from './conflict-record';
import { isSafeDeletionIdentifier, type DeletionEvent } from './deletion-event';

export function readConflictResolutionCursor(value: unknown): Record<string, string> {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
	return Object.fromEntries(Object.entries(value).filter(([conflictId, eventId]) =>
		/^conflict-[0-9a-f]{64}$/u.test(conflictId) &&
		isSafeDeletionIdentifier(eventId)));
}

export function isConflictResolutionApplied(
	state: ConflictState,
	appliedResolutions: Record<string, string> | undefined,
	deletionEvent: DeletionEvent | undefined,
): boolean {
	if (state.status !== 'resolved' || !state.resolution) return false;
	const appliedId = appliedResolutions?.[state.manifest.conflictId];
	if (appliedId === state.resolution.eventId) {
		return true;
	}
	const applied = state.resolutions.find((resolution) => resolution.eventId === appliedId);
	if (applied && isEquivalentActiveResolution(state, applied, state.resolution)) {
		return true;
	}
	// An explicit restore starts a new file lifetime, including for devices
	// that were offline when an earlier accepted deletion was published.
	return state.resolution.canonicalHash === null &&
		deletionEvent?.kind === 'restore' &&
		deletionEvent.revision > (state.manifest.deletionRevision ?? 0);
}

function isEquivalentActiveResolution(
	state: ConflictState,
	applied: ConflictResolution,
	selected: ConflictResolution,
): boolean {
	const coversHeads = (resolution: ConflictResolution) => state.headHashes.every((hash) =>
		resolution.observedHeadHashes.includes(hash) || resolution.resultHashes.includes(hash));
	if (!coversHeads(applied) || state.resolutions.some((resolution) =>
		coversHeads(resolution) && resolution.supersedesEventIds?.includes(applied.eventId))) {
		return false;
	}
	// Equivalent concurrent choices are the same consumed outcome. A new
	// observed branch or an explicit successor decision must still be applied.
	return resolutionSignature(applied) === resolutionSignature(selected);
}

function resolutionSignature(resolution: ConflictResolution): string {
	return JSON.stringify([
		resolution.canonicalHash,
		[...resolution.resultHashes].sort(),
		resolution.alternatePath ?? null,
		[...resolution.observedHeadHashes].sort(),
		[...(resolution.supersedesEventIds ?? [])].sort(),
	]);
}
