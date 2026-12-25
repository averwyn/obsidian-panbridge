import { App, Notice, normalizePath, Platform, TFile } from 'obsidian';
import {
	ACCESS_TOKEN_SECRET_ID,
	REFRESH_TOKEN_SECRET_ID,
} from '../auth/authorization-controller';
import { refreshAccessToken } from '../auth/oauth-client';
import { requestBaiduOAuthJson } from '../auth/obsidian-oauth-requester';
import { TokenManager } from '../auth/token-manager';
import type { BaiduSyncSettings } from '../settings';
import {
	appendBinaryWithRuntimeFallback,
	invokeBinaryAppendWithOptions,
	StreamedDownloadProcessingError,
} from '../sync/binary-append';
import { createMd5Accumulator, md5ArrayBuffer } from '../sync/content-hash';
import { createSyncUpload } from './sync-upload';
import { directions, type SyncReview } from '../sync/sync-review';
import {
	isSyncMetadataPath,
	type DeletionEvent,
} from '../sync/deletion-event';
import { makeConflictPath } from '../sync/conflict-path';
import { shouldSyncPath } from '../sync/path-policy';
import { matchesAuthorizedApp } from '../auth/app-binding';
import { SyncEngine, type StagedLocalFile } from '../sync/sync-engine';
import { LocalFileChangedError } from '../sync/sync-errors';
import { bindSyncContext, normalizeRemoteRoot, SyncConfigurationError } from '../sync/sync-context';
import { describeSyncResult } from '../sync/sync-result';
import { MAX_SYNC_FILE_BYTES } from '../sync/sync-planner';
import { SyncNotifier } from '../sync/sync-notifier';
import { makeIndexedStagingPath } from '../sync/staging-path';
import { commitStagedFile } from '../sync/staged-file-commit';
import { formatTransferProgress } from '../sync/transfer-progress';
import {
	formatDeletionScopeConfirmationZh,
	formatSyncDetailZh,
	formatSyncSummaryZh,
} from '../sync/sync-messages';
import { waitForValue } from '../sync/wait-for-value';
import type { ConflictAction } from '../ui/conflict-actions';
import {
	BaiduNetdiskClient,
	BaiduNetdiskError,
	BaiduTransferError,
} from './netdisk-client';
import {
	requestBaiduNetdiskBytes,
	requestBaiduNetdiskJson,
	requestBaiduNetdiskRange,
} from './obsidian-netdisk-requester';
import { withRetry } from './retry';
import {
	prepareDeletedFileRestore,
	type DeletedFileRestoreRequest,
} from './deleted-file-restore-preparer';
import { NetdiskDeletionController } from './netdisk-deletion-controller';
import {
	loadDeletedPathView,
	type DeletedPathView,
} from './deleted-path-view';
import {
	NetdiskConflictController,
} from './netdisk-conflict-controller';
import type { ConflictView } from './conflict-view';
import { getVaultFileHash, withExpectedVaultFile } from './vault-file-guard';

const TEST_FILE_NAME = '.baidu-sync-connection-test.txt';
const TEST_CONTENT = 'hello';
const TEST_CONTENT_MD5 = '5d41402abc4b2a76b9719d911017c592';
const MOBILE_DOWNLOAD_MAX_BYTES = 32 * 1024 * 1024;

export class NetdiskController {
	private readonly tokenManager: TokenManager;
	private readonly client = new BaiduNetdiskClient(
		(request) => withRetry(() => requestBaiduNetdiskJson(request)),
		(url) => withRetry(() => requestBaiduNetdiskBytes(url)),
		(url, start, end) => withRetry(() => requestBaiduNetdiskRange(url, start, end)),
	);
	private syncing = false;
	private readonly deletionController: NetdiskDeletionController;
	private readonly conflictController: NetdiskConflictController;
	private readonly syncNotifier: SyncNotifier;

	isSyncing(): boolean {
		return this.syncing;
	}

	dispose(): void {
		this.syncNotifier.stop();
	}

	constructor(
		private readonly app: App,
		private readonly getSettings: () => BaiduSyncSettings,
		private readonly saveSettings: () => Promise<void>,
		private readonly setSyncStatus: (status: string) => void = () => undefined,
		private readonly onLocalMutation?: (path: string, hash: string | null) => void,
	) {
		this.tokenManager = new TokenManager({
			storage: app.secretStorage,
			isAuthorizedApp: () => matchesAuthorizedApp(this.getSettings()),
			secretIds: {
				accessTokenId: ACCESS_TOKEN_SECRET_ID,
				refreshTokenId: REFRESH_TOKEN_SECRET_ID,
			},
			apiKey: () => this.getSettings().apiKey,
			clientSecretId: () => this.getSettings().clientSecretId,
			expiresAt: () => this.getSettings().tokenExpiresAt,
			refresh: (input) => refreshAccessToken(input, requestBaiduOAuthJson),
			saveTokenMetadata: async ({ expiresAt, scope }) => {
				const settings = this.getSettings();
				settings.tokenExpiresAt = expiresAt;
				settings.grantedScope = scope;
				await this.saveSettings();
			},
		});
		this.syncNotifier = new SyncNotifier(
			() => this.getSettings().showSyncNotices,
			(message, duration) => new Notice(message, duration),
		);
		this.deletionController = new NetdiskDeletionController(
			app,
			this.client,
			this.tokenManager,
			getSettings,
			saveSettings,
			(request) => this.prepareDeletedFileRestore(request),
		);
		this.conflictController = new NetdiskConflictController(
			this.client,
			this.tokenManager,
			getSettings,
			saveSettings,
			{
				snapshot: async (path) => {
					const file = this.app.vault.getAbstractFileByPath(path);
					if (file === null) return null;
					if (!(file instanceof TFile)) {
						throw new Error(
							'A local folder blocks the conflict file path.',
						);
					}
					const bytes = await this.app.vault.readBinary(file);
					return { bytes, hash: md5ArrayBuffer(bytes) };
				},
				write: (path, bytes, _hash, expectedHash) =>
					this.writeVaultFile(path, bytes, expectedHash),
				remove: (path, expectedHash) => this.removeVaultFile(path, expectedHash),
				exists: async (path) =>
					this.app.vault.getAbstractFileByPath(path) !== null,
			},
			(path, hash) =>
				this.deletionController.recordRestoreEvent(path, hash),
			() => this.syncing,
			(status) => this.updateSyncStatus(status),
			(path) => shouldSyncPath(path, this.app.vault.configDir, this.getSettings().excludedPatterns),
		);
	}

	async verifyConnection(): Promise<void> {
		if (this.syncing) {
			new Notice('百度网盘任务正在运行，请稍候再检查连接。');
			return;
		}
		this.syncing = true;
		let status = '正在检查连接并准备网盘同步目录…';
		try {
			this.setSyncStatus(status);
			const settings = this.getSettings();
			const root = normalizeRemoteRoot(settings.remoteRoot);
			const accessToken = await this.tokenManager.getAccessToken();
			const user = await this.client.getUserInfo(accessToken);
			if (settings.syncDirection === 'download-only') {
				if (!await this.client.directoryExists(accessToken, root)) {
					throw new SyncConfigurationError('仅下载不会创建目录，请先核对网盘路径或从其他设备上传。');
				}
			} else await this.client.ensureDirectory(accessToken, root);
			settings.accountName = user.displayName;
			settings.accountId = user.userId;
			bindSyncContext(settings);
			await this.saveSettings();
			status = settings.syncDirection === 'download-only'
				? '连接检查成功，可以预览同步。' : '连接检查成功，网盘同步目录已就绪。请继续“测试传输”。';
			new Notice(status);
		} catch (error) {
			console.error('PanBridge connection verification failed', safeError(error));
			status = error instanceof SyncConfigurationError ? error.message
				: '连接检查失败。请核对应用名称、网盘权限和账号授权后重试。';
			new Notice(status);
		} finally {
			this.syncing = false;
			this.setSyncStatus(status);
		}
	}

	async testTransfer(): Promise<void> {
		if (this.getSettings().syncDirection === 'download-only') {
			new Notice('仅下载模式不会写入网盘。请用“预览同步”检查目录。');
			return;
		}
		if (this.syncing) {
			new Notice('百度网盘任务正在运行，请稍候再测试传输。');
			return;
		}
		this.syncing = true;
		let status = '正在测试传输：上传并下载一个小型测试文件…';
		try {
			this.setSyncStatus(status);
			const settings = this.getSettings();
			const root = normalizeRemoteRoot(settings.remoteRoot);
			if (!settings.accountId) throw new SyncConfigurationError('请先检查连接，确认账号后再测试传输。');
			const accessToken = await this.tokenManager.getAccessToken();
			await this.client.ensureDirectory(accessToken, root);
			const path = `${root}/${TEST_FILE_NAME}`;
			const expected = new TextEncoder().encode(TEST_CONTENT);
			const uploaded = await this.client.uploadSmallFile(
				accessToken,
				path,
				expected.buffer,
				TEST_CONTENT_MD5,
			);
			const downloaded = new Uint8Array(
				await this.client.downloadFile(accessToken, uploaded.fileId),
			);
			if (!equalBytes(expected, downloaded)) {
				throw new Error('Downloaded test content did not match the upload.');
			}
			status = '传输测试通过，上传与下载内容一致。可选择“立即同步”开始同步。';
			new Notice(status);
		} catch (error) {
			console.error('PanBridge transfer test failed', safeError(error));
			status = error instanceof SyncConfigurationError ? error.message : error instanceof BaiduTransferError
				? `传输测试失败（百度错误码 ${error.errno}）。请先“检查连接”后重试。`
				: '传输测试失败。请先“检查连接”，再检查网络后重试。';
			new Notice(status);
		} finally {
			this.syncing = false;
			this.setSyncStatus(status);
		}
	}

	async listDeletedPaths(): Promise<DeletedPathView> {
		return loadDeletedPathView(this.syncing, {
			cached: () => this.deletionController.getCachedDeletedPaths(),
			refresh: async () => {
				this.setSyncStatus('正在读取网盘删除记录…');
				const loadingNotice = new Notice('正在读取网盘删除记录…', 5_000);
				try {
					const paths = await this.deletionController.listDeletedPaths();
					this.setSyncStatus(
						paths === null
							? '网盘删除记录读取失败。'
							: '网盘删除记录已读取。',
					);
					return paths;
				} finally {
					loadingNotice.hide();
				}
			},
		});
	}

	async restoreDeletedPath(path: string): Promise<boolean> {
		if (!this.canResolve()) return false;
		if (this.syncing) {
			new Notice('同步正在运行，请稍后再恢复文件。');
			return false;
		}
		this.syncing = true;
		this.updateSyncStatus(`正在恢复 ${path}…`);
		let status = `恢复未完成：${path}`;
		try {
			const restored = await this.deletionController.restoreDeletedPath(path);
			status = restored ? `恢复完成：${path}` : `恢复未完成：${path}`;
			return restored;
		} finally {
			this.syncing = false;
			this.updateSyncStatus(status);
		}
	}

	async listConflicts(): Promise<ConflictView> {
		return this.conflictController.listConflicts();
	}

	async resolveConflictAction(
		conflictId: string,
		action: ConflictAction,
	): Promise<boolean> {
		if (!this.canResolve()) return false;
		if (this.syncing) {
			new Notice('同步正在运行，请稍后再处理冲突。');
			return false;
		}
		this.syncing = true;
		this.updateSyncStatus('正在处理同步冲突…');
		let status = '同步冲突未处理。';
		try {
			const resolved = await this.conflictController.resolveAction(
				conflictId,
				action,
			);
			status = resolved ? '同步冲突已处理。' : '同步冲突未处理。';
			return resolved;
		} catch (error) {
			console.error(
				'PanBridge conflict resolution failed',
				safeError(error),
			);
			status = '同步冲突处理失败。';
			new Notice('无法处理该冲突；文件版本和网盘原文均已保留。');
			return false;
		} finally {
			this.syncing = false;
			this.updateSyncStatus(status);
		}
	}

	private canResolve(): boolean {
		if ((this.getSettings().syncDirection ?? 'two-way') === 'two-way') return true;
		new Notice('单向同步保留两端文件。请先切换到双向同步再处理冲突或恢复文件。');
		return false;
	}

	async previewSync(): Promise<SyncReview | undefined> {
		if (this.syncing) return;
		this.syncing = true;
		let status = '正在比较本地和网盘文件…';
		this.setSyncStatus(status);
		try {
			const current = this.getSettings();
			if (!current.accountId) throw new SyncConfigurationError('请先检查连接，再预览同步。');
			const root = normalizeRemoteRoot(current.remoteRoot);
			const token = await this.tokenManager.getAccessToken();
			// Metadata stores prune their caches while listing. Keep all such changes private to the preview.
			const settings = {
				...current, localHashCache: {}, syncBaseline: { ...current.syncBaseline },
				deletionEventCache: { ...current.deletionEventCache },
				deletionEventCursor: { ...current.deletionEventCursor },
				conflictRecordCache: { ...current.conflictRecordCache },
				conflictBlobCache: { ...current.conflictBlobCache },
				conflictResolutionCursor: { ...current.conflictResolutionCursor },
			};
			const { engine } = this.prepareEngine(settings, token, root, true);
			const plan = await engine.preview();
			status = `已预览 ${plan.changes.length} 个文件，未执行同步。`;
			return plan;
		} catch (error) {
			status = error instanceof SyncConfigurationError ? error.message :
				error instanceof LocalFileChangedError ? '扫描期间文件已变化，请重新预览。' :
					'无法预览，请检查网盘目录、网络和授权。未执行同步。';
			new Notice(status);
			return;
		} finally {
			this.syncing = false;
			this.setSyncStatus(status);
		}
	}

	private prepareEngine(settings: BaiduSyncSettings, accessToken: string, remoteRoot: string, deepScan: boolean) {
		const direction = settings.syncDirection ?? 'two-way';
		const patterns = [...(settings.excludedPatterns ?? [])];
		const deletionScope = this.deletionController.prepareScope(
			remoteRoot,
			settings,
		);

		const deletionScopeConfirmationPending =
			direction === 'two-way' && settings.deletePropagationEnabled &&
			settings.confirmedDeletionScope !== deletionScope;
		if (deletionScopeConfirmationPending) {
			this.updateSyncStatus(
				'正在确认传播删除范围；本次同步不会删除本地文件。',
			);
		}

		let remoteFilesPromise: ReturnType<BaiduNetdiskClient['listFiles']> | null = null;
		const getRemoteFiles = () => {
			if (!remoteFilesPromise) this.updateSyncStatus('正在读取百度网盘文件列表…');
			remoteFilesPromise ??= this.client.listFiles(accessToken, remoteRoot);
			return remoteFilesPromise;
		};
		const deletionEventStore = this.deletionController.createEventStore(
			accessToken,
			remoteRoot,
			settings,
		);
		const conflictRegistry = this.conflictController.createRegistry(
			accessToken,
			remoteRoot,
			deletionScope,
			getRemoteFiles,
			settings,
		);
		const upload = createSyncUpload(this.client, accessToken, remoteRoot, direction === 'two-way');
		if (deepScan) settings.localHashCache = {};
		const engine = new SyncEngine({
			direction,
			reviewContext: JSON.stringify([deletionScope, settings.deviceId, this.app.vault.configDir,
				patterns, settings.deletePropagationEnabled, settings.confirmedDeletionScope]),
			baseline: settings.syncBaseline,
			conflictResolutionCursor: settings.conflictResolutionCursor,
			deletionEventCursor: settings.deletionEventCursor,
			deletionPropagation: {
				enabled: direction === 'two-way' && settings.deletePropagationEnabled && !deletionScopeConfirmationPending,
				scopeConfirmationPending: deletionScopeConfirmationPending,
				deviceId: settings.deviceId,
			},
			maxDownloadBytes: Platform.isMobile ? MOBILE_DOWNLOAD_MAX_BYTES : undefined,
			conflictPath: (path) => makeConflictPath(path, settings.deviceName, new Date()),
			conflicts: conflictRegistry,
			local: {
				list: async () => {
					const entries = [];
					const seen = new Set<string>();
					for (const file of this.app.vault.getFiles()) {
						if (!shouldSyncPath(file.path, this.app.vault.configDir, patterns)) continue;
						seen.add(file.path);
						const { hash, size } = await getVaultFileHash(
							this.app.vault, file, settings.localHashCache,
						);
						entries.push({ path: file.path, hash, size });
					}
					for (const path of Object.keys(settings.localHashCache)) {
						if (!seen.has(path)) delete settings.localHashCache[path];
					}
					return entries;
				},
				read: async (path) => {
					const file = this.app.vault.getAbstractFileByPath(path);
					if (!(file instanceof TFile)) throw new Error('Local sync file is missing.');
					return this.app.vault.readBinary(file);
				},
				write: (path, bytes, expectedHash) =>
					this.writeVaultFile(path, bytes, expectedHash),
				remove: (path, expectedHash) => this.removeVaultFile(path, expectedHash),
				stageChunks: (chunks, targetPath, totalSize) =>
					this.stageVaultChunks(chunks, targetPath, totalSize),
			},
			remote: {
				list: async () => {
					return (await getRemoteFiles()).map((file) => ({
						path: file.path.slice(remoteRoot.length + 1),
						hash: file.md5,
						size: file.size,
						fileId: file.fileId,
					}))
						.filter((file) =>
							!isSyncMetadataPath(file.path) &&
							shouldSyncPath(
								file.path,
								this.app.vault.configDir,
								patterns,
							));
				},
				listDeletionEvents: async () =>
					(await deletionEventStore.list(await getRemoteFiles()))
						.filter((event) =>
							shouldSyncPath(
								event.path,
								this.app.vault.configDir,
								patterns,
							)),
				recordDeletionEvent: (event: DeletionEvent) =>
					withExpectedVaultFile(
						this.app.vault, settings.localHashCache, event.path, null,
						() => deletionEventStore.append(event),
					),
				upload: async (path, bytes, _hash, expected) => {
					this.updateSyncStatus(`正在上传 ${path}…`);
					await upload(path, bytes, expected);
				},
				download: (fileId) => {
					this.updateSyncStatus('正在下载文件…');
					return this.client.downloadFile(accessToken, fileId);
				},
				downloadChunks: (fileId, size) => this.client.downloadFileChunks(accessToken, fileId, size),
			},
		});
		return { engine, deletionScope, deletionScopeConfirmationPending };
	}

	async syncNow(review?: SyncReview): Promise<void> {
		if (this.syncing) {
			this.setSyncStatus('同步正在运行，请稍候。');
			this.syncNotifier.show('百度网盘同步正在运行，请稍候。');
			return;
		}
		this.syncing = true;
		this.setSyncStatus('正在扫描本地与远端文件…');
		this.syncNotifier.start('百度网盘同步已开始，请保持 Obsidian 运行。');
		let finalStatus = '同步失败；请查看最近同步详情。';
		let previousSuccessAt = this.getSettings().lastSuccessfulSyncAt;
		try {
			const settings = this.getSettings();
			if (!settings.accountId) throw new SyncConfigurationError('请先检查连接，确认当前百度账号后再同步。');
			const remoteRoot = normalizeRemoteRoot(settings.remoteRoot);
			const accessToken = await this.tokenManager.getAccessToken();
			const { engine, deletionScope, deletionScopeConfirmationPending } =
				this.prepareEngine(settings, accessToken, remoteRoot, Boolean(review));
			previousSuccessAt = settings.lastSuccessfulSyncAt;
			const summary = await engine.run(review);
			const result = describeSyncResult(summary);
			settings.lastSyncAt = Date.now();
			settings.lastSyncAttemptAt = settings.lastSyncAt;
			settings.lastSyncOutcome = result.outcome;
			if (result.outcome === 'success') settings.lastSuccessfulSyncAt = settings.lastSyncAt;
			settings.lastSyncErrors = summary.details.filter((detail) => detail.startsWith('failed ')).map(formatSyncDetailZh);
			settings.deletionScope = deletionScope;
			// A cached deletion list alone is never permission to apply it.
			const confirmed = deletionScopeConfirmationPending && summary.failed === 0;
			if (confirmed) settings.confirmedDeletionScope = deletionScope;
			const scopeConfirmation = deletionScopeConfirmationPending
				? confirmed ? formatDeletionScopeConfirmationZh(summary.pendingDeletes) : '同步有失败项，尚未确认传播删除范围。'
				: '';
			settings.lastSyncSummary = [
				settings.syncDirection && settings.syncDirection !== 'two-way' ? directions[settings.syncDirection] : '',
				formatSyncSummaryZh(summary),
				scopeConfirmation,
			].filter(Boolean).join(' ');
			settings.lastSyncDetails = [
				...(scopeConfirmation ? [scopeConfirmation] : []),
				...summary.details.map(formatSyncDetailZh),
			];
			try { await this.saveSettings(); }
			catch (error) {
				if (confirmed) settings.confirmedDeletionScope = '';
				throw error;
			}
			finalStatus = `${result.headline}。${settings.lastSyncSummary}`;
			this.syncNotifier.finish(`百度网盘：${result.headline}。${settings.lastSyncSummary}`, 8000);
		} catch (error) {
			console.error('PanBridge failed', safeError(error));
			const settings = this.getSettings();
			settings.lastSyncAttemptAt = Date.now();
			settings.lastSyncOutcome = 'failed';
			settings.lastSuccessfulSyncAt = previousSuccessAt;
			if (error instanceof SyncConfigurationError) finalStatus = error.message;
			if (error instanceof BaiduNetdiskError && error.errno === -9) {
				finalStatus = '找不到网盘目录，请在同步中心检查连接并核对路径。';
			}
			settings.lastSyncSummary = finalStatus;
			settings.lastSyncDetails = [error instanceof SyncConfigurationError ? error.message : error instanceof LocalFileChangedError
				? '扫描期间本地文件已变化；本次同步已停止，请重试。'
				: '同步已停止。请检查网络连接和授权状态后重试。'];
			settings.lastSyncErrors = [...settings.lastSyncDetails];
			try {
				await this.saveSettings();
			} catch (saveError) {
				console.error('PanBridge failure details could not be saved', safeError(saveError));
			}
			this.syncNotifier.finish(finalStatus);
		} finally {
			this.syncing = false;
			this.setSyncStatus(finalStatus);
		}
	}

	async readLocalHash(path: string): Promise<string | null> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (file === null) return null;
		if (!(file instanceof TFile)) throw new LocalFileChangedError();
		// A delivered edit event must not be dismissed using a cached metadata match.
		return (await getVaultFileHash(this.app.vault, file, {})).hash;
	}

	private async prepareDeletedFileRestore(
		request: DeletedFileRestoreRequest,
	): Promise<StagedLocalFile> {
		this.updateSyncStatus(`正在下载 ${request.path}…`);
		const maxDownloadBytes = Platform.isMobile
			? MOBILE_DOWNLOAD_MAX_BYTES
			: MAX_SYNC_FILE_BYTES;
		return prepareDeletedFileRestore(request, {
			maxDownloadBytes,
			download: (source) =>
				this.client.downloadFile(source.accessToken, source.fileId),
			stage: (source) => this.stageVaultChunks(
				this.client.downloadFileChunks(
					source.accessToken,
					source.fileId,
					source.size,
				),
				source.path,
				source.size,
				false,
			),
			create: (path, bytes) => this.createRestoredVaultFile(path, bytes),
		});
	}

	private async writeVaultFile(
		pathValue: string,
		bytes: ArrayBuffer,
		expectedHash?: string | null,
	): Promise<void> {
		const path = normalizePath(pathValue);
		const parent = parentPath(path);
		if (parent) await this.ensureVaultFolder(parent);
		await withExpectedVaultFile(
			this.app.vault, this.getSettings().localHashCache, path, expectedHash,
			async (existing) => {
				if (existing !== null) {
					await this.app.vault.modifyBinary(existing, bytes);
					return;
				}
				await this.app.vault.createBinary(path, bytes);
			},
		);
		this.onLocalMutation?.(path, md5ArrayBuffer(bytes));
	}

	private async removeVaultFile(path: string, expectedHash?: string | null): Promise<void> {
		await withExpectedVaultFile(
			this.app.vault, this.getSettings().localHashCache, path, expectedHash,
			async (file) => {
				if (file !== null) await this.app.fileManager.trashFile(file);
			},
		);
		this.onLocalMutation?.(path, null);
	}

	private async createRestoredVaultFile(
		pathValue: string,
		bytes: ArrayBuffer,
	): Promise<void> {
		const path = normalizePath(pathValue);
		const parent = parentPath(path);
		if (parent) await this.ensureVaultFolder(parent);
		if (this.app.vault.getAbstractFileByPath(path) !== null) {
			throw new Error('The restore target is no longer empty.');
		}
		delete this.getSettings().localHashCache[path];
		await this.app.vault.createBinary(path, bytes);
		this.onLocalMutation?.(path, md5ArrayBuffer(bytes));
	}

	private async stageVaultChunks(
		chunks: AsyncIterable<ArrayBuffer>,
		targetPath: string,
		totalSize: number,
		replaceExisting = true,
	) {
		const tempPath = makeIndexedStagingPath(
			targetPath,
			Date.now(),
			Math.random().toString(16).slice(2),
		);
		const created = await this.app.vault.createBinary(tempPath, new ArrayBuffer(0), {}) as TFile | null;
		let tempFile: TFile;
		try {
			tempFile = await waitForValue(
				created,
				() => {
					const indexed = this.app.vault.getAbstractFileByPath(tempPath);
					return indexed instanceof TFile ? indexed : null;
				},
				() => new Promise<void>((resolve) => window.setTimeout(resolve, 25)),
			);
		} catch (error) {
			try {
				await this.app.vault.adapter.remove(tempPath);
			} catch {
				// Preserve the indexing failure rather than replacing it with cleanup failure.
			}
			throw error;
		}
		const accumulator = createMd5Accumulator();
		let size = 0;
		let active = true;
		const initialProgress = formatTransferProgress(targetPath, 0, totalSize);
		this.updateSyncStatus(initialProgress);
		try {
			for await (const chunk of chunks) {
				let stableChunk: ArrayBuffer;
				try {
					stableChunk = chunk.slice(0);
				} catch (error) {
					throw new StreamedDownloadProcessingError('normalize-chunk', error);
				}
				const runtimeVault = this.app.vault as unknown as {
					appendBinary?: (file: TFile, data: ArrayBuffer, options: Record<string, never>) => Promise<void>;
				};
				const runtimeAdapter = this.app.vault.adapter as unknown as {
					appendBinary?: (path: string, data: ArrayBuffer, options: Record<string, never>) => Promise<void>;
				};
				await appendBinaryWithRuntimeFallback(
					typeof runtimeVault.appendBinary === 'function'
						? () => invokeBinaryAppendWithOptions(
							(file, data, options) => runtimeVault.appendBinary?.(file, data, options) ?? Promise.resolve(),
							tempFile,
							stableChunk,
						)
						: undefined,
					typeof runtimeAdapter.appendBinary === 'function'
						? () => invokeBinaryAppendWithOptions(
							(path, data, options) => runtimeAdapter.appendBinary?.(path, data, options) ?? Promise.resolve(),
							tempFile.path,
							stableChunk,
						)
						: undefined,
				);
				try {
					accumulator.append(stableChunk);
				} catch (error) {
					throw new StreamedDownloadProcessingError('hash-chunk', error);
				}
				size += stableChunk.byteLength;
				const progress = formatTransferProgress(targetPath, size, totalSize);
				this.updateSyncStatus(progress);
			}
		} catch (error) {
			await this.app.fileManager.trashFile(tempFile);
			throw error;
		}
		const hash = accumulator.end();
		return {
			hash,
			size,
			commit: async (pathValue: string, expectedHash?: string | null) => {
				if (!active) throw new Error('The staged download is no longer available.');
				const path = normalizePath(pathValue);
				const parent = parentPath(path);
				if (parent) await this.ensureVaultFolder(parent);
				const backupPath = makeIndexedStagingPath(
					path,
					Date.now(),
					`backup-${Math.random().toString(16).slice(2)}`,
				);
				try {
					await withExpectedVaultFile(
						this.app.vault, this.getSettings().localHashCache, path, expectedHash,
						(existing) => {
							if (!replaceExisting && existing !== null) {
								throw new Error('The restore target is no longer empty.');
							}
							return commitStagedFile({
								existing,
								staged: tempFile,
								targetPath: path,
								backupPath,
								rename: (file, destination) => this.app.vault.rename(file, destination),
								remove: (file) => this.app.fileManager.trashFile(file),
							});
						},
					);
				} catch (error) {
					try {
						await this.app.fileManager.trashFile(tempFile);
						active = false;
					} catch {
						// Keep discard available to retry cleanup; temporary files are excluded from sync.
					}
					throw error;
				}
				active = false;
				this.onLocalMutation?.(path, hash);
				// Rehash on the next scan: a user may have edited while commit awaited.
			},
			discard: async () => {
				if (!active) return;
				await this.app.fileManager.trashFile(tempFile);
				active = false;
			},
		};
	}

	private updateSyncStatus(status: string): void {
		this.setSyncStatus(status);
		this.syncNotifier.update(status);
	}

	private async ensureVaultFolder(path: string): Promise<void> {
		let current = '';
		for (const segment of path.split('/').filter(Boolean)) {
			current = current ? `${current}/${segment}` : segment;
			if (!this.app.vault.getAbstractFileByPath(current)) await this.app.vault.createFolder(current);
		}
	}
}

function parentPath(path: string): string {
	const separator = path.lastIndexOf('/');
	return separator > 0 ? path.slice(0, separator) : '';
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
	if (left.byteLength !== right.byteLength) return false;
	return left.every((value, index) => value === right[index]);
}

function safeError(error: unknown): string {
	if (error instanceof BaiduTransferError) return `${error.name} stage=${error.stage} errno=${error.errno}`;
	if (error instanceof BaiduNetdiskError) return `${error.name} errno=${error.errno}`;
	if (error instanceof Error) return error.name;
	return 'Unknown error';
}
