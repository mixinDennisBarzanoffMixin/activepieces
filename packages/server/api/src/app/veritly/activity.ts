import { createHash } from 'node:crypto'
import { EnginePrincipal, FlowActionType, flowStructureUtil } from '@activepieces/shared'
import { strict } from '@veritly/contracts/zod'
import { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { securityAccess } from '../core/security/authorization/fastify-security'
import { flowService } from '../flows/flow/flow.service'
import { flowVersionService } from '../flows/flow-version/flow-version.service'
import { denied } from './authority'
import { binding } from './binding'

const body = z.object({
    step: z.string().min(1).max(128),
    slot: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    command: strict.WorkflowActivityCommand,
}).strict()

export const activities: FastifyPluginAsyncZod = async (app) => {
    app.post('/worker/activities', {
        config: { security: securityAccess.engine() },
        schema: { body, response: { 200: strict.WorkflowActivityReceipt } },
    }, async (request) => {
        const principal = Reflect.get(request, 'principal') as EnginePrincipal
        if (principal.scope.kind !== 'flow') return denied()
        const flow = await flowService(request.log).getOneOrThrow({ id: principal.scope.flowId, projectId: principal.projectId })
        const version = await flowVersionService(request.log).getOneOrThrow(principal.scope.flowVersionId)
        if (version.flowId !== flow.id) return denied()
        const step = flowStructureUtil.getStep(request.body.step, version.trigger)
        if (step?.type !== FlowActionType.PIECE || step.settings.pieceName !== '@activepieces/piece-veritly-data' || step.settings.actionName !== 'query_model') return denied()
        return binding(request.log).activity({
            flow: flow.id,
            project: principal.projectId,
            run: principal.scope.runId === undefined ? createHash('sha256').update(principal.id).digest('hex') : principal.scope.runId,
            step: request.body.step,
            claim: principal.claim,
            slot: request.body.slot,
            command: request.body.command,
        })
    })
}
