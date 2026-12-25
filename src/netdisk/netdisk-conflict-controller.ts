import { Notice } from 'obsidian';
import type { TokenManager } from '../auth/token-manager';
import type { BaiduSyncSettings } from '../settings';
import { normalizeRemoteRoot } from '../sync/sync-context';
import { shouldSyncPath } from '../sync/path-policy';
import {
	createConflictEventId,
	type ConflictState,
} from '../sync/conflict-record';
import {
	ConflictRegistry,
	type ConflictRepository,
} from '../sync/conflict-registry';
import {
	ConflictResolver,
	makeConflictAlternatePath,
	type ConflictResolverLocalPort,
	type ResolveConflictRequest,
} from '../sync/conflict-resolver';
import { md5ArrayBuffer, md5Blocks } from '../sync/content-hash';
import { makeDeletionScope } from '../sync/deletion-event';
import type { ConflictAction } from '../ui/conflict-actions';
import { ConflictRecordStore } from './conflict-record-store';
import {
	loadConflictView,
	type ConflictView,
} from './conflict-view';
import type {
	BaiduNetdiskClient,
	RemoteNetdiskFile,
} from './netdisk-client';

export type NetdiskConflictLocalPort = ConflictResolverLocalPort;

type GetRemoteFiles = () => Promise<RemoteNetdiskFile[]>;

export class NetdiskConflictController {
	constructor(
		private readonly client: BaiduNetdiskClient,
		private readonly tokenManager: TokenManager,
		private readonly getSettings: () => BaiduSyncSettings,
		private readonly saveSettings: () => Promise<void>,
		private readonly local: NetdiskConflictLocalPort,
		private readonly recordRestore: (
			path: string,
			hash: string,
		) => Promise<void>,
		private readonly isSyncing: () => boolean,
		private readonly setStatus: (status: string) => void =
			() => undefined,
		private readonly includesPath: (path: string) => boolean =
			(path) => shouldSyncPath(path, '', this.getSettings().excludedPatterns),
	) {}

	private inScope(states: ConflictState[]): ConflictState[] {
		return states.filter((state) => this.includesPath(state.manifest.path));
	}

	async listConflicts(): Promise<ConflictView> {
		return loadConflictView(this.isSyncing(), {
			cached: () => this.getCachedStates(),
			refresh: () => this.refreshStates(),
		});
	}

	createRegistry(
		accessToken: string,
		remoteRoot: string,
		scope: string,
		getRemoteFiles: GetRemoteFiles,
		settings = this.getSettings(),
	): ConflictRegistry {
		this.prepareScope(settings, scope);
		const store = this.createStore(
			accessToken,
			remoteRoot,
			settings,
		);
		const repository: ConflictRepository = {
			list: async () => this.inScope(await store.list(await getRemoteFiles())),
			putBlob: (hash, bytes) => store.putBlob(hash, bytes),
			appendManifest: (manifest) =>
				store.appendManifest(manifest),
			appendHead: (head) => store.appendHead(head),
		};
		return new ConflictRegistry(repository, {
			scope,
			deviceId: settings.deviceId,
			...(settings.deviceName
				? { deviceName: settings.deviceName }
				: {}),
			eventId: () => createConflictEventId(
				'head',
				settings.deviceId,
				Date.now(),
			),
		});
	}

	async resolveAction(
		conflictId: string,
		action: ConflictAction,
	): Promise<boolean> {
		const settings = this.getSettings();
		if (!settings.accountId) return false;
		const remoteRoot = normalizeRemoteRoot(settings.remoteRoot);
		const accessToken = await this.tokenManager.getAccessToken();
		const scope = makeDeletionScope(settings.accountId, remoteRoot);
		this.prepareScope(settings, scope);
		const store = this.createStore(accessToken, remoteRoot);
		const listRemote = () =>
			this.client.listFiles(accessToken, remoteRoot);
		const repository = {
			list: async () => this.inScope(await store.list(await listRemote())),
			downloadBlob: (hash: string) => store.downloadBlob(hash),
			putBlob: (hash: string, bytes: ArrayBuffer) =>
				store.putBlob(hash, bytes),
			appendResolution: (resolution: Parameters<
				typeof store.appendResolution
			>[0]) => store.appendResolution(resolution),
		};
		const state = (await repository.list()).find((entry) =>
			entry.manifest.conflictId === conflictId);
		if (!state || state.status !== 'open') {
			new Notice('该冲突已经解决，或记录已不存在。');
			return false;
		}
		const request = await this.makeRequest(
			state,
			action,
			listRemote,
		);
		const resolver = new ConflictResolver(
			repository,
			this.local,
			{
				snapshot: async (path) => {
					const file = await this.findRemoteFile(
						path,
						remoteRoot,
						listRemote,
					);
					if (!file) return null;
					if (file.md5) return { hash: file.md5 };
					const bytes = await this.client.downloadFile(
						accessToken,
						file.fileId,
					);
					return { hash: md5ArrayBuffer(bytes) };
				},
				upload: async (path, bytes) => {
					this.setStatus(`正在发布冲突结果 ${path}…`);
					const absolutePath = `${remoteRoot}/${path}`;
					await this.client.ensureDirectory(
						accessToken,
						parentPath(absolutePath),
					);
					await this.client.uploadFile(
						accessToken,
						absolutePath,
						bytes,
						md5Blocks(bytes),
					);
				},
				exists: async (path) =>
					(await this.findRemoteFile(
						path,
						remoteRoot,
						listRemote,
					)) !== null,
			},
			{
				deviceId: settings.deviceId,
				eventId: () => createConflictEventId(
					'resolve',
					settings.deviceId,
					Date.now(),
				),
				recordRestore: this.recordRestore,
			},
		);
		const resolution = await resolver.resolve(request);
		const path = state.manifest.path;
		if (resolution.canonicalHash) {
			settings.syncBaseline[path] = resolution.canonicalHash;
		} else {
			delete settings.syncBaseline[path];
		}
		if (resolution.alternatePath) {
			const alternateHash = resolution.resultHashes.find((hash) =>
				hash !== resolution.canonicalHash);
			if (alternateHash) {
				settings.syncBaseline[resolution.alternatePath] =
					alternateHash;
			}
		}
		settings.conflictScope = scope;
		settings.conflictResolutionCursor[conflictId] = resolution.eventId;
		await this.saveSettings();
		new Notice(`已处理冲突：${path}`);
		return true;
	}

	private getCachedStates(): ConflictState[] | null {
		const settings = this.getSettings();
		const remoteRoot = settings.remoteRoot.replace(/\/+$/u, '');
		const scope = makeDeletionScope(settings.accountId, remoteRoot);
		if (settings.conflictScope !== scope) {
			this.prepareScope(settings, scope);
			return null;
		}
		if (settings.lastSyncAt <= 0) return null;
		return this.inScope(this.createStore('', remoteRoot).getCachedStates());
	}

	private async refreshStates(): Promise<ConflictState[] | null> {
		try {
			this.setStatus('正在读取网盘冲突记录…');
			const settings = this.getSettings();
			if (!settings.accountId) return null;
			const remoteRoot = normalizeRemoteRoot(settings.remoteRoot);
			const accessToken = await this.tokenManager.getAccessToken();
			const scope = makeDeletionScope(settings.accountId, remoteRoot);
			this.prepareScope(settings, scope);
			const files = await this.client.listFiles(
				accessToken,
				remoteRoot,
			);
			const states = await this.createStore(
				accessToken,
				remoteRoot,
			).list(files);
			settings.conflictScope = scope;
			await this.saveSettings();
			this.setStatus('网盘冲突记录已读取。');
			return this.inScope(states);
		} catch (error) {
			console.error(
				'PanBridge conflict list failed',
				error instanceof Error ? error.name : 'UnknownError',
			);
			this.setStatus('网盘冲突记录读取失败。');
			new Notice('无法读取网盘中的冲突记录。');
			return null;
		}
	}

	private createStore(
		accessToken: string,
		remoteRoot: string,
		settings = this.getSettings(),
	): ConflictRecordStore {
		return new ConflictRecordStore({
			remoteRoot,
			recordCache: settings.conflictRecordCache,
			blobCache: settings.conflictBlobCache,
			download: (fileId) =>
				this.client.downloadFile(accessToken, fileId),
			append: async (path, bytes) => {
				this.setStatus('正在保存冲突记录…');
				await this.client.ensureDirectory(
					accessToken,
					parentPath(path),
				);
				return this.client.uploadFile(
					accessToken,
					path,
					bytes,
					md5Blocks(bytes),
				);
			},
		});
	}

	private prepareScope(
		settings: BaiduSyncSettings,
		scope: string,
	): void {
		if (settings.conflictScope === scope) return;
		settings.conflictRecordCache = {};
		settings.conflictBlobCache = {};
		settings.conflictResolutionCursor = {};
		settings.conflictScope = scope;
	}

	private async makeRequest(
		state: ConflictState,
		action: ConflictAction,
		listRemote: GetRemoteFiles,
	): Promise<ResolveConflictRequest> {
		const conflictId = state.manifest.conflictId;
		switch (action.kind) {
			case 'accept-delete':
				return { conflictId, decision: 'accept-delete' };
			case 'restore-version':
				return {
					conflictId,
					decision: 'restore-modification',
					selectedHash: action.selectedHash,
				};
			case 'use-version':
				return {
					conflictId,
					decision: action.decision,
					selectedHash: action.selectedHash,
				};
			case 'use-current-as-merged': {
				const current = await this.local.snapshot(
					state.manifest.path,
				);
				if (!current) {
					throw new Error('The current local file is missing.');
				}
				return {
					conflictId,
					decision: 'merged',
					mergedBytes: current.bytes,
				};
			}
			case 'keep-both':
				return {
					conflictId,
					decision: 'keep-both',
					selectedHash: action.selectedHash,
					alternateHash: action.alternateHash,
					alternatePath: await this.allocateAlternatePath(
						state.manifest.path,
						action.alternateHash,
						listRemote,
					),
				};
			case 'save-version-as':
				return {
					conflictId,
					decision: 'save-modification-as',
					selectedHash: action.selectedHash,
					alternatePath: await this.allocateAlternatePath(
						state.manifest.path,
						action.selectedHash,
						listRemote,
					),
				};
		}
	}

	private allocateAlternatePath(
		path: string,
		hash: string,
		listRemote: GetRemoteFiles,
	): Promise<string> {
		const settings = this.getSettings();
		const remoteRoot = settings.remoteRoot.replace(/\/+$/u, '');
		return makeConflictAlternatePath(path, hash, async (candidate) => {
			if (!this.includesPath(candidate)) throw new Error('Alternate path is excluded from sync.');
			let localOccupied = false;
			if (await this.local.exists(candidate)) {
				try {
					const snapshot = await this.local.snapshot(candidate);
					localOccupied = snapshot?.hash !== hash;
				} catch {
					localOccupied = true;
				}
			}
			const remote = await this.findRemoteFile(
				candidate,
				remoteRoot,
				listRemote,
			);
			const remoteOccupied =
				remote !== null && remote.md5 !== hash;
			return localOccupied || remoteOccupied;
		});
	}

	private async findRemoteFile(
		path: string,
		remoteRoot: string,
		listRemote: GetRemoteFiles,
	): Promise<RemoteNetdiskFile | null> {
		const absolutePath = `${remoteRoot}/${path}`;
		return (await listRemote()).find((file) =>
			file.path === absolutePath) ?? null;
	}
}

function parentPath(path: string): string {
	const separator = path.lastIndexOf('/');
	return separator > 0 ? path.slice(0, separator) : '';
}
