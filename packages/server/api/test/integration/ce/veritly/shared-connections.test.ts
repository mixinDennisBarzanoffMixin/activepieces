import { AppConnectionScope, AppConnectionStatus } from '@activepieces/shared'
import pino from 'pino'
import { binding } from '../../../../src/app/veritly/binding'
import { encryptUtils } from '../../../../src/app/helper/encryption'
import { connections } from '../../../../src/app/veritly/connections'
import { databaseConnection } from '../../../../src/app/database/database-connection'
import { db } from '../../../helpers/db'
import { createMockConnection, createMockFlow, mockAndSaveBasicSetup } from '../../../helpers/mocks'

beforeAll(async () => { await databaseConnection().initialize() })
afterAll(async () => { await databaseConnection().destroy() })

it('checks the runner at the credential boundary and names inaccessible connections', async () => {
    const ctx = await mockAndSaveBasicSetup()
    const row = createMockConnection({ projectIds: [ctx.mockProject.id], platformId: ctx.mockPlatform.id, displayName: 'Owner mail' }, ctx.mockOwner.id)
    await db.save('app_connection', row)
    const input = { ids: [row.externalId], project: ctx.mockProject.id, platform: ctx.mockPlatform.id, person: ctx.mockOwner.id }
    await expect(connections.use(input)).resolves.toBeUndefined()
    await expect(connections.use({ ...input, person: 'another-editor' })).rejects.toMatchObject({ error: { params: { message: expect.stringContaining('Owner mail') } } })
    await expect(connections.use({ ...input, project: 'another-project' })).rejects.toMatchObject({ error: { params: { message: expect.stringContaining(row.externalId) } } })
    await expect(connections.use({ ...input, platform: 'another-platform' })).rejects.toMatchObject({ error: { params: { message: expect.stringContaining(row.externalId) } } })
    await db.update('app_connection', row.id, { scope: AppConnectionScope.PLATFORM })
    await expect(connections.use({ ...input, person: 'another-editor' })).resolves.toBeUndefined()
    await db.update('app_connection', row.id, { status: AppConnectionStatus.ERROR })
    await expect(connections.use(input)).rejects.toMatchObject({ error: { params: { message: expect.stringContaining('Owner mail') } } })
})

it('blocks execution while a consent transfer disagrees with the saved runner', async () => {
    const ctx = await mockAndSaveBasicSetup()
    const flow = { ...createMockFlow({ projectId: ctx.mockProject.id }), ownerId: ctx.mockOwner.id, metadata: { veritly: { runnerUserId: 'old-runner' } } }
    await db.save('flow', flow)
    await db.save('veritly_flow_binding', { flowId: flow.id, person: 'new-runner', credential: await encryptUtils.encryptString('discarded-test-consent') })
    await expect(binding(pino({ enabled: false })).permit({ flow: flow.id, project: flow.projectId, run: 'run', step: 'dispatch', claim: 'claim', operation: 'dispatch' })).rejects.toMatchObject({ error: { code: 'AUTHORIZATION' } })
})
