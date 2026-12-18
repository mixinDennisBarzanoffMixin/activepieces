import type { FastifyBaseLogger } from 'fastify'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn(), permit: vi.fn(), removal: vi.fn() }))

vi.mock('@activepieces/server-utils', () => ({
    safeHttp: { buildAgents: () => ({ httpAgent: { destroy: vi.fn() }, httpsAgent: { destroy: vi.fn() } }), axios: { get: mocks.get, request: mocks.request } },
}))

vi.mock('../../../../src/app/project/project-service', () => ({
    projectService: () => ({
        getOneOrThrow: () => Promise.resolve({
            externalId: 'veritly:project:project_123456',
            metadata: { veritly: { projectId: 'project_123456', tenantId: 'org_123456' } },
        }),
    }),
}))

vi.mock('node:dns/promises', () => ({ lookup: async () => [{ address: '127.0.0.1' }] }))
vi.mock('../../../../src/app/veritly/binding', () => ({ binding: () => ({ permit: mocks.permit, removal: mocks.removal }) }))
vi.mock('../../../../src/app/veritly/veritly-edge', () => ({ edge: () => 'https://edge.test', authority: () => 'edge.test' }))
vi.mock('../../../../src/app/veritly/veritly-token', () => ({ validToken: () => true }))

import { data } from '../../../../src/app/veritly/veritly-data.service'
import { files, registrationKey, unsubscribe } from '../../../../src/app/veritly/veritly-office.service'
import { projectAccess } from '../../../../src/app/veritly/veritly-workos-auth'

const log = {} as FastifyBaseLogger

describe('Veritly upstream response seams', () => {
    beforeEach(() => {
        vi.stubEnv('DATA_SERVER_URL', 'http://data-api.veritly.svc.cluster.local:8080')
        mocks.permit.mockReset().mockResolvedValue('short-lived')
        mocks.get.mockReset()
        mocks.request.mockReset()
    })

    afterEach(() => vi.unstubAllEnvs())

    it('requests a fresh read permit per call and never sends the installation credential', async () => {
        mocks.request.mockResolvedValue(wire(200, '{"datasets":[],"unreadable":[],"next_cursor":null}'))
        await data.datasets({ ...scope(), query: { limit: 100, cursor: null } })
        mocks.request.mockResolvedValue(wire(200, '{"items":[],"nextCursor":null}'))
        await files(scope())
        expect(mocks.permit).toHaveBeenCalledTimes(2)
        for (const [grant] of mocks.permit.mock.calls) {
            expect(grant).toMatchObject({ operation: 'read', flow: 'flow', run: 'run', claim: 'claim', project: 'project_123456' })
        }
        const calls = mocks.request.mock.calls.map(([call]) => call)
        expect(calls.map(call => new URL(call.url).hostname)).toEqual(['data-api.veritly.svc.cluster.local', 'office-server.veritly.svc.cluster.local'])
        for (const call of calls) {
            expect(call.headers['x-veritly-workflow']).toBe('short-lived')
            expect(call.headers.authorization).toBeUndefined()
            expect(call.maxRedirects).toBe(0)
        }
    })

    it('uses the editor identity for file choices and refuses a different person', async () => {
        const access = { tenant_id: 'org_123456', project_id: 'project_123456', principal: { kind: 'user', id: 'user_123456' }, role: 'owner', capabilities: ['project:read'], revision: 1 }
        mocks.get.mockResolvedValue(wire(200, JSON.stringify(access)))
        mocks.request.mockResolvedValue(wire(200, '{"items":[],"nextCursor":null}'))
        const editor = { raw: { rawHeaders: ['authorization', 'Bearer interactive'] }, person: 'user_123456' }
        await files({ log, project: 'project_123456', editor })
        expect(mocks.request.mock.calls[0][0].headers.authorization).toBe('Bearer interactive')
        await expect(files({ log, project: 'project_123456', editor: { ...editor, person: 'user_other' } })).rejects.toThrow()
        mocks.get.mockResolvedValue(wire(200, JSON.stringify({ ...access, tenant_id: 'org_foreign' })))
        await expect(files({ log, project: 'project_123456', editor })).rejects.toThrow()
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(mocks.permit).not.toHaveBeenCalled()
    })

    it('stops before the service call when the runner loses access', async () => {
        mocks.permit.mockRejectedValue(new Error('revoked'))
        await expect(files(scope())).rejects.toThrow('revoked')
        await expect(data.datasets({ ...scope(), query: { limit: 100, cursor: null } })).rejects.toThrow('revoked')
        expect(mocks.request).not.toHaveBeenCalled()
    })

    const row = {
        projectId: 'ap-project', flowId: 'flow', trigger: 'trigger', id: 'plan', generation: 'generation',
        destinationId: null, registrationId: null, webhookId: null,
    }

    it('signs the persisted keys for cleanup without creating or requesting a runner permit', async () => {
        mocks.removal.mockResolvedValue('proof')
        mocks.request.mockResolvedValue(wire(204, ''))
        await unsubscribe(log, row, true)
        expect(mocks.request).toHaveBeenCalledTimes(1)
        const call = mocks.request.mock.calls[0][0]
        expect(call.url).toBe('http://office-server.veritly.svc.cluster.local:8080/internal/workflows/subscription')
        expect(call.method).toBe('delete')
        expect(call.maxRedirects).toBe(0)
        expect(call.headers).toEqual({ 'content-type': 'application/json', 'x-veritly-removal': 'proof' })
        expect(mocks.removal).toHaveBeenCalledWith(row.projectId, row.flowId, call.data)
        expect(JSON.parse(call.data)).toMatchObject({
            project: 'project_123456', tenant: 'org_123456', flow: 'flow', generation: 'generation', purge: true,
            destination: registrationKey({ project: row.projectId, flow: 'flow', trigger: row.id, kind: 'destination' }),
            hook: registrationKey({ project: row.projectId, flow: 'flow', trigger: row.trigger, kind: 'hook' }),
        })
        expect(mocks.permit).not.toHaveBeenCalled()
    })

    it('rejects literal and escaped-equivalent duplicates from Office', async () => {
        for (const body of duplicates('{"items":[],"nextCursor":null}', 'items')) {
            mocks.request.mockResolvedValue(wire(200, body))
            await expect(files(scope())).rejects.toBeInstanceOf(SyntaxError)
        }
    })

    it('rejects literal and escaped-equivalent duplicates from Data', async () => {
        for (const body of duplicates('{"datasets":[],"unreadable":[],"next_cursor":null}', 'datasets')) {
            mocks.request.mockResolvedValue(wire(200, body))
            await expect(
                data.datasets({ ...scope(), query: { limit: 100, cursor: null } }),
            ).rejects.toBeInstanceOf(SyntaxError)
        }
    })

    it('rejects literal and escaped-equivalent duplicates from project access', async () => {
        const body = JSON.stringify({
            tenant_id: 'org_123456',
            project_id: 'project_123456',
            principal: { kind: 'user', id: 'user_123456' },
            role: 'owner',
            capabilities: ['project:read'],
            revision: 1,
        })
        for (const value of duplicates(body, 'project_id')) {
            mocks.get.mockResolvedValue(wire(200, value))
            await expect(projectAccess({ token: 'token', project: 'project_123456' })).rejects.toMatchObject({
                statusCode: 503,
                cause: expect.any(SyntaxError),
            })
        }
    })

    it('reports a plain-text gateway refusal as an unavailable project authorization service', async () => {
        mocks.get.mockResolvedValue(wire(503, 'upstream connect error or disconnect/reset before headers'))
        await expect(projectAccess({ token: 'token', project: 'project_123456' })).rejects.toMatchObject({
            statusCode: 503,
            message: 'Project authorization is temporarily unavailable',
            cause: expect.any(Error),
        })
    })

    it('keeps the transport cause when the project authorization service cannot be reached', async () => {
        const cause = new Error('connection reset')
        mocks.get.mockRejectedValue(cause)
        await expect(projectAccess({ token: 'token', project: 'project_123456' })).rejects.toMatchObject({
            statusCode: 503,
            cause,
        })
    })

    it('keeps a contract-defined authentication rejection unauthorized', async () => {
        const route = { code: 'authentication_invalid', request: '9a3627f3-52cf-418f-8a3c-f1b105be0dc5' }
        mocks.get.mockResolvedValue(wire(401, JSON.stringify(route)))
        await expect(projectAccess({ token: 'token', project: 'project_123456' })).rejects.toMatchObject({
            statusCode: 401,
            route,
        })
    })

    it('requires an empty 204 before confirming cleanup', async () => {
        for (const response of [wire(204, '{}'), wire(403, ''), wire(404, '')]) {
            mocks.request.mockResolvedValue(response)
            await expect(unsubscribe(log, row, false)).rejects.toThrow('not confirmed')
        }
    })
})

function duplicates(body: string, key: string) {
    return [
        body.replace(`"${key}":`, `"${key}":null,"${key}":`),
        body.replace(
            `"${key}":`,
            `"${key}":null,"\\u${key.charCodeAt(0).toString(16).padStart(4, '0')}${key.slice(1)}":`,
        ),
    ]
}

function wire(status: number, data: string) {
    return { status, data, headers: {} }
}

function scope() {
    const runner = { flow: 'flow', step: 'step_1', run: 'run', slot: 'slot', claim: 'claim' }
    return { log, project: 'project_123456', ...runner, runner }
}
