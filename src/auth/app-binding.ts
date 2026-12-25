import type { BaiduSyncSettings } from '../settings';

type AppBinding = Pick<BaiduSyncSettings,
	'apiKey' | 'clientSecretId' | 'authorizedApiKey' | 'authorizedSecretId'>;

/** Tokens belong to the application that obtained them, even before account verification. */
export function matchesAuthorizedApp(settings: AppBinding): boolean {
	return Boolean(settings.apiKey.trim() && settings.clientSecretId) &&
		settings.authorizedApiKey === settings.apiKey.trim() &&
		settings.authorizedSecretId === settings.clientSecretId;
}
