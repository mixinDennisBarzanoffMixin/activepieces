import { LATEST_JOB_DATA_SCHEMA_VERSION, PrincipalType, RunEnvironment, WebhookJobData, WorkerJobType } from '@activepieces/shared'
import type { FastifyBaseLogger } from 'fastify'
import { expect, it } from 'vitest'
import { scope } from '../../../../src/app/workers/job-queue/engine-scope'
import { workerScope } from '../../../../src/app/veritly/workflow-request'

it('keeps webhook jobs bound to the selected version and rejects system jobs', () => {
    const job = WebhookJobData.parse({
        schemaVersion: LATEST_JOB_DATA_SCHEMA_VERSION, jobType: WorkerJobType.EXECUTE_WEBHOOK,
        projectId: 'launch', platformId: 'platform', flowId: 'flow', flowVersionIdToRun: 'published',
        payload: { type: 'inline', value: {} }, requestId: 'request', execute: true,
        saveSampleData: false, runEnvironment: RunEnvironment.PRODUCTION,
    })
    const log = {} as FastifyBaseLogger
    const principal = {
        type: PrincipalType.ENGINE as const, id: 'job', claim: 'claim',
        scope: scope(job), projectId: job.projectId, platform: { id: job.platformId },
    }
    expect(workerScope(log, principal, 'trigger').runner).toEqual({
        flow: 'flow', run: 'published', slot: 'job', claim: 'claim', step: 'trigger',
    })
    expect(() => workerScope(log, { ...principal, scope: { kind: 'system' } }, 'trigger')).toThrow()
})
