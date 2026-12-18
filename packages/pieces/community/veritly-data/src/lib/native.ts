import type { ServerContext } from '@activepieces/pieces-framework'
import type { FriendlyPieceError } from '@activepieces/shared'
import { z } from 'zod'

/** A native action other than an export or an email: a refresh, a query, a threshold. */
export const NATIVE_DEADLINE = 55_000

async function call(input: { server: ServerContext, path: string, body: unknown }) {
    const response = await fetch(new URL(`v1/veritly/worker/${input.path}`, input.server.apiUrl.endsWith('/') ? input.server.apiUrl : `${input.server.apiUrl}/`), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(['report-exports', 'csv-imports', 'json-imports', 'emails'].includes(input.path) ? 20000 : NATIVE_DEADLINE),
        headers: { authorization: `Bearer ${input.server.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(input.body),
    }).catch(() => { throw fault('timeout', 504, 'The native action exceeded its time limit or could not be reached.') })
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
