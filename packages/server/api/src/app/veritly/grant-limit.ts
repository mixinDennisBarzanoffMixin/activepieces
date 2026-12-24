import { randomUUID } from 'node:crypto'
import { safeHttp } from '@activepieces/server-utils'
import { tryCatch } from '@activepieces/shared'
import { dataRoutes, decodeRouteResponse } from '@veritly/contracts/client'
import { agents, endpoint } from './service-endpoint'

// A flow's steps name tables and columns, so a viewer a model grant limits gets none. The data service decides who is
// limited, asked with the person's own credential; a person it cannot answer for counts as limited.
export async function limited({ token, project }: { token: string, project: string }): Promise<boolean> {
    const { data, error } = await tryCatch(() => ask({ token, project }))
    return error !== null || data
}

async function ask({ token, project }: { token: string, project: string }) {
    const route = dataRoutes.data_grant_limit
    const base = endpoint('data-api')
    const filters = await agents(base)
    const res = await safeHttp.axios.get(new URL(route.path.replace('{project}', encodeURIComponent(project)), base).toString(), {
        ...filters,
        headers: { authorization: `Bearer ${token}`, 'x-request-id': randomUUID(), 'x-veritly-project-id': project },
        timeout: route.timeouts.response_total,
        maxRedirects: 0,
        maxContentLength: 1024,
        responseType: 'text',
        transformResponse: [(value: unknown) => value],
    }).finally(() => {
        filters.httpAgent.destroy()
        filters.httpsAgent.destroy()
    })
    return decodeRouteResponse('data', 'data_grant_limit', res.status, String(res.data)).limited
}
