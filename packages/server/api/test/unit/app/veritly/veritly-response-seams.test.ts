import type { FastifyBaseLogger } from 'fastify'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn(), permit: vi.fn() }))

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
vi.mock('../../../../src/app/veritly/binding', () => ({ binding: () => ({ permit: mocks.permit }) }))
vi.mock('../../../../src/app/veritly/veritly-edge', () => ({ edge: () => 'https://edge.test', authority: () => 'edge.test' }))
vi.mock('../../../../src/app/veritly/veritly-machine-auth', () => ({ machineToken: () => Promise.resolve('machine') }))
vi.mock('../../../../src/app/veritly/veritly-token', () => ({ validToken: () => true }))

import { data } from '../../../../src/app/veritly/veritly-data.service'
import { files, removeDestination, unhook } from '../../../../src/app/veritly/veritly-office.service'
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
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(mocks.permit).not.toHaveBeenCalled()
    })

    it('stops before the service call when the runner loses access', async () => {
        mocks.permit.mockRejectedValue(new Error('revoked'))
        await expect(files(scope())).rejects.toThrow('revoked')
        await expect(data.datasets({ ...scope(), query: { limit: 100, cursor: null } })).rejects.toThrow('revoked')
        expect(mocks.request).not.toHaveBeenCalled()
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
            await expect(projectAccess({ token: 'token', project: 'project_123456' })).rejects.toBeInstanceOf(SyntaxError)
        }
    })

    it('rejects bodies on no-content Office responses', async () => {
        mocks.request.mockResolvedValue(wire(204, '{}'))
        await expect(unhook({ ...scope(), webhook: 'webhook_123456' })).rejects.toBeInstanceOf(TypeError)
        mocks.request.mockResolvedValue(wire(204, '{}'))
        await expect(removeDestination({ ...scope(), destination: 'destination_123456' })).rejects.toBeInstanceOf(TypeError)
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
