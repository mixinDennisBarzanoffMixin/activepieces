import type { ServerContext } from '@activepieces/pieces-framework'
import type { FriendlyPieceError } from '@activepieces/shared'
import { z } from 'zod'

async function call(input: { server: ServerContext, path: string, body: unknown }) {
    const response = await fetch(new URL(`v1/veritly/worker/${input.path}`, input.server.apiUrl.endsWith('/') ? input.server.apiUrl : `${input.server.apiUrl}/`), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { authorization: `Bearer ${input.server.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(input.body),
    }).catch(() => { throw fault('timeout', 504, 'The native action exceeded its time limit or could not be reached.') })
    if ([400, 401, 403, 404].includes(response.status))
        throw fault('request', response.status, 'The native action was rejected. Check the saved resource, source credentials and flow runner access.')
    if (!response.ok) {
        const error = z.object({ code: z.string().regex(/^[a-z][a-z0-9_]{0,47}$/), message: z.string().max(512) }).parse(await response.json())
        throw fault(error.code, response.status, error.message)
    }
    return response.json()
}

function fault(code: string, status: number, message: string): FriendlyPieceError {
    return { __apErrorVersion: 1, code, status, message }
}

export const native = { call }
