import { createHash, randomUUID } from 'node:crypto'
import { safeHttp } from '@activepieces/server-utils'
import type { PageQuery } from '@veritly/contracts'
import {
    dataRoutes,
    decodeDataRouteError,
    decodeRouteResponse,
} from '@veritly/contracts/client'
import type { FastifyBaseLogger } from 'fastify'
import { projectService } from '../project/project-service'
import type { Outcome } from './outcome'
import { binding } from './binding'
import { agents, endpoint } from './service-endpoint'

class DataService {
    async etls(input: Scope & { query: PageQuery }): Promise<Outcome<'data', 'data_etls'>> {
        const res = await this.raw({ ...input, route: 'data_etls', query: input.query })
        if (res.status !== 200) {
            return {
                kind: 'error',
                status: res.status,
                error: decodeDataRouteError('data_etls', res.status, res.body),
            }
        }
        return {
            kind: 'response',
            status: 200,
            value: decodeRouteResponse('data', 'data_etls', res.status, res.body),
        }
    }

    async datasets(input: Scope & { query: PageQuery }): Promise<Outcome<'data', 'data_datasets'>> {
        const res = await this.raw({ ...input, route: 'data_datasets', query: input.query })
        if (res.status !== 200) {
            return {
                kind: 'error',
                status: res.status,
                error: decodeDataRouteError('data_datasets', res.status, res.body),
            }
        }
        return {
            kind: 'response',
            status: 200,
            value: decodeRouteResponse('data', 'data_datasets', res.status, res.body),
        }
    }

    async job(input: Scope & { id: string }): Promise<Outcome<'data', 'data_job'>> {
        const res = await this.raw({ ...input, route: 'data_job', params: { id: input.id } })
        if (res.status !== 200) {
            return {
                kind: 'error',
                status: res.status,
                error: decodeDataRouteError('data_job', res.status, res.body),
            }
        }
        return {
            kind: 'response',
            status: 200,
            value: decodeRouteResponse('data', 'data_job', res.status, res.body),
        }
    }

    private async raw(input: Call) {
        const project = await projectService(input.log).getOneOrThrow(input.project)
        const scope = identity(project)
        const base = endpoint('data-api')
        const step = createHash('sha256').update(JSON.stringify([input.step, input.slot, input.route])).digest('hex')
        const token = await binding(input.log).permit({ flow: input.flow, project: input.project, run: input.run, claim: input.claim, step, operation: 'read' })
        const route = dataRoutes[input.route]
        const url = new URL(path(route.path, scope, input.params), base)
        if (input.query) {
            url.searchParams.set('limit', String(input.query.limit))
            if (input.query.cursor !== null) url.searchParams.set('cursor', input.query.cursor)
        }
        const filters = await agents(base)
        const res = await safeHttp.axios.request({
            ...filters,
            url: url.toString(),
            method: route.method,
            headers: {
                'x-veritly-workflow': token,
                'x-request-id': randomUUID(),
                'x-veritly-project-id': scope,
            },
            timeout: deadline(route.timeouts),
            maxRedirects: 0,
            maxContentLength: 8 * 1024 * 1024,
            responseType: 'text',
            transformResponse: [(value: unknown) => value],
            validateStatus: () => true,
        }).catch(() => {
            throw new Error('The native data service could not be reached.')
        }).finally(() => {
            filters.httpAgent.destroy()
            filters.httpsAgent.destroy()
        })
        return { status: res.status, body: text(res.data) }
    }
}

function path(pattern: string, project: string, params: Readonly<Record<string, string>> | undefined) {
    const value = Object.entries({ project, ...params }).reduce(
        (out, [name, item]) => out.replace(`{${name}}`, encodeURIComponent(item)),
        pattern,
    )
    if (value.includes('{')) throw new Error(`Data route path is incomplete: ${pattern}`)
    return value
}

function deadline(input: { response_total: number | null, headers: number | null }) {
    if (input.response_total !== null) return input.response_total
    if (input.headers !== null) return input.headers
    throw new Error('Data route has no response deadline')
}

function identity(project: { externalId?: string | null, metadata?: Record<string, unknown> | null }) {
    const prefix = 'veritly:project:'
    const ext = project.externalId
    if (!ext?.startsWith(prefix)) throw new Error('Activepieces project is missing Veritly external id')
    const id = ext.slice(prefix.length)
    if (!id || !record(project.metadata) || !record(project.metadata.veritly)
        || project.metadata.veritly.projectId !== id) {
        throw new Error('Activepieces project Veritly identity is inconsistent')
    }
    return id
}

function text(value: unknown) {
    if (typeof value === 'string') return value
    if (Buffer.isBuffer(value)) return value.toString('utf8')
    throw new TypeError('Data response body is not text')
}

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export const data = new DataService()

type Scope = {
    flow: string
    run: string
    claim: string
    step: string
    slot: string
    log: FastifyBaseLogger
    project: string
}

type Call = Scope & {
    route: 'data_etls' | 'data_datasets' | 'data_job'
    params?: Readonly<Record<string, string>>
    query?: PageQuery
}
