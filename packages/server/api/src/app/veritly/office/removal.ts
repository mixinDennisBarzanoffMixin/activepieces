import { createHash, createHmac } from 'node:crypto'

// The server stores only the digest. Sign the exact bytes sent to Office.
export function sign(credential: string, body: string) {
    const key = createHash('sha256').update(credential).digest()
    return createHmac('sha256', key).update('office.unsubscribe.v1\0').update(body).digest('base64')
}
