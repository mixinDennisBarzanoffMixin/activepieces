import { EngineScope, JobData, WorkerJobType } from '@activepieces/shared'

// Issuance and live lease validation must resolve the same saved version.
export function scope(job: JobData): EngineScope {
    if (job.jobType === WorkerJobType.EXECUTE_WEBHOOK) {
        return { kind: 'flow', flowId: job.flowId, flowVersionId: job.flowVersionIdToRun }
    }
    if (!('flowId' in job) || !('flowVersionId' in job)) return { kind: 'system' }
    return {
        kind: 'flow', flowId: job.flowId, flowVersionId: job.flowVersionId,
        ...('runId' in job ? { runId: job.runId } : {}),
    }
}
