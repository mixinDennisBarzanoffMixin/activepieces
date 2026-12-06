import {
    apId, ExecuteFlowJobData, ExecutionType, Flow, FlowRun, FlowRunStatus, FlowVersion,
    LATEST_JOB_DATA_SCHEMA_VERSION, RunEnvironment, StreamStepProgress, WorkerJobType,
} from '@activepieces/shared'
import { EntityManager } from 'typeorm'
import { databaseConnection } from '../../database/database-connection'
import { FlowRunEntity } from '../../flows/flow-run/flow-run-entity'
import { jobQueue, JobType } from '../../workers/job-queue/job-queue'
import { Outbox } from '../outbox'
import { DeliveryEntity, EventEntity } from './entity'

export const ingressOutbox = new Outbox({
    table: 'veritly_flow_outbox',
    db: databaseConnection,
    enqueue: (job, id, log) => jobQueue(log).add({ id, type: JobType.ONE_TIME, data: job }),
    async failed(tx, run) {
        await tx.getRepository(FlowRunEntity).update({ id: run, status: FlowRunStatus.QUEUED }, {
            status: FlowRunStatus.INTERNAL_ERROR, finishTime: new Date().toISOString(),
        })
    },
    async prune(tx, before) {
        await tx.query(`DELETE FROM veritly_flow_event WHERE id IN (
            SELECT event.id FROM veritly_flow_event event
            WHERE event.created<$1 AND NOT EXISTS (
                SELECT 1 FROM veritly_flow_outbox delivery WHERE delivery."runId"=event."runId" AND delivery.state='pending')
            ORDER BY event.created LIMIT 1000)`, [before])
    },
})

/** Caller holds the flow lock and verifies its current published trigger. */
export async function enqueue(tx: EntityManager, input: { flow: Flow, version: FlowVersion, platform: string, event: string }) {
    const prior = await tx.getRepository(EventEntity).findOneBy({ flowId: input.flow.id, event: input.event })
    if (prior) return { runId: prior.runId, duplicate: true }
    const now = new Date().toISOString()
    const run: Omit<FlowRun, 'steps'> = {
        id: apId(), created: now, updated: now, projectId: input.flow.projectId, flowId: input.flow.id,
        flowVersionId: input.version.id, environment: RunEnvironment.PRODUCTION, status: FlowRunStatus.QUEUED,
        parentRunId: undefined, failParentOnFailure: true, stepNameToTest: undefined, tags: [],
        triggeredBy: undefined, logsFileId: null, attempt: 1,
    }
    const id = apId()
    const job = ExecuteFlowJobData.parse({
        schemaVersion: LATEST_JOB_DATA_SCHEMA_VERSION, workerHandlerId: null, projectId: run.projectId,
        platformId: input.platform, environment: RunEnvironment.PRODUCTION, flowId: run.flowId, runId: run.id,
        jobType: WorkerJobType.EXECUTE_FLOW, flowVersionId: run.flowVersionId,
        payload: { type: 'inline', value: { id, event: input.event } }, streamStepProgress: StreamStepProgress.NONE,
        logsFileId: apId(), traceContext: {}, executionType: ExecutionType.BEGIN, executeTrigger: false,
    })
    await tx.getRepository(FlowRunEntity).insert(run)
    await tx.getRepository(EventEntity).insert({ id, flowId: run.flowId, event: input.event, runId: run.id })
    await tx.getRepository(DeliveryEntity).insert({
        id: apId(), runId: run.id, state: 'pending', failure: null, job, attempts: 0, availableAt: now,
        leaseToken: null, leaseExpiresAt: null, deliveredAt: null, terminalAt: null,
    })
    return { runId: run.id, duplicate: false }
}
