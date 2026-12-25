import type { BaiduSyncSettings } from '../settings';

type AutoSyncOptions = Pick<BaiduSyncSettings,
	| 'autoSyncOnStartup'
	| 'autoSyncOnChange'
	| 'autoSyncIntervalMinutes'
	| 'changeDebounceSeconds'>;

export type AutoSyncPreset = 'manual' | 'daily' | 'custom';

export function getAutoSyncPreset(settings: AutoSyncOptions): AutoSyncPreset {
	if (!settings.autoSyncOnStartup && !settings.autoSyncOnChange && settings.autoSyncIntervalMinutes === 0) {
		return 'manual';
	}
	if (settings.autoSyncOnStartup && settings.autoSyncOnChange &&
		settings.autoSyncIntervalMinutes === 5 && settings.changeDebounceSeconds === 30) {
		return 'daily';
	}
	return 'custom';
}

export function applyAutoSyncPreset<T extends AutoSyncOptions>(settings: T, preset: AutoSyncPreset): T {
	if (preset === 'manual') {
		return { ...settings, autoSyncOnStartup: false, autoSyncOnChange: false, autoSyncIntervalMinutes: 0 };
	}
	if (preset === 'daily') {
		return {
			...settings, autoSyncOnStartup: true, autoSyncOnChange: true,
			autoSyncIntervalMinutes: 5, changeDebounceSeconds: 30,
		};
	}
	return { ...settings };
}
