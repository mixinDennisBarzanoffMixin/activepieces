import { createHash } from 'node:crypto'
import { ActivepiecesError, apId, EngineResponseStatus, ErrorCode, FlowRunStatus, RunEnvironment, WorkerJobType } from '@activepieces/shared'
import { FastifyBaseLogger } from 'fastify'
import { QueryFailedError } from 'typeorm'
import { z } from 'zod'
import { flowService } from '../flows/flow/flow.service'
import { flowRunRepo } from '../flows/flow-run/flow-run-service'
import { runsMetadataQueue } from '../flows/flow-run/flow-runs-queue'
import { flowVersionService } from '../flows/flow-version/flow-version.service'
import { projectRepo } from '../project/project-repo'
import { engineResponseWatcher } from '../workers/engine-response-watcher'
import { InterceptorResult, InterceptorVerdict, JobInterceptor } from '../workers/job-queue/job-interceptor'
import { isUserInteractionJobData, jobQueue } from '../workers/job-queue/job-queue'
import { denied } from './authority'
import { binding } from './binding'
import { connections } from './connections'

const schema = z.object({
    flowId: z.string(),
    projectId: z.string(),
    jobType: z.string(),
    flowVersionId: z.string().optional(),
    flowVersionIdToRun: z.string().optional(),
    runEnvironment: z.enum([RunEnvironment.PRODUCTION, RunEnvironment.TESTING]).optional(),
    runId: z.string().optional(),
})

export const dispatch: JobInterceptor = {
    async preDispatch(input) {
        const data = schema.safeParse(input.jobData)
        if (!data.success) return { verdict: InterceptorVerdict.ALLOW }
        // Webhook jobs (AP's webhook piece and app webhooks) name their version differently.
        const target = data.data.jobType === WorkerJobType.EXECUTE_WEBHOOK ? data.data.flowVersionIdToRun : data.data.flowVersionId
        const admit = async () => {
            const flow = await flowService(input.log).getOneOrThrow({ id: data.data.flowId, projectId: data.data.projectId })
            if (!flow.ownerId || !target) return denied()
            const version = await flowVersionService(input.log).getFlowVersionOrThrow({ flowId: flow.id, versionId: target })
            if (version.flowId !== flow.id) return denied()
            const project = await projectRepo().findOneByOrFail({ id: flow.projectId })
            await connections.assert({ version, project: flow.projectId, platform: project.platformId, person: flow.ownerId })
            const grant = { flow: data.data.flowId, project: data.data.projectId, claim: input.token }
            if (data.data.runId !== undefined) return binding(input.log).admit({ ...grant, run: data.data.runId })
            await binding(input.log).permit({ ...grant, run: createHash('sha256').update(input.jobId).digest('hex'), step: 'dispatch', operation: 'dispatch' })
        }
        return admit().then<InterceptorResult>(() => ({ verdict: InterceptorVerdict.ALLOW })).catch<InterceptorResult>(async (err: unknown) => {
            if (!(err instanceof ActivepiecesError)) return { verdict: InterceptorVerdict.REJECT, delayInMs: 5000 }
            const message = reason(err)
            if (isUserInteractionJobData(input.jobData)) await engineResponseWatcher(input.log).publish(input.jobData.webserverId, input.jobData.requestId, {
                status: EngineResponseStatus.INTERNAL_ERROR,
                response: undefined,
                error: message,
            })
            await refuse({ log: input.log, job: data.data, version: target, message })
            return { verdict: InterceptorVerdict.DISCARD }
        })
    },
    async onJobFinished() {},
}

// A refused job is always visible: its run fails, or a failed run is recorded for a trigger that had none yet.
async function refuse({ log, job, version, message }: { log: FastifyBaseLogger, job: z.infer<typeof schema>, version: string | undefined, message: string }) {
    log.warn({ flowId: job.flowId, projectId: job.projectId, jobType: job.jobType, reason: message }, '[veritlyDispatch] Flow job refused')
    const failedStep = { name: 'trigger', displayName: 'Runner authorization', message }
    const finishTime = new Date().toISOString()
    if (job.runId) {
        await runsMetadataQueue(log).add({ id: job.runId, projectId: job.projectId, status: FlowRunStatus.FAILED, finishTime, failedStep })
        return
    }
    if (!version || (job.jobType !== WorkerJobType.EXECUTE_WEBHOOK && job.jobType !== WorkerJobType.EXECUTE_POLLING)) return
    await flowRunRepo().insert({
        id: apId(), projectId: job.projectId, flowId: job.flowId, flowVersionId: version,
        environment: job.runEnvironment === RunEnvironment.TESTING ? RunEnvironment.TESTING : RunEnvironment.PRODUCTION,
        status: FlowRunStatus.FAILED, finishTime, failedStep, failParentOnFailure: true, tags: [], logsFileId: null, attempt: 1,
    }).catch(async (err: unknown) => {
        // The job outlived its project, flow or version, so there is nothing to record a run against.
        if (!orphaned(err)) throw err
        await jobQueue(log).removeRepeatingJob({ flowVersionId: version })
        log.warn({ flowId: job.flowId, projectId: job.projectId, jobType: job.jobType }, '[veritlyDispatch] Flow job dropped: what it belongs to was deleted')
    })
}

// Every foreign key this insert can violate points at a parent of the run.
function orphaned(err: unknown) {
    if (!(err instanceof QueryFailedError)) return false
    const cause: unknown = err.driverError
    return typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === '23503'
}

function reason(err: ActivepiecesError) {
    if (err.error.code === ErrorCode.FLOW_OPERATION_INVALID) return err.error.params.message
    if (err.error.code === ErrorCode.AUTHORIZATION) return 'Refused: the person this flow runs as no longer has edit access to this workspace. An editor must save the flow to run it as themselves.'
    return 'Refused: this flow run could not be authorized. Save the flow and try again.'
}
