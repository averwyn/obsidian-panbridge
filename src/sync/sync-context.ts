import type { BaiduSyncSettings } from '../settings';
import { makeDeletionScope } from './deletion-event';

export class SyncConfigurationError extends Error {
	constructor(message: string) { super(message); this.name = 'SyncConfigurationError'; }
}

export function normalizeRemoteRoot(value: string): string {
	const path = value.trim().replace(/\/+$/u, '');
	const segments = path.split('/');
	if (segments[0] !== '' || segments[1] !== 'apps' || segments.length < 4 ||
		segments.slice(2).some((part) => !part || part === '.' || part === '..' ||
			part.toLowerCase() === '.baidu-sync' || part !== part.trim()) ||
		path.includes('\\') || [...path].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {
		throw new SyncConfigurationError('请输入 /apps/应用名/仓库目录，不能包含空目录、反斜杠或 ..。');
	}
	return path;
}

export function buildRemoteRoot(appName: string, folder: string): string {
	if (!appName.trim() || appName.includes('/') || appName.includes('\\')) {
		throw new SyncConfigurationError('请输入百度开放平台中的应用名称，不要填写路径或 AppKey。');
	}
	if (!folder.trim() || folder.trim().startsWith('/')) {
		throw new SyncConfigurationError('请输入仓库子目录，例如 Notes，不要填写完整路径。');
	}
	return normalizeRemoteRoot(`/apps/${appName.trim()}/${folder.trim()}`);
}

/** Reset all state whose meaning depends on the destination, while retaining preferences. */
export function resetSyncContext(settings: BaiduSyncSettings): void {
	settings.syncScope = '';
	settings.syncBaseline = {};
	settings.localHashCache = {};
	settings.deletionScope = '';
	settings.confirmedDeletionScope = '';
	settings.deletionEventCache = {};
	settings.deletionEventCursor = {};
	settings.conflictScope = '';
	settings.conflictRecordCache = {};
	settings.conflictBlobCache = {};
	settings.conflictResolutionCursor = {};
	settings.lastSyncAt = 0;
	settings.lastSyncAttemptAt = 0;
	settings.lastSuccessfulSyncAt = 0;
	settings.lastSyncOutcome = 'never';
	settings.lastSyncSummary = '';
	settings.lastSyncDetails = [];
	settings.lastSyncErrors = [];
}

/** Legacy baselines are adopted only when existing scope records agree on the destination. */
export function bindSyncContext(settings: BaiduSyncSettings, remoteRoot = settings.remoteRoot): string {
	const scope = makeDeletionScope(settings.accountId, normalizeRemoteRoot(remoteRoot));
	if (settings.syncScope === scope) return scope;
	const legacyScopes = [settings.deletionScope, settings.conflictScope].filter(Boolean);
	const trustedLegacy = !settings.syncScope && legacyScopes.length > 0 && legacyScopes.every((old) => old === scope);
	if (!trustedLegacy) {
		const hadContext = Boolean(settings.syncScope || legacyScopes.length || Object.keys(settings.syncBaseline ?? {}).length);
		resetSyncContext(settings);
		if (hadContext) settings.autoSyncPaused = true;
	}
	settings.syncScope = scope;
	return scope;
}
