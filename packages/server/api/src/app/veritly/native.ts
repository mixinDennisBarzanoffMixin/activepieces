import { createHash, randomUUID } from 'node:crypto'
import { agents as filters, endpoint } from './service-endpoint'
import { safeHttp } from '@activepieces/server-utils'
import type { ChartSpec, QuerySpec, RunDraftSemanticQuery } from '@veritly/contracts'
import { dataRoutes, decodeDataRouteError, decodeRouteResponse } from '@veritly/contracts/client'
import { strict } from '@veritly/contracts/zod'
import { batch, coded, execute, ExportError, print, snapshot } from '@veritly/report-export'
import type { FastifyBaseLogger } from 'fastify'
import { z } from 'zod'
import { flowRunRepo } from '../flows/flow-run/flow-run-service'
import { projectRepo } from '../project/project-repo'
import { binding } from './binding'
import { csv } from './csv'
import { mail } from './mail'
import { rest } from './rest'

const resource = z.object({ kind: z.enum(['dataset', 'model']), id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), revision: z.number().int().positive() }).strict()
const page = z.object({ surface: z.enum(['report', 'dashboard']), id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), page: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional(), format: z.enum(['pdf', 'png']) }).strict()

class Client {
    constructor(private readonly ctx: Scope & { mapped: string }) {}

    async email(input: z.infer<typeof mail.schema>) {
        const entry = await this.call({
            route: 'data_report', id: input.report.id,
            missing: `Report "${input.report.id}" was not found. It may have been deleted. Choose another report in this step, then run the flow.`,
        })
        if (entry.state !== 'ready') throw new Failure('conflict', 409, 'Upgrade the saved report before emailing it.')
        const page = entry.report.spec.definition.pages.find((item) => item.id === input.report.page)
        if (!page) throw new Failure('missing', 404, `Page "${input.report.page}" was not found in report "${entry.report.spec.title}". It may have been deleted. Choose another page in this step, then run the flow.`)
        // The email shows a picture of the page as it is now; the PDF from the export step travels beside it.
        const preview = await snapshot({ report: entry.report, page: input.report.page, format: 'png' }, {
            model: (id) => this.call({ route: 'data_published_semantic_model', id }),
            query: (id, body) => this.call({ route: 'data_run_semantic_query', id, body }),
        })
        return mail.report({
            // Reports have no address of their own yet; the link opens their project.
            to: input.to, numbers: input.numbers, name: entry.report.spec.title, page: page.title, link: `/${encodeURIComponent(this.ctx.mapped)}`,
            file: input.file === null ? null : { name: input.file.name, data: Buffer.from(input.file.data, 'base64') },
            preview: Buffer.from(preview.data, 'base64'),
        })
    }

    async json(input: z.infer<typeof rest.schema>) {
        return this.ingest(input, await rest.download(input))
    }

    async csv(input: z.infer<typeof csv.schema>) {
        return this.ingest(input, input.data === undefined ? await csv.download(input.url!) : Buffer.from(input.data, 'base64'))
    }

    private async ingest(input: { id?: string, name?: string, url?: string, filename?: string, mode: 'append' | 'replace', revision?: number }, bytes: Buffer) {
        const run = await flowRunRepo().findOneByOrFail({ id: this.ctx.run, flowId: this.ctx.flow, projectId: this.ctx.project })
        const root = run.attempt === 1 ? run.id : run.attemptRoot
        if (!root) throw new Failure('denied', 403, 'The CSV import has no root run.')
        const id = input.id === undefined ? csv.identity(this.ctx) : input.id
        // An explicit target must already exist; a typo must never create a new destination.
        const target = input.id === undefined ? undefined : await this.call({ route: 'data_dataset', id })
        const name = input.name === undefined && target ? target.spec.name : csv.name(input)
        if (!bytes.length || bytes.length > 8 * 1024 * 1024) throw new Failure('limit', 422, 'The CSV must contain between 1 byte and 8 MiB.')
        // This file only carries the run's rows into the table, so the name an earlier run used is no refusal.
        const reserved = await this.call({ route: 'data_reserve_asset', id: '', key: 'csv-reserve', run: root, body: {
            name: `${name}.csv`, format: { kind: 'csv' }, size: bytes.length, checksum: createHash('sha256').update(bytes).digest('hex'),
            replace: true,
        } })
        const receipt = reserved.kind === 'complete' ? reserved.receipt : await (async () => {
            await csv.upload(reserved.upload, bytes)
            return this.call({ route: 'data_finalize_asset', id: '', body: { asset: reserved.asset, token: reserved.upload.token, replace: true } })
        })()
        const end = Date.now() + 10000
        const finish = async (): Promise<void> => {
            const job = await this.call({ route: 'data_job', id: receipt.job.id })
            if (job.state === 'succeeded') return
            if (job.state === 'failed' || job.state === 'cancelled') throw new Failure('csv_invalid', 422, 'The CSV import failed. Check its encoding, headers and row widths.')
            if (Date.now() >= end) throw new Failure('timeout', 504, 'The CSV import did not finish within ten seconds.')
            await new Promise((resolve) => setTimeout(resolve, 100))
            return finish()
        }
        await finish()
        const dataset = await this.call({ route: 'data_import_csv', id, key: 'csv-publish', run: root, body: {
            input: { id: receipt.dataset.spec.id, revision: receipt.dataset.spec.revision }, name,
            mode: input.mode, expected_revision: input.revision === undefined ? null : input.revision,
        } })
        return { id: dataset.id, revision: dataset.revision, source: dataset.origin.kind === 'table' ? dataset.origin.source : null,
            mode: input.mode, status: 'succeeded', finished: new Date().toISOString() }
    }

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
        // COUNTROWS returns BLANK for an empty source; the refresh receipt reports zero rows.
        const count = result.rows[0]?.[0] === null ? '0' : result.rows[0]?.[0]
        if (typeof count !== 'string' || !/^\d+(?:\.0+)?$/.test(count)) throw new Failure('unavailable', 503, 'The source did not return a valid row count.')
        return { id: run, resource: input, status: 'succeeded', rows: count.split('.')[0], sources: result.sources.length, finished: new Date().toISOString() }
    }

    async export(input: z.infer<typeof page>) {
        if (input.surface === 'dashboard') return this.dashboard(input)
        if (!input.page) throw new ExportError('page_missing', 'Choose the saved report page to export.')
        const entry = await this.call({
            route: 'data_report', id: input.id,
            missing: `Report "${input.id}" was not found. It may have been deleted. Choose another report in this step, then run the flow.`,
        })
        if (entry.state !== 'ready') throw new Failure('conflict', 409, 'Upgrade the saved report before exporting it.')
        const rendered = await snapshot({ report: entry.report, page: input.page, format: input.format }, {
            model: (id) => this.call({ route: 'data_published_semantic_model', id }),
            query: (id, body) => this.call({ route: 'data_run_semantic_query', id, body }),
        })
        return { ...rendered, revision: entry.report.revision }
    }

    private async dashboard(input: z.infer<typeof page>) {
        const record = await this.call({
            route: 'data_dashboard', id: input.id,
            missing: `Dashboard "${input.id}" was not found. It may have been deleted. Choose another dashboard in this step, then run the flow.`,
        })
        const grid = record.spec.grid
        // Dashboards have a responsive grid, not a physical page. Export at 160 px per grid column.
        const width = grid.columns * 160 + (grid.columns - 1) * grid.gap
        const height = Math.max(1, ...record.spec.charts.map((tile) => tile.frame.row + tile.frame.height)) * (grid.row_height + grid.gap) - grid.gap
        const visuals = await batch(record.spec.charts, async (tile) => {
            if (tile.chart.kind === 'provider') throw new ExportError('provider_chart', `Dashboard tile ${tile.id} references an external provider chart without a native renderer.`)
            const stored = tile.chart.kind === 'stored' ? await this.call({ route: 'data_chart', id: tile.chart.chart }) : undefined
            if (tile.chart.kind === 'stored' && stored?.revision !== tile.chart.revision)
                throw new ExportError('chart_revision', `Dashboard tile ${tile.id} references a chart revision that is no longer available.`)
            const spec = tile.chart.kind === 'inline' ? tile.chart.spec : stored!.spec
            return { chart: await this.chart(spec), title: tile.title === null ? spec.title : tile.title,
                x: tile.frame.column * (160 + grid.gap), y: tile.frame.row * (grid.row_height + grid.gap),
                width: tile.frame.width * (160 + grid.gap) - grid.gap,
                height: tile.frame.height * (grid.row_height + grid.gap) - grid.gap }
        })
        const printed = await print({ title: record.spec.title, page: 'Dashboard', width, height, visuals }, input.format)
        return { ...printed, revision: record.revision }
    }

    private async chart(spec: ChartSpec): Promise<ChartSpec> {
        if (spec.data.kind === 'inline') return spec
        if (spec.data.kind === 'semantic') {
            const data = spec.data
            const state = { rows: 0 }
            const result = await execute({ expected_model_revision: data.revision, execution: { run: randomUUID(), report: null }, query: data.query },
                async (body) => {
                    const result = await this.call({ route: 'data_run_semantic_query', id: data.model, body })
                    state.rows += result.rows.length
                    if (state.rows > 10000) throw new ExportError('chart_result_limit', 'A dashboard chart exceeds the 10,000 row export limit. Filter its data.')
                    return result
                })
            return { ...spec, data: { kind: 'inline', columns: result.columns, rows: result.rows.map((row) => Object.fromEntries(result.columns.map((name, index) => [name,
                row[index] === null ? { kind: 'null' as const } : { kind: spec.encodings.some((item) => item.field === name && item.channel.kind === 'y') ? 'decimal' as const : 'text' as const, value: String(row[index]) },
            ]))) } }
        }
        const query = spec.data.query
        const analyses = await this.call({ route: 'data_analyses', id: '' })
        const analysis = analyses.analyses.find((item) => JSON.stringify(strict.RunQuery.parse({ query: item.spec }).query) === JSON.stringify(strict.RunQuery.parse({ query }).query))
        if (!analysis) throw new ExportError('analysis_missing', 'A dashboard query chart needs its saved Analysis before it can run.')
        const job = await this.call({ route: 'data_run_analysis', id: analysis.id, body: { expected_revision: analysis.revision } })
        const end = Date.now() + 5000
        const finish = async (): Promise<ChartSpec> => {
            const current = await this.call({ route: 'data_job', id: job.id })
            if (current.state === 'succeeded' && current.result?.kind === 'analysis') return { ...spec, data: { kind: 'inline', columns: current.result.columns, rows: current.result.rows }, encodings: spec.encodings.map((item) => ({ ...item, aggregate: null })) }
            if (current.state === 'failed' || current.state === 'cancelled') throw new ExportError('chart_query_failed', `The saved Analysis for chart ${spec.id} failed or was cancelled. Run or repair that Analysis before exporting.`)
            if (Date.now() >= end) throw new ExportError('chart_query_timeout', 'A dashboard chart query did not finish within five seconds.')
            await new Promise((resolve) => setTimeout(resolve, 100))
            return finish()
        }
        return finish()
    }

    private async call<Name extends Route>(input: { route: Name, id: string, revision?: number, body?: unknown, key?: string, run?: string, missing?: string }) {
        const spec = dataRoutes[input.route]
        const capability = spec.capability.capability
        if (capability !== 'project:read' && capability !== 'project:write') throw new Failure('rejected', 422, 'Unsupported native data operation.')
        // Each concurrent visual owns a grant; one visual cannot replace another's token.
        const step = createHash('sha256').update(JSON.stringify([this.ctx.step, this.ctx.slot, input.key === undefined ? input : input.key])).digest('hex')
        const token = await binding(this.ctx.log).permit({ ...this.ctx, step, operation: capability === 'project:write' ? 'write' : 'read' })
        const base = endpoint('data-api')
        const path = spec.path.replace('{project}', encodeURIComponent(this.ctx.mapped)).replace('{id}', encodeURIComponent(input.id)).replace('{revision}', String(input.revision))
        const url = new URL(path, base)
        if (input.route === 'data_analyses') url.searchParams.set('limit', '100')
        const agents = await filters(base)
        // This fixed, Helm-owned service gets its own filtering agents, never a global private-network exception.
        const response = await safeHttp.axios.request({
            url: url.toString(), method: spec.method, data: input.body,
            ...agents, timeout: 5000, maxRedirects: 0, maxBodyLength: 1024 * 1024, maxContentLength: 8 * 1024 * 1024,
            headers: { 'x-veritly-project-id': this.ctx.mapped, 'x-veritly-workflow': token,
                ...(spec.idempotency === 'required_header' ? { 'idempotency-key': createHash('sha256').update(JSON.stringify([input.run === undefined ? this.ctx.run : input.run, step])).digest('hex') } : {}),
            },
            responseType: 'text', transformResponse: [(value: unknown) => value], validateStatus: () => true,
        }).catch(() => {
            throw new Failure('network', 503, 'The data service could not be reached.') 
        })
            .finally(() => {
                agents.httpAgent.destroy(); agents.httpsAgent.destroy() 
            })
        if (typeof response.data !== 'string') throw new Failure('unavailable', 503, 'The data service returned an invalid response.')
        if (!spec.responses.statuses.some((status) => status === response.status)) {
            const error = decodeDataRouteError(input.route, response.status, response.data)
            if (error.code === 'source_failed' && 'cause' in error && typeof error.cause === 'string') throw source(error.cause)
            if (error.code === 'resource_not_found' && input.missing) throw new Failure('resource_not_found', response.status, input.missing)
            throw refusal(error.code, response.status)
        }
        return decodeRouteResponse('data', input.route, response.status, response.data)
    }
}

class Failure extends Error {
    constructor(readonly code: string, readonly status: number, message: string) {
        super(message) 
    }
}

// A failed run shows this sentence to the flow's author; the code stays on the error.
const sentences: Record<string, string> = {
    resource_not_found: 'What this step uses was not found. It may have been deleted. Choose it again in the step, then run the flow.',
    resource_conflict: 'It changed since this step was set up. Choose it again in the step, then run the flow.',
    resource_state_conflict: 'It cannot be used in its current state. Open it in Veritly, then run the flow again.',
    request_invalid: 'The data service did not accept this step. Check its settings, then run the flow again.',
    limit_exceeded: 'This step is over a data limit. Use less data, then run the flow again.',
    dependency_unavailable: 'The data service is unavailable right now. Run the flow again in a moment.',
}

function refusal(code: string, status: number) {
    const known = sentences[code]
    if (known) return new Failure(code, status, known)
    return new Failure(code, status, 'The data operation failed. Check the step and the flow owner\'s access, then run the flow again.')
}

function source(code: string) {
    if (code === 'authentication' || code === 'username_denied') return new Failure('authentication', 401, 'The source rejected its credentials.')
    if (code === 'denied') return new Failure('denied', 403, 'The source denied access.')
    if (code === 'timeout') return new Failure('timeout', 504, 'The source exceeded its time limit.')
    if (code === 'tls') return new Failure('tls', 502, 'The source TLS certificate could not be verified.')
    if (code === 'network') return new Failure('network', 502, 'The source could not be reached.')
    if (code === 'warehouse_unavailable') return new Failure('warehouse', 503, 'The source warehouse is unavailable.')
    return new Failure(code, 502, 'The data source did not answer. Check the connection, then run the flow again.')
}

async function create(ctx: Scope) {
    const row = await projectRepo().findOneByOrFail({ id: ctx.project })
    const mapped = z.object({ veritly: z.object({ projectId: z.string() }) }).parse(row.metadata).veritly.projectId
    return new Client({ ...ctx, mapped })
}

function failure(error: unknown) {
    if (error instanceof rest.Error) return { status: 422, code: 'rest_json', message: error.message }
    if (error instanceof csv.Error) return { status: 422, code: error.code, message: error.message }
    if (error instanceof mail.Error) return { status: 503, code: error.code, message: error.message }
    if (error instanceof ExportError) return { status: 422, code: error.code, message: error.message.slice(0, 512) }
    if (coded(error, 'user_error')) return { status: 422, code: 'visual_invalid', message: error.message.slice(0, 512) }
    if (error instanceof Failure) return { status: error.status, code: error.code, message: error.message }
    // Export/compiler faults must not disclose source rows or provider response bodies.
    return { status: 503, code: 'unavailable', message: 'The native action could not complete. Check the saved resource, source query and report renderer.' }
}

export const native = { create, failure, resource, page, csv: csv.schema, file: csv.file, json: rest.schema, email: mail.schema }

type Route = 'data_reserve_asset' | 'data_finalize_asset' | 'data_import_csv' | 'data_dataset' | 'data_dataset_revision' | 'data_source_summary' | 'data_published_semantic_model' | 'data_run_semantic_query' | 'data_run_draft_semantic_query' | 'data_report' | 'data_dashboard' | 'data_chart' | 'data_analyses' | 'data_run_analysis' | 'data_job'
type Scope = { log: FastifyBaseLogger, flow: string, project: string, run: string, step: string, slot: string, claim: string }
