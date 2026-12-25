import { Platform } from 'obsidian';
import type BaiduSyncPlugin from '../main';

export function registerSyncEntryPoints(plugin: BaiduSyncPlugin): void {
	plugin.addRibbonIcon('cloud', '打开百度同步中心', () => plugin.openSyncCenter());
	// Status bar items are desktop-only. Commands and ribbon remain available on mobile.
	// https://docs.obsidian.md/plugins/user-interface/status-bar
	if (Platform.isMobile) return;
	const item = plugin.addStatusBarItem();
	item.addClass('panbridge-status');
	item.setAttribute('role', 'button');
	item.tabIndex = 0;
	const refresh = (status: string) => {
		item.setText(`百度同步：${status.length > 32 ? `${status.slice(0, 32)}…` : status}`);
		item.setAttribute('aria-label', `${status}，打开百度同步中心`);
		item.setAttribute('title', status);
	};
	refresh(plugin.syncStatus.current);
	plugin.register(plugin.syncStatus.subscribe(refresh));
	plugin.registerDomEvent(item, 'click', () => plugin.openSyncCenter());
	plugin.registerDomEvent(item, 'keydown', (event) => {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			plugin.openSyncCenter();
		}
	});
}
