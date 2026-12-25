const AUTHORIZATION_ENDPOINT =
	'https://openapi.baidu.com/oauth/2.0/authorize';
const TOKEN_ENDPOINT = 'https://openapi.baidu.com/oauth/2.0/token';

export const BAIDU_REDIRECT_URI = 'oob';
export const BAIDU_NETDISK_SCOPE = 'basic,netdisk';

export interface TokenExchangeInput {
	apiKey: string;
	clientSecret: string;
	code: string;
}

export interface TokenRefreshInput {
	apiKey: string;
	clientSecret: string;
	refreshToken: string;
}

export interface OAuthTokens {
	accessToken: string;
	refreshToken: string;
	expiresIn: number;
	scope: string;
}

export class BaiduOAuthError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
		this.name = 'BaiduOAuthError';
	}
}

export function buildAuthorizationUrl(apiKeyValue: string): string {
	const apiKey = requireValue(
		apiKeyValue,
		'Baidu API key is not configured.',
	);
	const url = new URL(AUTHORIZATION_ENDPOINT);
	url.searchParams.set('response_type', 'code');
	url.searchParams.set('client_id', apiKey);
	url.searchParams.set('redirect_uri', BAIDU_REDIRECT_URI);
	url.searchParams.set('scope', BAIDU_NETDISK_SCOPE);

	return url.toString();
}

export function buildTokenExchangeUrl(input: TokenExchangeInput): string {
	const apiKey = requireValue(
		input.apiKey,
		'Baidu API key is not configured.',
	);
	const clientSecret = requireValue(
		input.clientSecret,
		'Baidu SecretKey is not configured.',
	);
	const code = requireValue(
		input.code,
		'Enter the authorization code shown by Baidu.',
	);
	const url = new URL(TOKEN_ENDPOINT);
	url.searchParams.set('grant_type', 'authorization_code');
	url.searchParams.set('code', code);
	url.searchParams.set('client_id', apiKey);
	url.searchParams.set('client_secret', clientSecret);
	url.searchParams.set('redirect_uri', BAIDU_REDIRECT_URI);

	return url.toString();
}

export function buildTokenRefreshUrl(input: TokenRefreshInput): string {
	const apiKey = requireValue(input.apiKey, 'Baidu API key is not configured.');
	const clientSecret = requireValue(input.clientSecret, 'Baidu SecretKey is not configured.');
	const refreshToken = requireValue(input.refreshToken, 'Baidu refresh token is not configured.');
	const url = new URL(TOKEN_ENDPOINT);
	url.searchParams.set('grant_type', 'refresh_token');
	url.searchParams.set('refresh_token', refreshToken);
	url.searchParams.set('client_id', apiKey);
	url.searchParams.set('client_secret', clientSecret);
	return url.toString();
}

export function parseTokenResponse(value: unknown): OAuthTokens {
	if (!isRecord(value)) {
		throw invalidTokenResponse();
	}

	if (typeof value.error === 'string') {
		const code = normalizeOAuthErrorCode(value.error);
		throw new BaiduOAuthError(code, messageForOAuthError(code));
	}

	const accessToken = readNonEmptyString(value, 'access_token');
	const refreshToken = readNonEmptyString(value, 'refresh_token');
	const scope = readNonEmptyString(value, 'scope');
	const expiresIn = value.expires_in;

	if (
		accessToken === null ||
		refreshToken === null ||
		scope === null ||
		typeof expiresIn !== 'number' ||
		!Number.isFinite(expiresIn) ||
		expiresIn <= 0
	) {
		throw invalidTokenResponse();
	}

	return { accessToken, refreshToken, expiresIn, scope };
}

function requireValue(value: string, message: string): string {
	const trimmedValue = value.trim();
	if (trimmedValue.length === 0) {
		throw new BaiduOAuthError('missing_configuration', message);
	}

	return trimmedValue;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readNonEmptyString(
	value: Record<string, unknown>,
	key: string,
): string | null {
	const candidate = value[key];
	if (typeof candidate !== 'string' || candidate.trim().length === 0) {
		return null;
	}

	return candidate;
}

function invalidTokenResponse(): BaiduOAuthError {
	return new BaiduOAuthError(
		'invalid_response',
		'Baidu returned an invalid token response.',
	);
}

function normalizeOAuthErrorCode(value: string): string {
	const knownCodes = new Set([
		'invalid_client',
		'invalid_grant',
		'invalid_request',
		'invalid_scope',
		'redirect_uri_mismatch',
		'unauthorized_client',
		'unsupported_grant_type',
		'unsupported_response_type',
	]);

	return knownCodes.has(value) ? value : 'oauth_error';
}

function messageForOAuthError(code: string): string {
	switch (code) {
		case 'invalid_client':
			return 'Baidu rejected the API key or SecretKey.';
		case 'invalid_grant':
			return 'The authorization code is invalid, expired, or already used.';
		case 'invalid_scope':
			return 'Baidu rejected the requested netdisk scope.';
		case 'redirect_uri_mismatch':
			return 'Baidu rejected redirect_uri=oob for this application.';
		default:
			return 'Baidu OAuth rejected the request.';
	}
}
