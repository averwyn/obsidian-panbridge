import { App, Notice } from 'obsidian';
import type { TokenManager } from '../auth/token-manager';
import type { BaiduSyncSettings } from '../settings';
import {
	createDeletionEventId,
	getActiveDeletionEvents,
	getLatestDeletionEventByPath,
	makeDeletionEventPath,
	makeDeletionScope,
	serializeDeletionEvent,
	type DeletionEvent,
} from '../sync/deletion-event';
import { shouldSyncPath } from '../sync/path-policy';
import { bindSyncContext, normalizeRemoteRoot } from '../sync/sync-context';
import type { StagedLocalFile } from '../sync/sync-engine';
import type { DeletedFileRestoreRequest } from './deleted-file-restore-preparer';
import type { BaiduNetdiskClient } from './netdisk-client';
import { DeletionEventStore } from './deletion-event-store';

type PrepareDeletedFileRestore = (
	request: DeletedFileRestoreRequest,
) => Promise<StagedLocalFile>;

export class NetdiskDeletionController {
	constructor(
		private readonly app: App,
		private readonly client: BaiduNetdiskClient,
		private readonly tokenManager: TokenManager,
		private readonly getSettings: () => BaiduSyncSettings,
		private readonly saveSettings: () => Promise<void>,
		private readonly prepareRestore: PrepareDeletedFileRestore,
	) {}

	createEventStore(
		accessToken: string,
		remoteRoot: string,
		settings: BaiduSyncSettings,
	): DeletionEventStore {
		return new DeletionEventStore({
			remoteRoot,
			cache: settings.deletionEventCache,
			download: (fileId) => this.client.downloadFile(accessToken, fileId),
			append: async (path, bytes, md5) => {
				await this.client.ensureDirectory(accessToken, parentPath(path));
				return this.client.uploadFile(accessToken, path, bytes, [md5]);
			},
		});
	}

	prepareScope(remoteRoot: string, settings: BaiduSyncSettings): string {
		const deletionScope = bindSyncContext(settings, remoteRoot);
		if (settings.deletionScope !== deletionScope) {
			settings.deletionEventCache = {};
			settings.deletionEventCursor = {};
		}
		return deletionScope;
	}

	async listDeletedPaths(): Promise<string[] | null> {
		try {
			const { events, settings } = await this.readContext();
			const paths = this.filterDeletedPaths(events, settings);
			await this.saveSettings();
			return paths;
		} catch (error) {
			console.error('PanBridge deletion list failed', safeErrorName(error));
			new Notice('无法读取网盘中的删除记录。');
			return null;
		}
	}

	getCachedDeletedPaths(): string[] | null {
		const settings = this.getSettings();
		const remoteRoot = settings.remoteRoot.replace(/\/$/u, '');
		const scope = makeDeletionScope(settings.accountId, remoteRoot);
		if (settings.deletionScope !== scope || settings.lastSyncAt <= 0) return null;
		const events: DeletionEvent[] = [];
		for (const [path, entry] of Object.entries(settings.deletionEventCache)) {
			try {
				serializeDeletionEvent(entry.event);
				if (makeDeletionEventPath(entry.event.eventId) !== path) continue;
				events.push(entry.event);
			} catch {
				// Ignore malformed local cache entries. A future sync will replace them.
			}
		}
		return this.filterDeletedPaths(events, settings);
	}

	async restoreDeletedPath(path: string): Promise<boolean> {
		if (!shouldSyncPath(path, this.app.vault.configDir, this.getSettings().excludedPatterns)) {
			new Notice('该文件已排除，无法恢复。请先检查同步范围。');
			return false;
		}
		let prepared: StagedLocalFile | null = null;
		let restoreRecorded = false;
		try {
			const {
				accessToken,
				eventStore,
				events,
				files,
				remoteRoot,
				settings,
			} = await this.readContext();
			const latest = getLatestDeletionEventByPath(events).get(path);
			if (latest?.kind !== 'delete') {
				new Notice('该文件已经恢复，或删除记录已不存在。');
				return false;
			}
			if (this.app.vault.getAbstractFileByPath(path) !== null) {
				new Notice('该路径已有本地文件。请先重命名或另存本地修改，再恢复网盘正文。');
				return false;
			}
			const remoteFile = files.find((file) =>
				file.path === `${remoteRoot}/${path}`);
			if (!remoteFile) {
				new Notice('网盘中没有保留该文件的原始内容。');
				return false;
			}
			if (!Number.isSafeInteger(remoteFile.size) || remoteFile.size < 0) {
				throw new Error('The retained remote file has an invalid size.');
			}
			const expectedHash = remoteFile.md5 ?? latest.contentHash;
			prepared = await this.prepareRestore({
				accessToken,
				path,
				fileId: remoteFile.fileId,
				size: remoteFile.size,
				expectedHash,
			});
			if (
				prepared.size !== remoteFile.size ||
				prepared.hash !== expectedHash
			) {
				throw new Error('The retained remote file did not match its metadata.');
			}
			const createdAt = Date.now();
			const restored: DeletionEvent = {
				schemaVersion: 1,
				eventId: createDeletionEventId(
					settings.deviceId,
					createdAt,
				),
				kind: 'restore',
				path,
				contentHash: prepared.hash,
				revision: latest.revision + 1,
				deviceId: settings.deviceId,
				createdAt,
			};
			await eventStore.append(restored);
			restoreRecorded = true;
			await prepared.commit(path);
			settings.syncBaseline[path] = prepared.hash;
			settings.deletionEventCursor[path] = restored.revision;
			await this.saveSettings();
			new Notice(`已恢复 ${path}，仅下载了所选文件。`);
			return true;
		} catch (error) {
			try {
				await prepared?.discard();
			} catch {
				// Preserve the original restore failure.
			}
			console.error('PanBridge restore failed', safeErrorName(error));
			if (restoreRecorded) {
				try {
					await this.saveSettings();
				} catch {
					// The immutable remote restore event remains authoritative.
				}
				new Notice('恢复记录已写入，但本地文件创建失败；下次同步会重试。');
			} else {
				new Notice('恢复文件失败；网盘原文件没有被删除。');
			}
			return false;
		}
	}

	async recordRestoreEvent(path: string, contentHash: string): Promise<void> {
		const {
			eventStore,
			events,
			settings,
		} = await this.readContext();
		const latest = getLatestDeletionEventByPath(events).get(path);
		if (
			latest?.kind === 'restore' &&
			latest.contentHash === contentHash
		) {
			settings.deletionEventCursor[path] = latest.revision;
			await this.saveSettings();
			return;
		}
		if (latest?.kind !== 'delete') {
			throw new Error('The deletion is no longer active.');
		}
		const createdAt = Date.now();
		const restored: DeletionEvent = {
			schemaVersion: 1,
			eventId: createDeletionEventId(settings.deviceId, createdAt),
			kind: 'restore',
			path,
			contentHash,
			revision: latest.revision + 1,
			deviceId: settings.deviceId,
			createdAt,
		};
		await eventStore.append(restored);
		settings.deletionEventCursor[path] = restored.revision;
		await this.saveSettings();
	}

	private async readContext(): Promise<{
		accessToken: string;
		eventStore: DeletionEventStore;
		events: DeletionEvent[];
		files: Awaited<ReturnType<BaiduNetdiskClient['listFiles']>>;
		remoteRoot: string;
		settings: BaiduSyncSettings;
	}> {
		const settings = this.getSettings();
		if (!settings.accountId) throw new Error('Verify the Baidu account before recovery.');
		const remoteRoot = normalizeRemoteRoot(settings.remoteRoot);
		const accessToken = await this.tokenManager.getAccessToken();
		this.prepareScope(remoteRoot, settings);
		const files = await this.client.listFiles(accessToken, remoteRoot);
		const eventStore = this.createEventStore(
			accessToken,
			remoteRoot,
			settings,
		);
		const events = await eventStore.list(files);
		return { accessToken, eventStore, events, files, remoteRoot, settings };
	}

	private filterDeletedPaths(
		events: DeletionEvent[],
		settings: BaiduSyncSettings,
	): string[] {
		return getActiveDeletionEvents(events)
			.map((event) => event.path)
			.filter((path) =>
				this.app.vault.getAbstractFileByPath(path) === null &&
				shouldSyncPath(
					path,
					this.app.vault.configDir,
					settings.excludedPatterns,
				));
	}
}

function parentPath(path: string): string {
	const separator = path.lastIndexOf('/');
	return separator > 0 ? path.slice(0, separator) : '';
}

function safeErrorName(error: unknown): string {
	return error instanceof Error ? error.name : 'UnknownError';
}
