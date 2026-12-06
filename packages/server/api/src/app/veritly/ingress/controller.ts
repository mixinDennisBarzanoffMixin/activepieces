import { Permission, PrincipalType } from '@activepieces/shared'
import { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { ProjectResourceType } from '../../core/security/authorization/common'
import { securityAccess } from '../../core/security/authorization/fastify-security'
import { FlowEntity } from '../../flows/flow/flow.entity'
import { accept, HookError, rotate } from './hook'

const params = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,21}$/) })
export const ingress: FastifyPluginAsyncZod = async (app) => {
    app.post('/hooks/:id/rotate', {
        config: { security: securityAccess.project([PrincipalType.USER], Permission.UPDATE_FLOW_STATUS, { type: ProjectResourceType.TABLE, tableName: FlowEntity }) },
        schema: { params, response: { 200: z.object({ key: z.string(), expires: z.string().datetime() }) } },
    }, async (request) => rotate(request.log, request.principal, request.params.id))

    app.post('/hooks/:id', {
        bodyLimit: 1024,
        config: { security: securityAccess.public() },
        schema: { params, body: z.object({ event: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/) }).strict() },
    }, async (request, reply) => {
        const header = request.headers.authorization
        if (!header || !/^Bearer [a-f0-9]{64}$/.test(header)) return reply.status(401).send({ error: 'Check the webhook access key.' })
        const result = await accept(request.log, request.params.id, header.slice(7), request.body.event)
            .catch((err: unknown) => {
                if (err instanceof HookError) return undefined
                throw err
            })
        if (!result) return reply.status(401).send({ error: 'Check the webhook key and publish the flow.' })
        return reply.status(202).send(result)
    })
}
