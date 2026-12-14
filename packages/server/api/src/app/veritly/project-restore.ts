import { createHash, timingSafeEqual } from 'node:crypto'
import { Flow, FlowOperationType, FlowVersionState, Permission } from '@activepieces/shared'
import { FastifyRequest } from 'fastify'
import { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { EntityManager } from 'typeorm'
import { z } from 'zod'
import { repoFactory } from '../core/db/repo-factory'
import { context } from '../core/db/transaction'
import { databaseConnection } from '../database/database-connection'
import { distributedLock } from '../database/redis-connections'
import { flowExecutionCache } from '../flows/flow/flow-execution-cache'
import { flowService } from '../flows/flow/flow.service'
import { flowVersionRepo, flowVersionService } from '../flows/flow-version/flow-version.service'
import { EncryptedObject, encryptUtils } from '../helper/encryption'
import { beforeRotation } from './audit-delivery'
import { authority, denied } from './authority'
import { BindingEntity } from './binding-entity'
import { connections } from './connections'
import { membership } from './membership'
import { save } from './ownership'
import { getVeritlyContext, resolveVeritlyPrincipal } from './veritly-auth'
import { writer } from './veritly-writer'

const binding = repoFactory(BindingEntity)
const item = z.object({ provider: z.literal('flow'), flow: z.string().min(1), version: z.string().min(1), head: z.string().min(1), revision: z.number().int().positive(), path: z.string().min(1), credential: z.string().regex(/^[a-f0-9]{64}$/).optional() }).strip()
const body = z.object({ key: z.string().min(16).max(128), capability: z.string().regex(/^[a-f0-9]{64}$/), items: z.array(item).min(1).max(1000) }).strict()
const snapshot = item.extend({ prior: Flow, versioned: z.object({ id: z.string(), updated: z.string() }), watermark: z.string(), binding: z.object({ flowId: z.string(), person: z.string(), credential: EncryptedObject }) })
type Row = { capability: string, person: string, state: string, items: unknown, receipt: unknown }

export const restores: FastifyPluginAsyncZod = async (app) => {
    app.post('/project-restores/:action', {
        schema: { params: z.object({ action: z.enum(['prepare', 'commit', 'rollback', 'finish']) }), body },
    }, async (request, reply) => {
        const action = request.params.action
        const input = request.body
        const project = z.string().min(1).parse(request.headers['x-veritly-project-id'])
        // Only prepare/commit can change content. Recovery has a scoped secret
        // that can solely finish or undo this exact prepared operation.
        if (action === 'rollback' || action === 'finish') {
            return settle(project, input, action, request)
        }
        const session = await writer({ request, reply })
        if (!session.ok) return reply.send(session.body)
        const ctx = await getVeritlyContext({ log: request.log, user: session.user, veritlyProjectId: project })
        const principal = await resolveVeritlyPrincipal({ request, log: request.log })
        if (!principal) return denied()
        request.principal = principal
        Object.assign(request, { projectId: ctx.project.id })
        await membership(request.log).assert({ principal, projectId: ctx.project.id, permission: Permission.WRITE_FLOW })
        return databaseConnection().transaction(async (tx) => context.run(tx, async () => {
            await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`restore:${project}:${input.key}`])
            const prior = await receipt(tx, project, input)
            if (prior && prior.person !== session.user.id) return denied()
            if (action === 'prepare') {
                if (prior) {
                    if (prior.state !== 'prepared' && prior.state !== 'committed') return denied()
                    if (JSON.stringify(z.array(snapshot).parse(prior.items).map(({ prior: _prior, versioned: _versioned, watermark: _watermark, binding: _binding, ...row }) => row)) !== JSON.stringify(input.items)) return denied()
                    return { ok: true }
                }
                const items = []
                for (const row of input.items) {
                    const saved = await distributedLock(request.log).runExclusive({ key: `flow-edit-${row.flow}`, timeoutInSeconds: 5, fn: async () => {
                        const flow = await flowService(request.log).getOneOrThrow({ id: row.flow, projectId: ctx.project.id })
                        const head = await flowVersionService(request.log).getFlowVersionOrThrow({ flowId: row.flow, versionId: undefined })
                        const source = await flowVersionService(request.log).getFlowVersionOrThrow({ flowId: row.flow, versionId: row.version })
                        // Aggregate history must describe the actual saved head;
                        // an unsaved draft is an intervening edit, too.
                        if (head.id !== row.head || head.state !== FlowVersionState.LOCKED || source.state !== FlowVersionState.LOCKED) return denied()
                        await connections.assert({ version: source, project: ctx.project.id, platform: ctx.platformId, person: ctx.user.id })
                        const marks: { id: string }[] = await tx.query('SELECT coalesce(max(id),0)::text id FROM veritly_audit_delivery WHERE "flowId"=$1', [row.flow])
                        return { ...row, prior: flow, versioned: head, watermark: marks[0]!.id, binding: await binding().findOneByOrFail({ flowId: row.flow }) }
                    } })
                    items.push(saved)
                }
                await tx.query('INSERT INTO veritly_project_restore(project,key,capability,person,state,items) VALUES($1,$2,$3,$4,\'prepared\',$5)', [project, input.key, hash(input.capability), session.user.id, JSON.stringify(items)])
                return { ok: true }
            }
            if (!prior || prior.state !== 'prepared' && prior.state !== 'committed') return denied()
            if (prior.state === 'committed') return prior.receipt
            const items = z.array(snapshot).parse(prior.items)
            if (items.length !== input.items.length) return denied()
            await tx.query('SELECT set_config(\'veritly.project_restore\',$1,true)', [input.key])
            const result = []
            for (const row of items) {
                const selected = input.items.find((item) => item.flow === row.flow)
                if (!selected?.credential || selected.version !== row.version) return denied()
                const credential = selected.credential
                const flow = await flowService(request.log).update({
                    id: row.flow, projectId: ctx.project.id, platformId: ctx.platformId, userId: ctx.user.id,
                    operation: { type: FlowOperationType.USE_AS_DRAFT, request: { versionId: row.version, head: { id: row.versioned.id, updated: row.versioned.updated } } },
                    authorize: (version) => save(request, version, async () => {
                        // The native coordinator rotates the matching consent in
                        // its still-open SQL transaction, so it rolls back too.
                        await beforeRotation({ tx, flow: row.flow })
                        await binding(tx).save({ flowId: row.flow, person: authority.scope(principal).person, credential: await encryptUtils.encryptString(credential) })
                    }),
                })
                const revision = await flowVersionRepo().countBy({ flowId: row.flow, state: FlowVersionState.LOCKED })
                result.push({ provider: 'flow', flow: row.flow, version: flow.version.id, revision, title: flow.version.displayName, path: row.path })
            }
            await tx.query('UPDATE veritly_project_restore SET state=\'committed\',receipt=$3 WHERE project=$1 AND key=$2', [project, input.key, JSON.stringify(result)])
            return result
        }))
    })
}

async function receipt(tx: EntityManager, project: string, input: z.infer<typeof body>) {
    const rows: Row[] = await tx.query('SELECT capability,person,state,items,receipt FROM veritly_project_restore WHERE project=$1 AND key=$2 FOR UPDATE', [project, input.key])
    const row = rows[0]
    if (row && !timingSafeEqual(Buffer.from(row.capability), Buffer.from(hash(input.capability)))) return denied()
    return row
}

async function settle(project: string, input: z.infer<typeof body>, action: 'rollback' | 'finish', request: FastifyRequest) {
    const result = await databaseConnection().transaction(async (tx) => context.run(tx, async () => {
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`restore:${project}:${input.key}`])
        const row = await receipt(tx, project, input)
        // A rollback arriving before prepare must fence a delayed prepare.
        if (!row) {
            if (action === 'finish') return denied()
            await tx.query('INSERT INTO veritly_project_restore(project,key,capability,person,state,items) VALUES($1,$2,$3,\'\',\'aborted\',\'[]\')', [project, input.key, hash(input.capability)])
            return { ok: true }
        }
        if (row.state === 'aborted' || row.state === 'finished') return { ok: true }
        await tx.query('SELECT set_config(\'veritly.project_restore\',$1,true)', [input.key])
        if (action === 'rollback' && row.state === 'committed') {
            for (const saved of z.array(snapshot).parse(row.items)) {
                // USE_AS_DRAFT always reserves a new version. The prior version
                // stays immutable and becomes the head again on compensation.
                const entries = z.array(z.object({ flow: z.string(), version: z.string() }).passthrough()).parse(row.receipt)
                const changed = entries.find((item) => item.flow === saved.flow)
                if (!changed) throw new Error('Restore compensation receipt is missing')
                await tx.query('UPDATE flow SET metadata=$2,"ownerId"=$3,updated=$4 WHERE id=$1', [saved.flow, saved.prior.metadata, saved.prior.ownerId, saved.prior.updated])
                await flowVersionRepo().delete({ id: changed.version, flowId: saved.flow })
                await tx.query('DELETE FROM veritly_audit_delivery WHERE "flowId"=$1 AND id>$2 AND payload->>\'state\' IN (\'saved\',\'restored\')', [saved.flow, saved.watermark])
                await binding().save(saved.binding)
                await flowExecutionCache(request.log).invalidate(saved.flow)
            }
        }
        await tx.query('UPDATE veritly_project_restore SET state=$3 WHERE project=$1 AND key=$2', [project, input.key, action === 'finish' ? 'finished' : 'aborted'])
        // Once settled, retain references only. In particular discard the old
        // encrypted runner credential and the compensation metadata snapshot.
        await tx.query('UPDATE veritly_project_restore SET items=$3 WHERE project=$1 AND key=$2', [project, input.key, JSON.stringify(z.array(snapshot).parse(row.items).map((saved) => item.parse(saved)))])
        return { ok: true }
    }))
    await flowExecutionCache(request.log).invalidate(...input.items.map((row) => row.flow))
    return result
}

function hash(value: string) {
    return createHash('sha256').update(value).digest('hex')
}
