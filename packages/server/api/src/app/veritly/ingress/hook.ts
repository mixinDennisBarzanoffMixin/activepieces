import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { apId, FlowOperationStatus, FlowStatus, FlowTriggerType, Principal } from '@activepieces/shared'
import { FastifyBaseLogger } from 'fastify'
import { databaseConnection } from '../../database/database-connection'
import { FlowEntity } from '../../flows/flow/flow.entity'
import { flowService } from '../../flows/flow/flow.service'
import { FlowVersionEntity } from '../../flows/flow-version/flow-version-entity'
import { projectRepo } from '../../project/project-repo'
import { authority } from '../authority'
import { binding } from '../binding'
import { enqueue } from './enqueue'
import { HookEntity } from './entity'
import { active } from './expiry'

export async function rotate(log: FastifyBaseLogger, principal: Principal, id: string) {
    const flow = await flowService(log).getOneOrThrow({ id, projectId: authority.scope(principal).project })
    authority.owner(principal, flow)
    const key = randomBytes(32).toString('hex')
    const expires = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
    await databaseConnection().getRepository(HookEntity).upsert({ flowId: id, digest: digest(key), expires: new Date(expires) }, ['flowId'])
    return { key, expires }
}

export async function accept(log: FastifyBaseLogger, id: string, key: string, event: string) {
    const row = await databaseConnection().getRepository(HookEntity).findOneBy({ flowId: id })
    if (!row || !active(row.expires) || !equal(row.digest, key)) throw new HookError()
    const flow = await databaseConnection().getRepository(FlowEntity).findOneByOrFail({ id })
    await binding(log).permit({ flow: id, project: flow.projectId, run: apId(), step: 'trigger', claim: randomUUID(), operation: 'dispatch' })
    const project = await projectRepo().findOneByOrFail({ id: flow.projectId })
    return databaseConnection().transaction(async (tx) => {
        const flow = await tx.getRepository(FlowEntity).findOne({ where: { id }, lock: { mode: 'pessimistic_write' } })
        const hook = await tx.getRepository(HookEntity).findOne({ where: { flowId: id }, lock: { mode: 'pessimistic_write' } })
        if (!hook || !active(hook.expires) || !equal(hook.digest, key) || !flow?.publishedVersionId || flow.status !== FlowStatus.ENABLED || flow.operationStatus !== FlowOperationStatus.NONE) throw new HookError()
        const version = await tx.getRepository(FlowVersionEntity).findOneByOrFail({ id: flow.publishedVersionId })
        const trigger = version.trigger
        if (!version.valid || trigger.type !== FlowTriggerType.PIECE || trigger.settings.pieceName !== '@activepieces/piece-veritly-data' || trigger.settings.triggerName !== 'webhook') throw new HookError()
        return enqueue(tx, { flow, version, platform: project.platformId, event: `webhook:${event}` })
    })
}

function digest(key: string) {
    return createHash('sha256').update(key).digest('hex') 
}
function equal(hash: string, key: string) {
    return timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(digest(key), 'hex')) 
}
export class HookError extends Error {}
