import type { FastifyBaseLogger } from 'fastify'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
    request: vi.fn(),
    permit: vi.fn(),
    snapshot: vi.fn(),
    mail: vi.fn(),
}))

vi.mock('@activepieces/server-utils', () => ({
    safeHttp: { buildAgents: () => ({ httpAgent: { destroy: vi.fn() }, httpsAgent: { destroy: vi.fn() } }), axios: { request: mocks.request } },
}))
vi.mock('node:dns/promises', () => ({ lookup: async () => [{ address: '127.0.0.1' }] }))
vi.mock('../../../../src/app/project/project-repo', () => ({
    projectRepo: () => ({ findOneByOrFail: () => Promise.resolve({ metadata: { veritly: { projectId: 'project_1' } } }) }),
}))
vi.mock('../../../../src/app/flows/flow-run/flow-run-service', () => ({ flowRunRepo: () => ({}) }))
vi.mock('../../../../src/app/veritly/binding', () => ({ binding: () => ({ permit: mocks.permit }) }))
vi.mock('@veritly/report-export', async (orig) => {
    const mod = await orig<typeof import('@veritly/report-export')>()
    return { ...mod, snapshot: mocks.snapshot }
})
vi.mock('../../../../src/app/veritly/mail', async (orig) => {
    const mod = await orig<typeof import('../../../../src/app/veritly/mail')>()
    return { mail: { ...mod.mail, report: mocks.mail } }
})

import { native } from '../../../../src/app/veritly/native'

const log = {} as FastifyBaseLogger
const scope = { log, flow: 'flow_1', project: 'ap_1', run: 'run_1', step: 'step_1', slot: 'slot_1', claim: 'claim_1' }
const report = {
    state: 'ready',
    report: {
        id: 'report_1', project: 'project_1', path: '/reports/report_1.report', revision: 4,
        spec: {
            id: 'report_1', title: 'Monday Sales',
            definition: { version: 3, filters: [], pages: [{ id: 'page_1', title: 'Overview', width: 1200, height: 720, filters: [], visuals: [] }] },
        },
    },
}

describe('native report export and email', () => {
    beforeEach(() => {
        vi.stubEnv('DATA_SERVER_URL', 'http://data-api.veritly.svc.cluster.local:8080')
        mocks.permit.mockReset().mockResolvedValue('permit_token')
        mocks.request.mockReset()
        mocks.snapshot.mockReset().mockResolvedValue({ data: Buffer.from('ok').toString('base64'), name: 'Monday Sales - Overview' })
        mocks.mail.mockReset().mockResolvedValue({ subject: 'Monday Sales', recipients: 1, sent: '2027-01-01T00:00:00Z' })
    })

    afterEach(() => vi.unstubAllEnvs())

    it('exports the current saved report revision and returns it without pinning', async () => {
        mocks.request.mockResolvedValue({ status: 200, data: JSON.stringify(report) })
        const client = await native.create(scope)
        const result = await client.export({ surface: 'report', id: 'report_1', page: 'page_1', format: 'pdf' })
        expect(result).toEqual({ data: Buffer.from('ok').toString('base64'), name: 'Monday Sales - Overview', revision: 4 })
        expect(mocks.snapshot).toHaveBeenCalledWith(
            expect.objectContaining({ report: expect.objectContaining({ id: 'report_1', revision: 4 }), page: 'page_1', format: 'pdf' }),
            expect.any(Object),
        )
    })

    it('names the deleted report on 404 resource_not_found', async () => {
        mocks.request.mockResolvedValue({ status: 404, data: JSON.stringify({ code: 'resource_not_found', resource: { kind: 'report', id: 'report_gone' }, request: '11111111-1111-4111-8111-111111111111' }) })
        const client = await native.create(scope)
        await expect(client.export({ surface: 'report', id: 'report_gone', page: 'page_1', format: 'pdf' })).rejects.toThrow('Report "report_gone" was not found')
    })

    it('names the missing page and report title when emailing a deleted page', async () => {
        mocks.request.mockResolvedValue({ status: 200, data: JSON.stringify(report) })
        const client = await native.create(scope)
        await expect(client.email({
            to: ['owner@example.com'], numbers: [], file: null, report: { id: 'report_1', page: 'page_gone' },
        })).rejects.toThrow('Page "page_gone" was not found in report "Monday Sales"')
    })

    it('stops before calling data-api when the flow owner lost access', async () => {
        mocks.permit.mockRejectedValue(new Error('denied'))
        const client = await native.create(scope)
        await expect(client.export({ surface: 'report', id: 'report_1', page: 'page_1', format: 'pdf' })).rejects.toThrow('denied')
        expect(mocks.request).not.toHaveBeenCalled()
    })
})
