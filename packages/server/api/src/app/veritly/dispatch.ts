import { createHash } from 'node:crypto'
import { ActivepiecesError, EngineResponseStatus, FlowRunStatus } from '@activepieces/shared'
import { z } from 'zod'
import { flowService } from '../flows/flow/flow.service'
import { runsMetadataQueue } from '../flows/flow-run/flow-runs-queue'
import { flowVersionService } from '../flows/flow-version/flow-version.service'
import { projectRepo } from '../project/project-repo'
import { engineResponseWatcher } from '../workers/engine-response-watcher'
import { InterceptorResult, InterceptorVerdict, JobInterceptor } from '../workers/job-queue/job-interceptor'
import { isUserInteractionJobData } from '../workers/job-queue/job-queue'
import { denied } from './authority'
import { binding } from './binding'
import { connections } from './connections'

const schema = z.object({ flowId: z.string(), projectId: z.string(), flowVersionId: z.string().optional(), runId: z.string().optional() })

export const dispatch: JobInterceptor = {
    async preDispatch(input) {
        const data = schema.safeParse(input.jobData)
        if (!data.success) return { verdict: InterceptorVerdict.ALLOW }
        const admit = async () => {
            const flow = await flowService(input.log).getOneOrThrow({ id: data.data.flowId, projectId: data.data.projectId })
            if (!flow.ownerId || !data.data.flowVersionId) return denied()
            const version = await flowVersionService(input.log).getFlowVersionOrThrow({ flowId: flow.id, versionId: data.data.flowVersionId })
            if (version.flowId !== flow.id) return denied()
            const project = await projectRepo().findOneByOrFail({ id: flow.projectId })
            await connections.assert({ version, project: flow.projectId, platform: project.platformId, person: flow.ownerId })
            return binding(input.log).permit({
                flow: data.data.flowId,
                project: data.data.projectId,
                run: data.data.runId === undefined ? createHash('sha256').update(input.jobId).digest('hex') : data.data.runId,
                claim: input.token,
                step: 'dispatch',
                operation: 'dispatch',
            })
        }
        return admit().then<InterceptorResult>(() => ({ verdict: InterceptorVerdict.ALLOW })).catch<InterceptorResult>(async (err: unknown) => {
            if (!(err instanceof ActivepiecesError)) return { verdict: InterceptorVerdict.REJECT, delayInMs: 5000 }
            if (isUserInteractionJobData(input.jobData)) await engineResponseWatcher(input.log).publish(input.jobData.webserverId, input.jobData.requestId, {
                status: EngineResponseStatus.INTERNAL_ERROR,
                response: undefined,
                error: 'The flow owner must reconnect with current workspace access before testing this step.',
            })
            if (data.data.runId) await runsMetadataQueue(input.log).add({
                id: data.data.runId,
                projectId: data.data.projectId,
                status: FlowRunStatus.FAILED,
                finishTime: new Date().toISOString(),
                failedStep: { name: 'trigger', displayName: 'Owner authorization', message: 'The owner must publish this flow with current workspace access before retrying.' },
            })
            return { verdict: InterceptorVerdict.DISCARD }
        })
    },
    async onJobFinished() {},
}
