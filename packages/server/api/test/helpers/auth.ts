import { Principal } from '@activepieces/shared'
import jwt, { JwtPayload } from 'jsonwebtoken'

export const generateMockToken = async (principal: Principal): Promise<string> => jwt.sign(principal, 'secret', {
    algorithm: 'HS256',
    expiresIn: '1h',
    keyid: '1',
    issuer: 'activepieces',
})

export const decodeToken = (token: string): JwtPayload | null => jwt.decode(token, { json: true })
