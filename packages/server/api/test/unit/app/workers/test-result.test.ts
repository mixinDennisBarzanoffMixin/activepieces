import { FlowRunStatus, StepRunResponse, StreamStepProgress } from '@activepieces/shared'
import { describe, expect, it } from 'vitest'
import { testResult } from '../../../../src/app/workers/rpc/test-result'

const input = {
    jobId: 'job',
    claim: 'claim',
    runId: 'run',
    projectId: 'project',
    stepNameToTest: 'code',
    streamStepProgress: StreamStepProgress.WEBSOCKET,
}

describe('step test completion', () => {
    it.each([FlowRunStatus.INTERNAL_ERROR, FlowRunStatus.FAILED, FlowRunStatus.TIMEOUT, FlowRunStatus.MEMORY_LIMIT_EXCEEDED, FlowRunStatus.LOG_SIZE_EXCEEDED, FlowRunStatus.CANCELED])('finishes %s even when the engine produced no step output', (status) => {
        const response = testResult.response({ ...input, status })
        expect(StepRunResponse.parse(response)).toMatchObject({
            runId: 'run',
            success: false,
        })
        expect(response?.standardError).toContain('Test it again')
    })
    it('does not complete an active test or an ordinary flow', () => {
        expect(testResult.response({ ...input, status: FlowRunStatus.RUNNING })).toBeUndefined()
        expect(
            testResult.response({
                ...input,
                stepNameToTest: undefined,
                status: FlowRunStatus.FAILED,
            })
        ).toBeUndefined()
    })
    it('preserves the engine result', () => {
        const response = {
            runId: 'run',
            success: true,
            input: {},
            output: 42,
            standardOutput: '',
            standardError: '',
        }
        expect(
            testResult.response({
                ...input,
                status: FlowRunStatus.SUCCEEDED,
                stepResponse: response,
            })
        ).toBe(response)
    })
})
