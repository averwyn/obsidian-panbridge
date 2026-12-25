import { describe, expect, it } from 'vitest';
import { applyAutoSyncPreset, getAutoSyncPreset } from '../src/ui/auto-sync-preset';

const custom = {
	autoSyncOnStartup: false, autoSyncOnChange: true,
	autoSyncIntervalMinutes: 12, changeDebounceSeconds: 75,
};

describe('auto sync presets', () => {
	it('disables every automatic trigger in manual mode while preserving the debounce', () => {
		const result = applyAutoSyncPreset(custom, 'manual');
		expect(result).toEqual({ ...custom,
			autoSyncOnStartup: false, autoSyncOnChange: false, autoSyncIntervalMinutes: 0,
		});
		expect(getAutoSyncPreset(result)).toBe('manual');
		expect(custom.autoSyncOnChange).toBe(true);
	});

	it('sets all four daily values without changing other settings', () => {
		const result = applyAutoSyncPreset({ ...custom, remoteRoot: '/apps/unchanged' }, 'daily');
		expect(result).toEqual({
			autoSyncOnStartup: true, autoSyncOnChange: true,
			autoSyncIntervalMinutes: 5, changeDebounceSeconds: 30,
			remoteRoot: '/apps/unchanged',
		});
		expect(getAutoSyncPreset(result)).toBe('daily');
	});

	it('leaves custom settings untouched', () => {
		expect(applyAutoSyncPreset(custom, 'custom')).toEqual(custom);
		expect(getAutoSyncPreset(custom)).toBe('custom');
	});

	it('recognizes manual mode regardless of the unused debounce', () => {
		expect(getAutoSyncPreset({
			...custom, autoSyncOnStartup: false, autoSyncOnChange: false, autoSyncIntervalMinutes: 0,
		})).toBe('manual');
	});

	it.each([
		{ autoSyncOnStartup: false }, { autoSyncOnChange: false },
		{ autoSyncIntervalMinutes: 10 }, { changeDebounceSeconds: 60 },
	])('recognizes deviations from daily as custom: %j', (patch) => {
		expect(getAutoSyncPreset({
			autoSyncOnStartup: true, autoSyncOnChange: true,
			autoSyncIntervalMinutes: 5, changeDebounceSeconds: 30, ...patch,
		})).toBe('custom');
	});
});
