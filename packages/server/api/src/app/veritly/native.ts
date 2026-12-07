import { createHash, randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { safeHttp } from '@activepieces/server-utils'
import type { QuerySpec, RunDraftSemanticQuery } from '@veritly/contracts'
import { dataRoutes, decodeDataRouteError, decodeRouteResponse } from '@veritly/contracts/client'
import { snapshot } from '@veritly/report-export'
import type { FastifyBaseLogger } from 'fastify'
import { z } from 'zod'
import { projectRepo } from '../project/project-repo'
import { binding } from './binding'

const resource = z.object({ kind: z.enum(['dataset', 'model']), id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), revision: z.number().int().positive() }).strict()
const page = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), revision: z.number().int().positive(), page: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }).strict()

class Client {
    constructor(private readonly ctx: Scope & { mapped: string }) {}

    async refresh(input: z.infer<typeof resource>) {
        const run = randomUUID()
        if (input.kind === 'model') {
            const record = await this.call({ route: 'data_published_semantic_model', id: input.id })
            if (record.revision !== input.revision) throw new Failure('conflict', 409, 'The published model revision changed.')
            const root = record.model.datasets.find((table) => table.id === record.model.grain)
            if (!root || !record.model.measures.length) throw new Failure('rejected', 422, 'The model needs a fact table and at least one measure.')
            const query: QuerySpec = {
                version: 1, dataset: root.definition, alias: root.id,
                select: record.model.measures.map((item) => ({ kind: 'metric', metric: item.id, alias: null })),
                joins: [], filter: null, group: [], having: null, order: [], limit: 1, offset: null,
            }
            const result = await this.call({ route: 'data_run_semantic_query', id: input.id, body: { expected_model_revision: input.revision, execution: { run, report: null }, query } })
            return { id: run, resource: input, status: 'succeeded', rows: null, sources: result.sources.length, finished: new Date().toISOString() }
        }
        const record = await this.call({ route: 'data_dataset', id: input.id })
        if (record.spec.revision !== input.revision) throw new Failure('conflict', 409, 'The dataset revision changed.')
        const table = record.spec
        const original = table.origin.kind === 'live_etl'
            ? (await this.call({ route: 'data_dataset_revision', id: table.origin.input.id, revision: table.origin.input.revision })).spec
            : table
        if (original.origin.kind !== 'table') throw new Failure('rejected', 422, 'This dataset has no refreshable source table.')
        const source = await this.call({ route: 'data_source_summary', id: original.origin.source })
        const draft: RunDraftSemanticQuery = {
            execution: { run, report: null },
            model: {
                version: 2, id: 'workflow_refresh', name: 'Flow refresh', grain: table.id,
                datasets: [{ id: table.id, definition: { id: table.id, revision: table.revision },
                    source: { connection: original.origin.source, revision: source.revision, origin: { catalog: original.origin.catalog, schema: original.origin.schema, table: original.origin.table } },
                    columns: table.columns.map((column, index) => ({ column: column.id, id: `field_${index}` })),
                }],
                layouts: [{ id: 'all', name: 'All tables', tables: [{ dataset: table.id, x: 0, y: 0 }] }], hidden: [], relationships: [],
                measures: [{ id: 'rows', name: 'Rows', expression: { nodes: [{ kind: 'count_rows', dataset: table.id }] }, format: null, description: null, folder: null }],
            },
            query: { version: 1, dataset: { id: table.id, revision: table.revision }, alias: table.id,
                select: [{ kind: 'metric', metric: 'rows', alias: null }], joins: [], filter: null, group: [], having: null, order: [], limit: 1, offset: null },
        }
        const result = await this.call({ route: 'data_run_draft_semantic_query', id: 'workflow_refresh', body: draft })
        const count = result.rows[0]?.[0]
        if (typeof count !== 'string' || !/^\d+(?:\.0+)?$/.test(count)) throw new Failure('unavailable', 503, 'The source did not return a valid row count.')
        return { id: run, resource: input, status: 'succeeded', rows: count.split('.')[0], sources: result.sources.length, finished: new Date().toISOString() }
    }

    async export(input: z.infer<typeof page>) {
        const entry = await this.call({ route: 'data_report', id: input.id })
        if (entry.state !== 'ready') throw new Failure('conflict', 409, 'Upgrade the saved report before exporting it.')
        if (entry.report.revision !== input.revision) throw new Failure('conflict', 409, 'The saved report revision changed.')
        return snapshot({ report: entry.report, page: input.page }, {
            model: (id) => this.call({ route: 'data_published_semantic_model', id }),
            query: (id, body) => this.call({ route: 'data_run_semantic_query', id, body }),
        })
    }

    private async call<Name extends Route>(input: { route: Name, id: string, revision?: number, body?: unknown }) {
        const spec = dataRoutes[input.route]
        const capability = spec.capability.capability
        if (capability !== 'project:read' && capability !== 'project:write') throw new Failure('rejected', 422, 'Unsupported native data operation.')
        // Each concurrent visual owns a grant; one visual cannot replace another's token.
        const step = createHash('sha256').update(JSON.stringify([this.ctx.step, this.ctx.slot, input])).digest('hex')
        const token = await binding(this.ctx.log).permit({ ...this.ctx, step, operation: capability === 'project:write' ? 'write' : 'read' })
        const raw = process.env.DATA_SERVER_URL
        if (!raw) throw new Failure('unavailable', 503, 'The native data service is not configured.')
        const base = new URL(raw)
        if (base.protocol !== 'http:' || !/^data-api\.[a-z0-9-]+\.svc\.cluster\.local$/.test(base.hostname) || base.port !== '8080' || base.pathname !== '/' || base.username || base.password || base.search || base.hash)
            throw new Failure('unavailable', 503, 'The native data service address is invalid.')
        const path = spec.path.replace('{project}', encodeURIComponent(this.ctx.mapped)).replace('{id}', encodeURIComponent(input.id)).replace('{revision}', String(input.revision))
        const agents = safeHttp.buildAgents({ allowList: (await lookup(base.hostname, { all: true })).map((entry) => entry.address) })
        // This fixed, Helm-owned service gets its own filtering agents, never a global private-network exception.
        const response = await safeHttp.axios.request({
            url: new URL(path, base).toString(), method: spec.method, data: input.body,
            ...agents, timeout: 5000, maxRedirects: 0, maxBodyLength: 1024 * 1024, maxContentLength: 8 * 1024 * 1024,
            headers: { 'x-veritly-project-id': this.ctx.mapped, 'x-veritly-workflow': token },
            responseType: 'text', transformResponse: [(value: unknown) => value], validateStatus: () => true,
        }).catch(() => {
            throw new Failure('network', 503, 'The data service could not be reached.') 
        })
            .finally(() => {
                agents.httpAgent.destroy(); agents.httpsAgent.destroy() 
            })
        if (typeof response.data !== 'string') throw new Failure('unavailable', 503, 'The data service returned an invalid response.')
        if (response.status !== 200) {
            const error = decodeDataRouteError(input.route, response.status, response.data)
            if (error.code === 'source_failed' && 'cause' in error && typeof error.cause === 'string') throw source(error.cause)
            throw new Failure(error.code, response.status, `The data operation failed (${error.code}).`)
        }
        return decodeRouteResponse('data', input.route, response.status, response.data)
    }
}

class Failure extends Error {
    constructor(readonly code: string, readonly status: number, message: string) {
        super(message) 
    }
}

function source(code: string) {
    if (code === 'authentication' || code === 'username_denied') return new Failure('authentication', 401, 'The source rejected its credentials.')
    if (code === 'denied') return new Failure('denied', 403, 'The source denied access.')
    if (code === 'timeout') return new Failure('timeout', 504, 'The source exceeded its time limit.')
    if (code === 'tls') return new Failure('tls', 502, 'The source TLS certificate could not be verified.')
    if (code === 'network') return new Failure('network', 502, 'The source could not be reached.')
    if (code === 'warehouse_unavailable') return new Failure('warehouse', 503, 'The source warehouse is unavailable.')
    return new Failure(code, 502, `The source failed (${code}).`)
}

async function create(ctx: Scope) {
    const row = await projectRepo().findOneByOrFail({ id: ctx.project })
    const mapped = z.object({ veritly: z.object({ projectId: z.string() }) }).parse(row.metadata).veritly.projectId
    return new Client({ ...ctx, mapped })
}

function failure(error: unknown) {
    if (error instanceof Failure) return { status: error.status, code: error.code, message: error.message }
    // Export/compiler faults must not disclose source rows or provider response bodies.
    return { status: 503, code: 'unavailable', message: 'The native action could not complete. Check the saved resource and supported export visuals.' }
}

export const native = { create, failure, resource, page }

type Route = 'data_dataset' | 'data_dataset_revision' | 'data_source_summary' | 'data_published_semantic_model' | 'data_run_semantic_query' | 'data_run_draft_semantic_query' | 'data_report'
type Scope = { log: FastifyBaseLogger, flow: string, project: string, run: string, step: string, slot: string, claim: string }
