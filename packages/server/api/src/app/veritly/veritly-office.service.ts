import { createHash, randomUUID } from 'node:crypto'
import { safeHttp } from '@activepieces/server-utils'
import type {
    OfficeDestinationCreateInput,
    OfficeDestinationCreateResult,
    OfficeFileRow,
    OfficeWebhookInput,
    OfficeWebhookPayload,
    OfficeWebhookRow,
    OfficeWebhookVerifyInput,
} from '@veritly/contracts'
import {
    assertRouteResponse,
    decodeOfficeRouteError,
    decodeRouteResponse,
    officeRoutes,
    type RouteErrorFor,
} from '@veritly/contracts/client'
import type { FastifyBaseLogger } from 'fastify'
import { projectService } from '../project/project-service'
import type { OfficeRegistration } from './office/office-inbox-entity'
import type { Outcome } from './outcome'
import { authority, edge } from './veritly-edge'
import { binding } from './binding'
import { agents, endpoint } from './service-endpoint'
import type { HeaderRequest } from './veritly-header'
import { verifyWorkos } from './veritly-workos-auth'
import { denied } from './authority'
import type { Runner as Execution } from './workflow-request'

export async function files(input: Scope & (Runner | Editor)): Promise<Outcome<'office', 'office_list'>> {
    const res = await send({ ...input, route: 'office_list', query: { limit: '100' } })
    if (res.status !== 200) {
        return {
            kind: 'error',
            status: res.status,
            error: decodeOfficeRouteError('office_list', res.status, res.body),
        }
    }
    return {
        kind: 'response',
        status: 200,
        value: decodeRouteResponse('office', 'office_list', res.status, res.body),
    }
}

export async function content(input: Scope & Runner & { file: string }): Promise<ContentResult> {
    const res = await send({
        ...input,
        route: 'office_export',
        params: { id: input.file },
        binary: true,
    })
    if (res.status !== 200) {
        return {
            kind: 'error',
            status: res.status,
            error: decodeOfficeRouteError('office_export', res.status, text(res.data)),
        }
    }
    assertRouteResponse('office', 'office_export', res.status)
    return {
        kind: 'response',
        status: 200,
        value: bytes(res.data),
        type: header(res.headers, 'content-type'),
        disposition: optional(res.headers, 'content-disposition'),
    }
}

export async function destination(
    input: Scope & Runner & { key: string, value: OfficeDestinationCreateInput },
): Promise<Outcome<'office', 'office_destination_create'>> {
    const res = await send({
        ...input,
        route: 'office_destination_create',
        body: input.value,
        key: input.key,
    })
    if (res.status !== 201) {
        return {
            kind: 'error',
            status: res.status,
            error: decodeOfficeRouteError('office_destination_create', res.status, res.body),
        }
    }
    return {
        kind: 'response',
        status: 201,
        value: decodeRouteResponse('office', 'office_destination_create', res.status, res.body),
    }
}

export async function hook(
    input: Scope & Runner & { key: string, value: OfficeWebhookInput },
): Promise<Outcome<'office', 'office_hook'>> {
    const res = await send({ ...input, route: 'office_hook', body: input.value, key: input.key })
    if (res.status !== 201) {
        return {
            kind: 'error',
            status: res.status,
            error: decodeOfficeRouteError('office_hook', res.status, res.body),
        }
    }
    return {
        kind: 'response',
        status: 201,
        value: decodeRouteResponse('office', 'office_hook', res.status, res.body),
    }
}

export async function verify(
    input: Scope & Runner & { key: string, webhook: string, value: OfficeWebhookVerifyInput },
): Promise<Outcome<'office', 'office_webhook_verify'>> {
    const res = await send({
        ...input,
        route: 'office_webhook_verify',
        params: { id: input.webhook },
        body: input.value,
        key: input.key,
    })
    if (res.status !== 200) {
        return {
            kind: 'error',
            status: res.status,
            error: decodeOfficeRouteError('office_webhook_verify', res.status, res.body),
        }
    }
    return {
        kind: 'response',
        status: 200,
        value: decodeRouteResponse('office', 'office_webhook_verify', res.status, res.body),
    }
}

type Subscription = Pick<OfficeRegistration, 'id' | 'projectId' | 'flowId' | 'trigger' | 'generation' | 'destinationId' | 'registrationId' | 'webhookId'>

// Only a locked registration or a leased cleanup row supplies the target, never a worker body.
export async function unsubscribe(log: FastifyBaseLogger, row: Subscription, purge: boolean) {
    const project = row.projectId
    const flow = row.flowId
    const scope = identity(await projectService(log).getOneOrThrow(project))
    const body = JSON.stringify({
        tenant: scope.tenant, project: scope.id, flow,
        destination: registrationKey({ project, flow, trigger: row.id, kind: 'destination' }),
        hook: registrationKey({ project, flow, trigger: row.trigger, kind: 'hook' }),
        generation: row.generation, id: row.destinationId, registration: row.registrationId,
        webhook: row.webhookId, purge, issued: Date.now(),
    })
    const proof = await binding(log).removal(project, flow, body)
    const base = endpoint('office-server')
    const filters = await agents(base)
    const res = await safeHttp.axios.request({
        ...filters,
        url: new URL('/internal/workflows/subscription', base).toString(),
        method: 'delete',
        headers: { 'content-type': 'application/json', 'x-veritly-removal': proof },
        data: body,
        timeout: 5000,
        maxRedirects: 0,
        maxBodyLength: 4096,
        maxContentLength: 4096,
        responseType: 'text',
        validateStatus: () => true,
    }).catch(() => {
        throw new Error('Office cleanup is unavailable.')
    }).finally(() => {
        filters.httpAgent.destroy()
        filters.httpsAgent.destroy()
    })
    if (res.status !== 204 || res.data !== '') throw new Error('Office cleanup was not confirmed.')
}

export function registrationKey(input: { project: string, flow: string, trigger: string, kind: 'destination' | 'hook' }) {
    return `office_${input.kind}_${createHash('sha256')
        .update(input.project)
        .update('\0')
        .update(input.flow)
        .update('\0')
        .update(input.trigger)
        .digest('hex')}`
}

async function send(input: Call): Promise<Wire> {
    const project = await projectService(input.log).getOneOrThrow(input.project)
    const scope = identity(project)
    const route = officeRoutes[input.route]
    const headers: Record<string, string> = {
        'x-request-id': randomUUID(),
        'x-veritly-project-id': scope.id,
    }
    const base = input.runner ? endpoint('office-server') : new URL(edge())
    if (input.runner) {
        const { flow, run, claim, slot, step } = input.runner
        headers['x-veritly-workflow'] = await binding(input.log).permit({
            project: input.project, flow, run, claim,
            operation: route.capability.capability === 'project:read' ? 'read' : 'write',
            step: createHash('sha256').update(JSON.stringify([step, slot, input.route])).digest('hex'),
        })
    }
    else {
        if (input.route !== 'office_list' || !input.editor) return denied()
        const auth = await verifyWorkos(input.editor, scope.id)
        if (auth.access.tenant_id !== scope.tenant || auth.access.principal.kind !== 'user' || auth.access.principal.id !== input.editor.person) return denied()
        headers.host = authority()
        headers.authorization = `Bearer ${auth.token}`
    }
    if (input.body !== undefined) headers['content-type'] = 'application/json'
    if (route.idempotency === 'required_header') {
        if (!input.key) throw new Error(`Office route ${input.route} requires an idempotency key`)
        headers['idempotency-key'] = input.key
    }
    if (route.idempotency !== 'required_header' && input.key) {
        throw new Error(`Office route ${input.route} does not accept an idempotency key`)
    }
    const prefix = route.principal === 'machine' ? '/internal/workflows' : ''
    const url = new URL(prefix + path(route.path, input.params), base)
    if (input.query) {
        Object.entries(input.query).forEach(([name, value]) => url.searchParams.set(name, value))
    }
    const filters = input.runner ? await agents(base) : undefined
    const res = await safeHttp.axios.request({
        ...filters,
        url: url.toString(),
        method: route.method,
        headers,
        data: input.body,
        timeout: timeout(route.timeouts),
        maxRedirects: 0,
        maxBodyLength: 90 * 1024,
        maxContentLength: 100 * 1024 * 1024,
        responseType: input.binary ? 'arraybuffer' : 'text',
        transformResponse: [(value: unknown) => value],
        validateStatus: () => true,
    }).catch(() => {
        throw new Error('The Office service could not be reached.')
    }).finally(() => {
        filters?.httpAgent.destroy()
        filters?.httpsAgent.destroy()
    })
    return {
        status: res.status,
        body: input.binary ? '' : text(res.data),
        data: res.data,
        headers: res.headers,
    }
}

function path(pattern: string, params: Readonly<Record<string, string>> | undefined) {
    const value = (params ? Object.entries(params) : []).reduce(
        (out, [key, item]) => out.replace(`{${key}}`, encodeURIComponent(item)),
        pattern,
    )
    if (value.includes('{')) throw new Error(`Office route path is incomplete: ${pattern}`)
    return value
}

function timeout(input: { response_total: number | null, headers: number | null }) {
    if (input.response_total !== null) return input.response_total
    if (input.headers !== null) return input.headers
    throw new Error('Office route has no response deadline')
}

function identity(project: { externalId?: string | null, metadata?: Record<string, unknown> | null }) {
    const prefix = 'veritly:project:'
    const ext = project.externalId
    if (!ext?.startsWith(prefix)) throw new Error('Activepieces project is missing Veritly external id')
    const meta = project.metadata
    if (!record(meta)) throw new Error('Activepieces project metadata is missing')
    if (!record(meta.veritly)) throw new Error('Activepieces project Veritly metadata is missing')
    const id = ext.slice(prefix.length)
    if (!id) throw new Error('Activepieces project Veritly external id is empty')
    if (meta.veritly.projectId !== id || typeof meta.veritly.tenantId !== 'string' || !meta.veritly.tenantId) {
        throw new Error('Activepieces project Veritly identity is inconsistent')
    }
    return { id, tenant: meta.veritly.tenantId }
}

function text(value: unknown) {
    if (typeof value === 'string') return value
    if (Buffer.isBuffer(value)) return value.toString('utf8')
    throw new TypeError('Office response body is not text')
}

function bytes(value: unknown) {
    if (Buffer.isBuffer(value)) return value
    if (value instanceof ArrayBuffer) return Buffer.from(value)
    throw new TypeError('Office response body is not binary')
}

function header(headers: unknown, name: string) {
    const value = optional(headers, name)
    if (!value) throw new TypeError(`Office response is missing ${name}`)
    return value
}

function optional(headers: unknown, name: string) {
    if (!record(headers)) return
    const value = headers[name]
    return typeof value === 'string' ? value : undefined
}

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

type Scope = {
    log: FastifyBaseLogger
    project: string
}

type Runner = { runner: Execution }
type Editor = { editor: HeaderRequest & { person: string } }

type Call = Scope & Partial<Runner & Editor> & {
    route:
    | 'office_list'
    | 'office_export'
    | 'office_hook'
    | 'office_webhook_verify'
    | 'office_destination_create'
    params?: Readonly<Record<string, string>>
    query?: Readonly<Record<string, string>>
    body?: OfficeDestinationCreateInput | OfficeWebhookInput | OfficeWebhookVerifyInput
    key?: string
    binary?: boolean
}

type Wire = {
    status: number
    body: string
    data: unknown
    headers: unknown
}

type ContentResult =
    | {
        kind: 'response'
        status: 200
        value: Buffer
        type: string
        disposition: string | undefined
    }
    | {
        kind: 'error'
        status: number
        error: RouteErrorFor<'office', 'office_export'>
    }

export type OfficeFiles = ReadonlyArray<OfficeFileRow>
export type OfficeDestination = OfficeDestinationCreateResult
export type OfficeHook = OfficeWebhookRow
export type OfficeVerifiedPayload = OfficeWebhookPayload
