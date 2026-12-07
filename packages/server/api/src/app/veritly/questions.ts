import { FlowRunStatus, flowStructureUtil, Permission, PrincipalType } from '@activepieces/shared'
import { strict } from '@veritly/contracts/zod'
import { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { ProjectResourceType } from '../core/security/authorization/common'
import { securityAccess } from '../core/security/authorization/fastify-security'
import { flowService } from '../flows/flow/flow.service'
import { FlowRunEntity } from '../flows/flow-run/flow-run-entity'
import { flowRunService } from '../flows/flow-run/flow-run-service'
import { resumeService } from '../flows/flow-run/waitpoint/resume-service'
import { waitpointService } from '../flows/flow-run/waitpoint/waitpoint-service'
import { flowVersionService } from '../flows/flow-version/flow-version.service'
import { SystemJobName } from '../helper/system-jobs/common'
import { systemJobHandlers } from '../helper/system-jobs/job-handlers'
import { authority, denied } from './authority'
import { human } from './human'
import { owner } from './ownership'

const params = z.object({ id: z.string().min(1) })

export const questions: FastifyPluginAsyncZod = async (app) => {
    systemJobHandlers.registerJobHandler(SystemJobName.HUMAN_WAIT_TIMEOUT, async (input) => {
        await resumeService(app.log).resumeFromWaitpoint({ flowRunId: input.flowRunId, waitpointId: input.waitpointId, resumePayload: { body: { timeout: true } }, human: true })
    })
    app.get('/runs/:id/question', {
        config: { security: securityAccess.project([PrincipalType.USER], Permission.READ_RUN, { type: ProjectResourceType.TABLE, tableName: FlowRunEntity }) },
        schema: { params, response: { 200: z.object({ question: z.object({ id: z.string(), step: z.string(), text: z.string(), choices: z.array(z.string()) }).nullable() }) } },
    }, async (request) => {
        const run = await flowRunService(request.log).getOneOrThrow({ id: request.params.id, projectId: request.projectId })
        if (run.status !== FlowRunStatus.PAUSED) return { question: null }
        const point = await waitpointService(request.log).getByFlowRunId(run.id)
        if (!point) return { question: null }
        const version = await flowVersionService(request.log).getOneOrThrow(run.flowVersionId)
        const step = flowStructureUtil.getStep(point.stepName, version.trigger)
        if (!human(step)) return { question: null }
        if (step.settings.actionName === 'ai_agent') {
            const populated = await flowRunService(request.log).getOnePopulatedOrThrow({ id: run.id, projectId: run.projectId })
            const task = strict.WorkflowAgentStatus.parse(populated.steps?.[point.stepName]?.output)
            const question = task.questions.find((question) => question.answer === null)
            if (!question) return { question: null }
            return { question: { id: point.id, step: point.stepName, text: question.text, choices: question.choices } }
        }
        const text = z.string().min(1).max(4000).parse(step.settings.input.question)
        return { question: { id: point.id, step: point.stepName, text, choices: [] } }
    })
    app.post('/runs/:id/answer', {
        config: { security: securityAccess.project([PrincipalType.USER], Permission.WRITE_FLOW, { type: ProjectResourceType.TABLE, tableName: FlowRunEntity }) },
        schema: { params, body: z.object({ question: z.string().min(1), answer: z.string().trim().min(1).max(4000) }).strict() },
    }, async (request) => {
        const run = await flowRunService(request.log).getOneOrThrow({ id: request.params.id, projectId: request.projectId })
        await owner(request, run.flowId)
        const flow = await flowService(request.log).getOneOrThrow({ id: run.flowId, projectId: run.projectId })
        const actors = z.object({ veritly: z.object({ actors: z.record(z.string(), z.string()) }) }).parse(flow.metadata).veritly.actors
        if (actors[run.flowVersionId] !== authority.scope(request.principal).person) return denied()
        const point = await waitpointService(request.log).getByFlowRunId(run.id)
        if (!point || point.id !== request.body.question || (point.resumeDateTime && Date.parse(point.resumeDateTime) <= Date.now())) return { accepted: false }
        const populated = await flowRunService(request.log).getOnePopulatedOrThrow({ id: run.id, projectId: run.projectId })
        const task = strict.WorkflowAgentStatus.safeParse(populated.steps?.[point.stepName]?.output)
        const question = task.success ? task.data.questions.find((question) => question.answer === null)?.id : undefined
        const result = await resumeService(request.log).resumeFromWaitpoint({ flowRunId: run.id, waitpointId: request.body.question, resumePayload: { body: { answer: request.body.answer, question } }, human: true })
        return { accepted: !result.stale }
    })
}
