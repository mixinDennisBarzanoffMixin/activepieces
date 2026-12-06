import { FlowActionType, FlowRunStatus, flowStructureUtil, Permission, PrincipalType } from '@activepieces/shared'
import { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { ProjectResourceType } from '../core/security/authorization/common'
import { securityAccess } from '../core/security/authorization/fastify-security'
import { FlowRunEntity } from '../flows/flow-run/flow-run-entity'
import { flowRunService } from '../flows/flow-run/flow-run-service'
import { resumeService } from '../flows/flow-run/waitpoint/resume-service'
import { waitpointService } from '../flows/flow-run/waitpoint/waitpoint-service'
import { flowVersionService } from '../flows/flow-version/flow-version.service'
import { owner } from './ownership'

const params = z.object({ id: z.string().min(1) })

export const questions: FastifyPluginAsyncZod = async (app) => {
    app.get('/runs/:id/question', {
        config: { security: securityAccess.project([PrincipalType.USER], Permission.READ_RUN, { type: ProjectResourceType.TABLE, tableName: FlowRunEntity }) },
        schema: { params, response: { 200: z.object({ question: z.object({ id: z.string(), step: z.string(), text: z.string() }).nullable() }) } },
    }, async (request) => {
        const run = await flowRunService(request.log).getOneOrThrow({ id: request.params.id, projectId: request.projectId })
        if (run.status !== FlowRunStatus.PAUSED) return { question: null }
        const point = await waitpointService(request.log).getByFlowRunId(run.id)
        if (!point) return { question: null }
        const version = await flowVersionService(request.log).getOneOrThrow(run.flowVersionId)
        const step = flowStructureUtil.getStep(point.stepName, version.trigger)
        if (step?.type !== FlowActionType.PIECE || step.settings.pieceName !== '@activepieces/piece-veritly-data' || step.settings.actionName !== 'ask_person') return { question: null }
        const text = z.string().min(1).max(4000).parse(step.settings.input.question)
        return { question: { id: point.id, step: point.stepName, text } }
    })
    app.post('/runs/:id/answer', {
        config: { security: securityAccess.project([PrincipalType.USER], Permission.WRITE_FLOW, { type: ProjectResourceType.TABLE, tableName: FlowRunEntity }) },
        schema: { params, body: z.object({ question: z.string().min(1), answer: z.string().trim().min(1).max(4000) }).strict() },
    }, async (request) => {
        const run = await flowRunService(request.log).getOneOrThrow({ id: request.params.id, projectId: request.projectId })
        await owner(request, run.flowId)
        const result = await resumeService(request.log).resumeFromWaitpoint({ flowRunId: run.id, waitpointId: request.body.question, resumePayload: { body: { answer: request.body.answer } }, human: true })
        return { accepted: !result.stale }
    })
}
