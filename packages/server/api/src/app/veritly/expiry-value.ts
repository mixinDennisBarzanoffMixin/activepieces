import { AppConnectionType, AppConnectionValue, OAuth2GrantType } from '@activepieces/shared'

export function expiry(value: AppConnectionValue): number | null {
    if (value.type !== AppConnectionType.OAUTH2 && value.type !== AppConnectionType.CLOUD_OAUTH2 && value.type !== AppConnectionType.PLATFORM_OAUTH2) return null
    if (value.refresh_token || value.grant_type === OAuth2GrantType.CLIENT_CREDENTIALS) return null
    if (typeof value.expires_in !== 'number' || !Number.isSafeInteger(value.expires_in) || value.expires_in <= 0 || !Number.isSafeInteger(value.claimed_at)) return null
    const expires = value.claimed_at + value.expires_in
    if (!Number.isSafeInteger(expires) || expires <= 0 || expires > 253402300799) return null
    return expires
}
