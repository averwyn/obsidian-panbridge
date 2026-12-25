import type {
	ConflictBlobCache,
	ConflictRecordCache,
} from './netdisk/conflict-record-store';
import type { DeletionEventCache } from './netdisk/deletion-event-store';
import type { LocalHashCache } from './sync/local-hash-cache';
import type { SyncDirection } from './sync/sync-review';

export interface BaiduSyncSettings {
	apiKey: string;
	clientSecretId: string;
	authorizedApiKey: string;
	authorizedSecretId: string;
	deviceId: string;
	deviceName: string;
	grantedScope: string;
	remoteRoot: string;
	tokenExpiresAt: number;
	accountName: string;
	accountId: string;
	syncBaseline: Record<string, string>;
	syncDirection: SyncDirection;
	syncScope: string;
	deletionScope: string;
	deletionEventCache: DeletionEventCache;
	deletionEventCursor: Record<string, number>;
	conflictScope: string;
	conflictResolutionCursor: Record<string, string>;
	conflictRecordCache: ConflictRecordCache;
	conflictBlobCache: ConflictBlobCache;
	localHashCache: LocalHashCache;
	lastSyncAt: number;
	lastSyncAttemptAt: number;
	lastSuccessfulSyncAt: number;
	lastSyncOutcome: 'never' | 'success' | 'partial' | 'failed';
	lastSyncErrors: string[];
	lastSyncSummary: string;
	lastSyncDetails: string[];
	autoSyncOnStartup: boolean;
	autoSyncPaused: boolean;
	autoSyncOnChange: boolean;
	autoSyncIntervalMinutes: number;
	changeDebounceSeconds: number;
	excludedPatterns: string[];
	showSyncNotices: boolean;
	deletePropagationEnabled: boolean;
	confirmedDeletionScope: string;
}

export const DEFAULT_SETTINGS: BaiduSyncSettings = {
	apiKey: '',
	clientSecretId: 'panbridge-client-secret',
	authorizedApiKey: '',
	authorizedSecretId: '',
	deviceId: '',
	deviceName: '',
	grantedScope: '',
	remoteRoot: '',
	tokenExpiresAt: 0,
	accountName: '',
	accountId: '',
	syncBaseline: {},
	syncDirection: 'two-way',
	syncScope: '',
	deletionScope: '',
	deletionEventCache: {},
	deletionEventCursor: {},
	conflictScope: '',
	conflictResolutionCursor: {},
	conflictRecordCache: {},
	conflictBlobCache: {},
	localHashCache: {},
	lastSyncAt: 0,
	lastSyncAttemptAt: 0,
	lastSuccessfulSyncAt: 0,
	lastSyncOutcome: 'never',
	lastSyncErrors: [],
	lastSyncSummary: '',
	lastSyncDetails: [],
	autoSyncOnStartup: false,
	autoSyncPaused: false,
	autoSyncOnChange: false,
	autoSyncIntervalMinutes: 0,
	changeDebounceSeconds: 30,
	excludedPatterns: [],
	showSyncNotices: false,
	deletePropagationEnabled: false,
	confirmedDeletionScope: '',
};
