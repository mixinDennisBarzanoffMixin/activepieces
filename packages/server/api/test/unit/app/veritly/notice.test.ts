import { FlowRunStatus } from '@activepieces/shared'
import { describe, expect, it } from 'vitest'
import { strict } from '@veritly/contracts/zod'
import { failure } from '../../../../src/app/veritly/notice'

describe('flow notification projection', () => {
    it.each(['tls', 'network', 'warehouse'] as const)('keeps the typed %s source cause without provider text', (code) => {
        const output = failure({ status: FlowRunStatus.FAILED, failedStep: { displayName: 'Refresh data', http: 502, code } })
        expect(output).toEqual({ step: 'Refresh data', reason: code })
        expect(strict.FlowNotice.parse({ flow: 'flow', credential: 'a'.repeat(64), run: 'run', path: '/test.auto', state: 'failed', updated: 1, failure: output }).failure).toEqual(output)
    })
    it('publishes the step and typed reason without provider content', () => {
        const output = failure({ status: FlowRunStatus.FAILED, failedStep: {
            name: 'write', displayName: 'Write to Sheet', http: 404,
            message: JSON.stringify({ __apErrorVersion: 1, status: 404, message: 'private password and rows', responseBody: { secret: 'private' }, requestUrl: 'https://private.invalid' }),
        } })
        expect(output).toEqual({ step: 'Write to Sheet', reason: 'missing' })
        expect(strict.FlowNotice.parse({ flow: 'flow', credential: 'a'.repeat(64), run: 'run', path: '/test.auto', state: 'failed', updated: 1, failure: output }).failure).toEqual(output)
    })

    it('retains the typed reason when the log message was truncated mid-JSON', () => {
        expect(failure({ status: FlowRunStatus.FAILED, failedStep: { name: 'step', displayName: 'Request', http: 404, message: '{"private":"truncated' } })).toEqual({ step: 'Request', reason: 'missing' })
    })

    it('does not interpret untyped provider strings as public failure reasons', () => {
        expect(failure({ status: FlowRunStatus.FAILED, failedStep: { name: 'step', displayName: 'Task', message: '404 password rejected PRIVATE' } })).toEqual({ step: 'Task', reason: 'step' })
        expect(failure({ status: FlowRunStatus.TIMEOUT })).toEqual({ step: 'Flow', reason: 'timeout' })
    })

    it('bounds step names by characters and removes controls', () => {
        expect(failure({ status: FlowRunStatus.FAILED, failedStep: { name: 'step', displayName: `\n${'é'.repeat(60)}`, message: '' } }).step).toBe('é'.repeat(48))
        expect(() => failure({ status: FlowRunStatus.FAILED, failedStep: { name: 'step', displayName: '\n' } })).toThrow()
    })
})
