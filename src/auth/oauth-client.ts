import {
	buildTokenExchangeUrl,
	buildTokenRefreshUrl,
	OAuthTokens,
	parseTokenResponse,
	TokenExchangeInput,
	TokenRefreshInput,
} from './oauth-protocol';

export type OAuthJsonRequester = (url: string) => Promise<unknown>;

export async function exchangeAuthorizationCode(
	input: TokenExchangeInput,
	requestJson: OAuthJsonRequester,
): Promise<OAuthTokens> {
	const response = await requestJson(buildTokenExchangeUrl(input));
	return parseTokenResponse(response);
}

export async function refreshAccessToken(
	input: TokenRefreshInput,
	requestJson: OAuthJsonRequester,
): Promise<OAuthTokens> {
	const response = await requestJson(buildTokenRefreshUrl(input));
	return parseTokenResponse(response);
}
