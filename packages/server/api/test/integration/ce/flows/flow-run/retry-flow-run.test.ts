import { FileCompression, FileType, FlowRetryStrategy, FlowRunStatus, FlowVersionState, RunEnvironment } from '@activepieces/shared'
import { FastifyInstance } from 'fastify'
import { createTestContext, TestContext } from '../../../../helpers/test-context'
import { setupTestEnvironment, teardownTestEnvironment } from '../../../../helpers/test-setup'
import { createMockFlow, createMockFlowRun, createMockFlowVersion } from '../../../../helpers/mocks'
import { db } from '../../../../helpers/db'
import { fileService } from '../../../../../src/app/file/file.service'
import { flowRunService } from '../../../../../src/app/flows/flow-run/flow-run-service'

// The native grant issuer is covered by the Rust bridge tests; this suite uses
// the real CE database, journals and queue to verify retry persistence.
vi.mock('../../../../../src/app/veritly/binding', () => ({ binding: () => ({ permit: async () => 'grant' }) }))

let app: FastifyInstance
let ctx: TestContext

beforeAll(async () => {
    app = await setupTestEnvironment()
})

afterAll(async () => {
    await teardownTestEnvironment()
})

beforeEach(async () => {
    ctx = await createTestContext(app)
})

async function createFailedFlowRun(params: {
    projectId: string
    startTime?: string
    finishTime?: string
}) {
    const flow = createMockFlow({ projectId: params.projectId })
    await db.save('flow', flow)

    const flowVersion = createMockFlowVersion({
        flowId: flow.id,
        state: FlowVersionState.LOCKED,
    })
    await db.save('flow_version', flowVersion)

    const flowRun = createMockFlowRun({
        projectId: params.projectId,
        flowId: flow.id,
        flowVersionId: flowVersion.id,
        status: FlowRunStatus.FAILED,
        environment: RunEnvironment.PRODUCTION,
        startTime: params.startTime,
        finishTime: params.finishTime,
    })
    const journal = Buffer.from(JSON.stringify({ executionState: { steps: { trigger: { type: 'EMPTY', status: 'SUCCEEDED', input: {}, output: {} } }, tags: [] } }))
    const file = await fileService(app.log).save({ projectId: params.projectId, platformId: ctx.platform.id, type: FileType.FLOW_RUN_LOG, data: journal, size: journal.byteLength, compression: FileCompression.NONE })
    flowRun.logsFileId = file.id
    await db.save('flow_run', flowRun)

    return { flow, flowVersion, flowRun }
}

describe('Retry flow run', () => {
    it('creates one linked attempt and preserves the failed run and its journal', async () => {
        const { flowRun } = await createFailedFlowRun({
            projectId: ctx.project.id,
        })

        const next = await flowRunService(app.log).retry({
            flowRunId: flowRun.id,
            strategy: FlowRetryStrategy.FROM_FAILED_STEP,
            projectId: ctx.project.id,
        })

        expect(next.id).not.toBe(flowRun.id)
        expect(next).toMatchObject({ attempt: 2, attemptRoot: flowRun.id, retryOf: flowRun.id, status: FlowRunStatus.QUEUED })
        expect(next.logsFileId).not.toBe(flowRun.logsFileId)
        const original = await db.findOneByOrFail<{ status: string, logsFileId: string }>('flow_run', { id: flowRun.id })
        expect(original).toMatchObject({ status: FlowRunStatus.FAILED, logsFileId: flowRun.logsFileId })
        const copy = await fileService(app.log).getDataOrThrow({ projectId: ctx.project.id, fileId: next.logsFileId, type: FileType.FLOW_RUN_LOG })
        const source = await fileService(app.log).getDataOrThrow({ projectId: ctx.project.id, fileId: flowRun.logsFileId, type: FileType.FLOW_RUN_LOG })
        expect(copy.data.equals(source.data)).toBe(true)
        const duplicate = await flowRunService(app.log).retry({ flowRunId: flowRun.id, strategy: FlowRetryStrategy.FROM_FAILED_STEP, projectId: ctx.project.id })
        expect(duplicate.id).toBe(next.id)
    })

    it('keeps the original timing and starts the next attempt without old timing', async () => {
        const originalStartTime = new Date('2020-01-01T00:00:00.000Z').toISOString()
        const originalFinishTime = new Date('2020-01-01T00:05:00.000Z').toISOString()
        const { flowRun } = await createFailedFlowRun({
            projectId: ctx.project.id,
            startTime: originalStartTime,
            finishTime: originalFinishTime,
        })

        const next = await flowRunService(app.log).retry({
            flowRunId: flowRun.id,
            strategy: FlowRetryStrategy.FROM_FAILED_STEP,
            projectId: ctx.project.id,
        })

        const original = await db.findOneByOrFail<{ startTime: Date, finishTime: Date }>('flow_run', { id: flowRun.id })
        expect(new Date(original.startTime).toISOString()).toBe(originalStartTime)
        expect(new Date(original.finishTime).toISOString()).toBe(originalFinishTime)
        expect(next.startTime).toBeNull()
        expect(next.finishTime).toBeNull()
    })

    it('should retry on latest version and create a new run', async () => {
        const { flowRun } = await createFailedFlowRun({
            projectId: ctx.project.id,
        })

        const next = await flowRunService(app.log).retry({
            flowRunId: flowRun.id,
            strategy: FlowRetryStrategy.ON_LATEST_VERSION,
            projectId: ctx.project.id,
        })

        expect(next.id).not.toBe(flowRun.id)
        expect(next.flowId).toBe(flowRun.flowId)
    })

    it('rejects a missing run', async () => {
        await expect(flowRunService(app.log).retry({
            flowRunId: 'non-existent-id',
            strategy: FlowRetryStrategy.FROM_FAILED_STEP,
            projectId: ctx.project.id,
        })).rejects.toThrow()
    })
})
