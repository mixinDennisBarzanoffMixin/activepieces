import { FlowOperationStatus } from '@activepieces/shared'
import { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { securityAccess } from '../core/security/authorization/fastify-security'
import { databaseConnection } from '../database/database-connection'
import { distributedLock } from '../database/redis-connections'
import { flowRepo } from '../flows/flow/flow.repo'
import { flowService } from '../flows/flow/flow.service'
import { projectRepo } from '../project/project-repo'
import { erasure } from './erasure'
import { returning } from './postgres'

const scope = z.object({ tenant: z.string().min(1).max(128), project: z.string().regex(/^project_[A-Za-z0-9_.-]+$/).max(128).nullable() }).strict()

async function matching(input: z.infer<typeof scope>) {
    const query = projectRepo().createQueryBuilder('project').withDeleted()
        .where('project.metadata->\'veritly\'->>\'tenantId\' = :tenant', { tenant: input.tenant })
        .andWhere('project."externalId" = concat(\'veritly:project:\',project.metadata->\'veritly\'->>\'projectId\')')
        .orderBy('project.id', 'ASC')
    if (input.project !== null) query.andWhere('project.metadata->\'veritly\'->>\'projectId\' = :pid', { pid: input.project })
    return query.take(8).getMany()
}

export const lifecycle: FastifyPluginAsyncZod = async (app) => {
    app.post('/worker/projects/export', {
        config: { security: securityAccess.worker() },
        schema: { body: scope, response: { 200: z.array(z.object({ name: z.string(), content: z.string() })) } },
    }, async (request) => {
        const projects = await matching(request.body)
        const files = await Promise.all(projects.map(async (project) => {
            const flows = await databaseConnection().query('SELECT to_jsonb(f) AS flow, (SELECT jsonb_agg(to_jsonb(v) ORDER BY v.created,v.id) FROM flow_version v WHERE v."flowId"=f.id) AS versions FROM flow f WHERE f."projectId"=$1 ORDER BY f.id', [project.id])
            // Explicit fields keep encrypted credentials and tokens out of workspace exports.
            const connections = await databaseConnection().query('SELECT id,"displayName","externalId",type,status,"pieceName","pieceVersion",scope FROM app_connection WHERE "platformId"=$1 AND $2=ANY("projectIds") ORDER BY id', [project.platformId, project.id])
            return { project: project.id, flows, connections }
        }))
        return [{ name: 'activepieces', content: JSON.stringify(files) }]
    })

    app.post('/worker/projects/delete', {
        config: { security: securityAccess.worker() },
        schema: { body: scope, response: { 200: z.object({ complete: z.boolean() }) } },
    }, async (request) => distributedLock(request.log).runExclusive({
        // Provisioning uses the same lock, so a last in-flight login cannot recreate the project.
        key: `veritly:provision:${request.body.tenant}`,
        timeoutInSeconds: 10,
        fn: async () => {
            const projects = await matching(request.body)
            for (const project of projects) {
                const flows = await flowRepo().find({ where: { projectId: project.id }, order: { id: 'ASC' }, take: 8 })
                for (const flow of flows) {
                    if (flow.operationStatus === FlowOperationStatus.NONE) {
                        await flowService(request.log).delete({ id: flow.id, projectId: project.id })
                    }
                    // A deletion job that used up its attempts leaves the flow here for good; asking again retries it.
                    if (flow.operationStatus === FlowOperationStatus.DELETING) {
                        await flowService(request.log).addDeleteFlowJob(flow)
                    }
                }
                if (flows.length > 0) {
                    request.log.info({ project: project.id, flows: flows.length }, 'veritly project flows are being deleted')
                    return { complete: false }
                }
                const counts = await databaseConnection().transaction(async (tx) => {
                    await erasure.lock(tx, project.id)
                    // A flow made since the look above must be deleted the same way, not by the cascade.
                    if (await tx.getRepository('flow').existsBy({ projectId: project.id })) return undefined
                    const written = await erasure.record(tx, { id: project.id, tenant: request.body.tenant, project: `${project.externalId}`.slice('veritly:project:'.length) })
                    // Connections can span projects. Remove only this project's reference and
                    // erase credentials only when their final project reference disappears.
                    const connections = returning<unknown>(await tx.query('DELETE FROM app_connection WHERE "platformId"=$1 AND $2=ANY("projectIds") AND cardinality(array_remove("projectIds",$2))=0 RETURNING 1', [project.platformId, project.id]))
                    await tx.query('UPDATE app_connection SET "projectIds"=array_remove("projectIds",$2),updated=now() WHERE "platformId"=$1 AND $2=ANY("projectIds")', [project.platformId, project.id])
                    await tx.getRepository('project').delete({ id: project.id, platformId: project.platformId })
                    return { connections: connections.length, ...written }
                })
                if (!counts) return { complete: false }
                request.log.info({ project: project.id, ...counts }, 'veritly project data deleted')
            }
            const drained = await erasure.drain(request.log, request.body)
            return { complete: drained && (await matching(request.body)).length === 0 }
        },
    }))
}

