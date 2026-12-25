import {
	isSafeDeletionIdentifier,
	isSafeSyncVaultPath,
	SYNC_METADATA_ROOT,
} from './deletion-event';

export const CONFLICT_METADATA_ROOT = `${SYNC_METADATA_ROOT}/conflicts`;
export const CONFLICT_MANIFEST_ROOT = `${CONFLICT_METADATA_ROOT}/manifests`;
export const CONFLICT_HEAD_ROOT = `${CONFLICT_METADATA_ROOT}/heads`;
export const CONFLICT_RESOLUTION_ROOT = `${CONFLICT_METADATA_ROOT}/resolutions`;
export const CONFLICT_BLOB_ROOT = `${CONFLICT_METADATA_ROOT}/blobs/md5`;
export const MAX_CONFLICT_RECORD_BYTES = 32 * 1024;

export type ConflictKind =
	| 'content-content'
	| 'create-create'
	| 'delete-modify'
	| 'binary';

export type ConflictDecision =
	| 'keep-local'
	| 'keep-remote'
	| 'keep-both'
	| 'accept-delete'
	| 'restore-modification'
	| 'save-modification-as'
	| 'merged';

export interface ConflictManifest {
	schemaVersion: 1;
	conflictId: string;
	path: string;
	kind: ConflictKind;
	baseHash: string | null;
	initialHeadHashes: string[];
	deletionRevision?: number;
}

export interface ConflictHead {
	schemaVersion: 1;
	eventId: string;
	conflictId: string;
	contentHash: string;
	size: number;
	source: 'local' | 'remote' | 'resolution';
	deviceId: string;
	deviceName?: string;
	createdAt: number;
}

export interface ConflictResolution {
	schemaVersion: 1;
	eventId: string;
	conflictId: string;
	observedHeadHashes: string[];
	decision: ConflictDecision;
	resultHashes: string[];
	canonicalHash: string | null;
	alternatePath?: string;
	deviceId: string;
	createdAt: number;
	supersedesEventIds?: string[];
}

export interface ConflictState {
	manifest: ConflictManifest;
	heads: ConflictHead[];
	resolutions: ConflictResolution[];
	status: 'open' | 'resolved';
	headHashes: string[];
	resultHashes: string[];
	resolution: ConflictResolution | null;
}

export interface ConflictIdentity {
	scope: string;
	path: string;
	kind: ConflictKind;
	baseHash: string | null;
	headHashes: string[];
	deletionRevision?: number;
}

export function createConflictEventId(
	type: 'head' | 'resolve',
	deviceId: string,
	createdAt: number,
	random: () => number = Math.random,
): string {
	if (
		(type !== 'head' && type !== 'resolve') ||
		!isSafeDeletionIdentifier(deviceId) ||
		!Number.isSafeInteger(createdAt) ||
		createdAt < 0
	) {
		throw new Error('Invalid conflict event identity.');
	}
	const entropy = random()
		.toString(36)
		.slice(2, 12)
		.padEnd(10, '0');
	return `${type}-${createdAt.toString(36)}-${deviceId.slice(0, 48)}-${entropy}`;
}

export async function createConflictId(
	identity: ConflictIdentity,
): Promise<string> {
	if (
		typeof identity.scope !== 'string' ||
		identity.scope.length === 0 ||
		identity.scope.length > 2048 ||
		!isSafeSyncVaultPath(identity.path) ||
		!isConflictKind(identity.kind) ||
		!isNullableMd5(identity.baseHash)
	) {
		throw new Error('Invalid conflict identity.');
	}
	const headHashes = normalizeHashes(identity.headHashes);
	assertHeadCount(identity.kind, headHashes);
	const deletionRevision = identity.deletionRevision ?? null;
	if (
		identity.kind === 'delete-modify'
			? !isPositiveSafeInteger(deletionRevision)
			: deletionRevision !== null
	) {
		throw new Error('Invalid conflict identity.');
	}
	const encoded = new TextEncoder().encode(JSON.stringify([
		identity.scope,
		identity.path,
		identity.kind,
		identity.baseHash,
		headHashes,
		deletionRevision,
	]));
	const digest = await crypto.subtle.digest('SHA-256', encoded);
	const hex = [...new Uint8Array(digest)]
		.map((value) => value.toString(16).padStart(2, '0'))
		.join('');
	return `conflict-${hex}`;
}

export function serializeConflictManifest(
	manifest: ConflictManifest,
): string {
	assertConflictManifest(manifest);
	return JSON.stringify(manifest);
}

export function parseConflictManifest(json: string): ConflictManifest {
	const value = parseJson(json, 'manifest');
	assertConflictManifest(value);
	return value;
}

export function serializeConflictHead(head: ConflictHead): string {
	assertConflictHead(head);
	return JSON.stringify(head);
}

export function parseConflictHead(json: string): ConflictHead {
	const value = parseJson(json, 'head');
	assertConflictHead(value);
	return value;
}

export function serializeConflictResolution(
	resolution: ConflictResolution,
): string {
	assertConflictResolution(resolution);
	return JSON.stringify(resolution);
}

export function parseConflictResolution(json: string): ConflictResolution {
	const value = parseJson(json, 'resolution');
	assertConflictResolution(value);
	return value;
}

export function buildConflictStates(
	manifests: ConflictManifest[],
	heads: ConflictHead[],
	resolutions: ConflictResolution[],
): ConflictState[] {
	const headsByConflict = groupByConflict(heads);
	const resolutionsByConflict = groupByConflict(resolutions);
	const states: ConflictState[] = [];

	for (const manifest of manifests) {
		assertConflictManifest(manifest);
		const stateHeads = uniqueByEventId(
			headsByConflict.get(manifest.conflictId) ?? [],
		);
		const stateResolutions = uniqueByEventId(
			resolutionsByConflict.get(manifest.conflictId) ?? [],
		);
		const branchHashes = normalizeHashes([
			...manifest.initialHeadHashes,
			...stateHeads.map((head) => head.contentHash),
		]);
		const validResolutions = stateResolutions.filter((resolution) =>
			branchHashes.every((hash) =>
				resolution.observedHeadHashes.includes(hash) ||
				resolution.resultHashes.includes(hash)));
		const superseded = new Set(
			validResolutions.flatMap((resolution) =>
				resolution.supersedesEventIds ?? []),
		);
		const frontier = validResolutions.filter((resolution) =>
			!superseded.has(resolution.eventId));
		const signatures = new Set(
			frontier.map((resolution) =>
				JSON.stringify([
					resolution.resultHashes,
					resolution.canonicalHash,
					resolution.alternatePath ?? null,
				])),
		);
		const resolved = frontier.length > 0 && signatures.size === 1;
		const resultHashes = normalizeHashes(
			frontier.flatMap((resolution) => resolution.resultHashes),
		);
		const resolution = resolved
			? [...frontier].sort(compareRecordOrder).at(-1) ?? null
			: null;

		states.push({
			manifest,
			heads: stateHeads.sort(compareRecordOrder),
			resolutions: stateResolutions.sort(compareRecordOrder),
			status: resolved ? 'resolved' : 'open',
			headHashes: branchHashes,
			resultHashes,
			resolution,
		});
	}

	return states.sort((a, b) =>
		a.manifest.path.localeCompare(b.manifest.path) ||
		a.manifest.conflictId.localeCompare(b.manifest.conflictId));
}

export function makeConflictManifestPath(conflictId: string): string {
	assertConflictId(conflictId);
	return `${CONFLICT_MANIFEST_ROOT}/${conflictId}.json`;
}

export function makeConflictHeadPath(
	head: Pick<ConflictHead, 'conflictId' | 'contentHash' | 'eventId'>,
): string {
	assertConflictId(head.conflictId);
	assertMd5(head.contentHash);
	assertEventId(head.eventId);
	return `${CONFLICT_HEAD_ROOT}/${head.conflictId}/${head.contentHash}/${head.eventId}.json`;
}

export function makeConflictResolutionPath(
	resolution: Pick<ConflictResolution, 'conflictId' | 'eventId'>,
): string {
	assertConflictId(resolution.conflictId);
	assertEventId(resolution.eventId);
	return `${CONFLICT_RESOLUTION_ROOT}/${resolution.conflictId}/${resolution.eventId}.json`;
}

export function makeConflictBlobPath(contentHash: string): string {
	assertMd5(contentHash);
	return `${CONFLICT_BLOB_ROOT}/${contentHash.slice(0, 2)}/${contentHash}`;
}

export function readConflictBlobHash(path: string): string | null {
	const normalized = normalizeRelativePath(path);
	const relative = normalized.startsWith(`${CONFLICT_BLOB_ROOT}/`)
		? normalized.slice(CONFLICT_BLOB_ROOT.length + 1)
		: '';
	const segments = relative.split('/');
	const prefix = segments[0] ?? '';
	const hash = segments[1] ?? '';
	return (
		segments.length === 2 &&
		/^[0-9a-f]{2}$/u.test(prefix) &&
		isMd5(hash) &&
		hash.startsWith(prefix)
	)
		? hash
		: null;
}

export function isConflictManifestPath(path: string): boolean {
	const normalized = normalizeRelativePath(path);
	if (
		!normalized.startsWith(`${CONFLICT_MANIFEST_ROOT}/`) ||
		!normalized.endsWith('.json')
	) {
		return false;
	}
	return isConflictId(normalized.slice(CONFLICT_MANIFEST_ROOT.length + 1, -5));
}

export function isConflictHeadPath(path: string): boolean {
	const normalized = normalizeRelativePath(path);
	const relative = normalized.startsWith(`${CONFLICT_HEAD_ROOT}/`)
		? normalized.slice(CONFLICT_HEAD_ROOT.length + 1)
		: '';
	const segments = relative.split('/');
	return (
		segments.length === 3 &&
		isConflictId(segments[0] ?? '') &&
		isMd5(segments[1] ?? '') &&
		segments[2]?.endsWith('.json') === true &&
		isSafeDeletionIdentifier(segments[2].slice(0, -5))
	);
}

export function isConflictResolutionPath(path: string): boolean {
	const normalized = normalizeRelativePath(path);
	const relative = normalized.startsWith(`${CONFLICT_RESOLUTION_ROOT}/`)
		? normalized.slice(CONFLICT_RESOLUTION_ROOT.length + 1)
		: '';
	const segments = relative.split('/');
	return (
		segments.length === 2 &&
		isConflictId(segments[0] ?? '') &&
		segments[1]?.endsWith('.json') === true &&
		isSafeDeletionIdentifier(segments[1].slice(0, -5))
	);
}

function assertConflictManifest(
	value: unknown,
): asserts value is ConflictManifest {
	if (!isRecord(value)) throw new Error('Invalid conflict manifest.');
	if (
		value.schemaVersion !== 1 ||
		!isConflictId(value.conflictId) ||
		typeof value.path !== 'string' ||
		!isSafeSyncVaultPath(value.path) ||
		!isConflictKind(value.kind) ||
		!isNullableMd5(value.baseHash) ||
		!isNormalizedHashArray(value.initialHeadHashes)
	) {
		throw new Error('Invalid conflict manifest.');
	}
	try {
		assertHeadCount(value.kind, value.initialHeadHashes);
	} catch {
		throw new Error('Invalid conflict manifest.');
	}
	if (
		value.kind === 'delete-modify'
			? !isPositiveSafeInteger(value.deletionRevision)
			: value.deletionRevision !== undefined
	) {
		throw new Error('Invalid conflict manifest.');
	}
}

function assertConflictHead(value: unknown): asserts value is ConflictHead {
	if (
		!isRecord(value) ||
		value.schemaVersion !== 1 ||
		!isSafeDeletionIdentifier(value.eventId) ||
		!isConflictId(value.conflictId) ||
		!isMd5(value.contentHash) ||
		!Number.isSafeInteger(value.size) ||
		(value.size as number) < 0 ||
		(value.source !== 'local' &&
			value.source !== 'remote' &&
			value.source !== 'resolution') ||
		!isSafeDeletionIdentifier(value.deviceId) ||
		(value.deviceName !== undefined &&
			!isSafeDeviceName(value.deviceName)) ||
		!Number.isSafeInteger(value.createdAt) ||
		(value.createdAt as number) < 0
	) {
		throw new Error('Invalid conflict head.');
	}
}

function assertConflictResolution(
	value: unknown,
): asserts value is ConflictResolution {
	if (
		!isRecord(value) ||
		value.schemaVersion !== 1 ||
		!isSafeDeletionIdentifier(value.eventId) ||
		!isConflictId(value.conflictId) ||
		!isNormalizedHashArray(value.observedHeadHashes) ||
		value.observedHeadHashes.length === 0 ||
		!isConflictDecision(value.decision) ||
		!isNormalizedHashArray(value.resultHashes) ||
		!isNullableMd5(value.canonicalHash) ||
		!isSafeDeletionIdentifier(value.deviceId) ||
		!Number.isSafeInteger(value.createdAt) ||
		(value.createdAt as number) < 0 ||
		(value.supersedesEventIds !== undefined &&
			!isNormalizedIdentifierArray(value.supersedesEventIds))
	) {
		throw new Error('Invalid conflict resolution.');
	}
	const expectedResults = value.decision === 'accept-delete'
		? 0
		: value.decision === 'keep-both'
			? 2
			: 1;
	if (value.resultHashes.length !== expectedResults) {
		throw new Error('Invalid conflict resolution.');
	}
	if (value.decision === 'accept-delete') {
		if (value.canonicalHash !== null || value.alternatePath !== undefined) {
			throw new Error('Invalid conflict resolution.');
		}
	} else if (value.decision === 'keep-both') {
		if (
			value.canonicalHash === null ||
			!value.resultHashes.includes(value.canonicalHash) ||
			typeof value.alternatePath !== 'string' ||
			!isSafeSyncVaultPath(value.alternatePath)
		) {
			throw new Error('Invalid conflict resolution.');
		}
	} else if (value.decision === 'save-modification-as') {
		if (
			value.canonicalHash !== null ||
			typeof value.alternatePath !== 'string' ||
			!isSafeSyncVaultPath(value.alternatePath)
		) {
			throw new Error('Invalid conflict resolution.');
		}
	} else if (
		value.canonicalHash !== value.resultHashes[0] ||
		value.alternatePath !== undefined
	) {
		throw new Error('Invalid conflict resolution.');
	}
}

function parseJson(json: string, type: string): unknown {
	try {
		return JSON.parse(json);
	} catch {
		throw new Error(`Invalid conflict ${type} JSON.`);
	}
}

function assertHeadCount(kind: ConflictKind, hashes: string[]): void {
	const minimum = kind === 'delete-modify' ? 1 : 2;
	if (hashes.length < minimum || hashes.length > 64) {
		throw new Error('Invalid conflict head hashes.');
	}
}

function normalizeHashes(hashes: string[]): string[] {
	if (!Array.isArray(hashes) || hashes.some((hash) => !isMd5(hash))) {
		throw new Error('Invalid conflict content hashes.');
	}
	return [...new Set(hashes)].sort((a, b) => a.localeCompare(b));
}

function isNormalizedHashArray(value: unknown): value is string[] {
	if (!Array.isArray(value) || value.some((hash) => !isMd5(hash))) {
		return false;
	}
	return (
		new Set(value).size === value.length &&
		value.every((hash, index) => index === 0 || value[index - 1]! < hash)
	);
}

function isNormalizedIdentifierArray(value: unknown): value is string[] {
	if (
		!Array.isArray(value) ||
		value.some((identifier) => !isSafeDeletionIdentifier(identifier))
	) {
		return false;
	}
	return (
		new Set(value).size === value.length &&
		value.every((identifier, index) =>
			index === 0 || value[index - 1]! < identifier)
	);
}

function groupByConflict<
	T extends { conflictId: string },
>(records: T[]): Map<string, T[]> {
	const grouped = new Map<string, T[]>();
	for (const record of records) {
		const current = grouped.get(record.conflictId) ?? [];
		current.push(record);
		grouped.set(record.conflictId, current);
	}
	return grouped;
}

function uniqueByEventId<
	T extends { eventId: string },
>(records: T[]): T[] {
	return [...new Map(records.map((record) => [record.eventId, record])).values()];
}

function compareRecordOrder(
	a: { createdAt: number; eventId: string },
	b: { createdAt: number; eventId: string },
): number {
	return a.createdAt - b.createdAt || a.eventId.localeCompare(b.eventId);
}

function assertConflictId(value: string): void {
	if (!isConflictId(value)) throw new Error('Invalid conflict ID.');
}

function assertEventId(value: string): void {
	if (!isSafeDeletionIdentifier(value)) {
		throw new Error('Invalid conflict event ID.');
	}
}

function assertMd5(value: string): void {
	if (!isMd5(value)) throw new Error('Invalid conflict content hash.');
}

function isConflictId(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		/^conflict-[0-9a-f]{64}$/u.test(value)
	);
}

function isMd5(value: unknown): value is string {
	return typeof value === 'string' && /^[0-9a-f]{32}$/u.test(value);
}

function isNullableMd5(value: unknown): value is string | null {
	return value === null || isMd5(value);
}

function isConflictKind(value: unknown): value is ConflictKind {
	return (
		value === 'content-content' ||
		value === 'create-create' ||
		value === 'delete-modify' ||
		value === 'binary'
	);
}

function isConflictDecision(value: unknown): value is ConflictDecision {
	return (
		value === 'keep-local' ||
		value === 'keep-remote' ||
		value === 'keep-both' ||
		value === 'accept-delete' ||
		value === 'restore-modification' ||
		value === 'save-modification-as' ||
		value === 'merged'
	);
}

function isPositiveSafeInteger(value: unknown): value is number {
	return Number.isSafeInteger(value) && (value as number) >= 1;
}

function isSafeDeviceName(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		value.length > 0 &&
		value.length <= 64 &&
		value === value.trim() &&
		![...value].some((character) => {
			const codePoint = character.codePointAt(0);
			return codePoint !== undefined &&
				(codePoint <= 31 || codePoint === 127);
		})
	);
}

function normalizeRelativePath(path: string): string {
	return path.replaceAll('\\', '/').replace(/^\/+/u, '');
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
