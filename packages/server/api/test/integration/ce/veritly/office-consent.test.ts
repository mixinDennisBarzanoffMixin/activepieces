import { ApEnvironment, FlowStatus, FlowVersionState } from '@activepieces/shared'
import type { FastifyBaseLogger } from 'fastify'
import { officeRegistrationCleanup } from '../../../../src/app/veritly/office/office-registration-cleanup'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { databaseConnection } from '../../../../src/app/database/database-connection'
import { officeInbox } from '../../../../src/app/veritly/office/office-inbox-service'
import { db } from '../../../helpers/db'
import { createMockFlow, createMockFlowVersion, mockAndSaveBasicSetup } from '../../../helpers/mocks'

const remove = vi.hoisted(() => vi.fn())
vi.mock('../../../../src/app/veritly/veritly-office.service', () => ({ unsubscribe: remove }))

// The shared fixture factory imports the piece registry, which starts unrelated mail services.
vi.mock('../../../../src/app/pieces/metadata/piece-metadata-service', () => ({}))

describe.skipIf(!process.env.AP_POSTGRES_URL?.match(/\/launch_flows_[a-f0-9]{32}$/))('PostgreSQL Office inbox', () => {
    beforeAll(async () => {
        if (process.env.AP_DB_TYPE !== 'POSTGRES' || !process.env.AP_POSTGRES_URL || !/^\/launch_flows_[a-f0-9]{32}$/.test(new URL(process.env.AP_POSTGRES_URL).pathname) || process.env.AP_ENVIRONMENT !== ApEnvironment.TESTING) throw new Error('Requires disposable launch_flows PostgreSQL database')
        await databaseConnection().initialize()
    })
    afterAll(async () => {
        if (databaseConnection().isInitialized) await databaseConnection().destroy()
    })

    it.each(['destination', 'hook'])('retains the plan after denied cleanup of a lost %s response', async stage => {
        const first = await mockAndSaveBasicSetup()
        const project = first.mockProject.id
        const flow = createMockFlow({ projectId: project })
        const version = createMockFlowVersion({ flowId: flow.id, state: FlowVersionState.LOCKED, valid: true })
        await db.save('flow', flow)
        await db.save('flow_version', version)
        const plan = await officeInbox.plan({
            project, flow: flow.id, version: version.id, trigger: version.trigger.name,
            endpoint: 'https://app.example/activepieces/api/v1/webhooks/' + flow.id,
            event: 'row_changed', file: 'office_file_launch', sheet: 'sheet_1',
        })
        if (stage === 'hook') await officeInbox.attach({ ...plan, destination: 'destination', registration: 'registration' })
        const log = { warn: vi.fn() } as unknown as FastifyBaseLogger
        const request = { log, project, flow: flow.id }
        remove.mockReset().mockRejectedValueOnce(new Error('denied')).mockResolvedValueOnce(undefined)
        await expect(officeRegistrationCleanup.removeFlow(request)).rejects.toThrow()
        await officeRegistrationCleanup.removeFlow(request)
        expect(remove).toHaveBeenCalledTimes(2)
        for (const [, row, purge] of remove.mock.calls) {
            expect(purge).toBe(true)
            expect(row).toMatchObject({
                id: plan.id, projectId: project, flowId: flow.id, generation: plan.generation,
                destinationId: stage === 'hook' ? 'destination' : null, webhookId: null,
            })
        }
    }, 5000)

    it.each(['new_row_added', 'row_changed'])('queues %s once and denies another workspace and a retired registration', async event => {
        const first = await mockAndSaveBasicSetup()
        const other = await mockAndSaveBasicSetup()
        const project = first.mockProject.id
        const flow = createMockFlow({ projectId: project })
        const version = createMockFlowVersion({ flowId: flow.id, state: FlowVersionState.LOCKED, valid: true })
        await db.save('flow', flow)
        await db.save('flow_version', version)
        const input = {
            project, flow: flow.id, version: version.id, trigger: version.trigger.name,
            endpoint: 'https://app.example/activepieces/api/v1/webhooks/' + flow.id,
            event, file: 'office_file_launch', sheet: 'sheet_1',
        }
        await expect(officeInbox.plan({ ...input, project: other.mockProject.id })).rejects.toThrow()
        const planned = await officeInbox.plan(input)
        const attached = await officeInbox.attach({ ...planned, destination: 'destination', registration: 'registration' })
        const active = await officeInbox.bind({ ...attached, webhook: 'hook' })
        const delivery = {
            ...active, platform: first.mockPlatform.id, event: 'office_event_launch',
            hash: 'a'.repeat(64), payload: { event }, output: { index: 1 },
        }
        await expect(officeInbox.accept(delivery)).rejects.toThrow()
        await db.update('flow', flow.id, { status: FlowStatus.ENABLED, publishedVersionId: version.id })
        const result = await officeInbox.accept(delivery)
        expect(await officeInbox.accept(delivery)).toEqual(result)
        expect(await databaseConnection().getRepository('veritly_office_outbox').countBy({ runId: result.runId })).toBe(1)
        await expect(officeInbox.accept({ ...delivery, project: other.mockProject.id })).rejects.toThrow()
        await officeInbox.revoke(active)
        await expect(officeInbox.accept(delivery)).rejects.toThrow()
        await officeInbox.unbind(active)
        const next = await officeInbox.plan(input)
        expect(next.generation).not.toEqual(planned.generation)
        expect(next.attached).toEqual({ destination: active.destination, registration: active.registration })
        expect(await officeInbox.plan(input)).toEqual(next)
        await expect(officeInbox.bind({ ...attached, webhook: 'retired' })).rejects.toThrow()
        const renewed = await officeInbox.bind({ ...attached, ...next, webhook: 'renewed' })
        await expect(officeInbox.accept(delivery)).rejects.toThrow()
        await expect(officeInbox.accept({ ...delivery, ...renewed, event: 'next' })).resolves.toHaveProperty('runId')
    }, 5000)
})
