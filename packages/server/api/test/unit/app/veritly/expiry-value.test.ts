import { AppConnectionType, AppConnectionValue, OAuth2GrantType } from '@activepieces/shared'
import { expect, it } from 'vitest'
import { expiry } from '../../../../src/app/veritly/expiry-value'

const token: AppConnectionValue = { type: AppConnectionType.OAUTH2, access_token: 'private-token', refresh_token: '', claimed_at: 1893452400,
    expires_in: 3600, client_id: 'client', client_secret: 'private-secret', token_url: 'https://example.invalid/token', scope: '', token_type: 'Bearer', data: {} }

it('uses only explicit non-refreshable OAuth lifetime metadata', () => {
    expect(expiry(token)).toBe(1893456000)
    expect(expiry({ ...token, refresh_token: 'private-refresh-token' })).toBeNull()
    expect(expiry({ ...token, grant_type: OAuth2GrantType.CLIENT_CREDENTIALS })).toBeNull()
    expect(expiry({ ...token, expires_in: undefined })).toBeNull()
    expect(expiry({ ...token, expires_in: Number.NaN })).toBeNull()
    expect(expiry({ ...token, expires_in: -1 })).toBeNull()
    expect(expiry({ type: AppConnectionType.SECRET_TEXT, secret_text: 'private-static-key' })).toBeNull()
})
