import { FlowRun, FlowRunStatus } from '@activepieces/shared'
import type { FlowFailure, FlowFailureReason, FlowNotice } from '@veritly/contracts'

export function failure(run: Run): FlowFailure {
    const step = run.failedStep ? Array.from(run.failedStep.displayName.replace(/\p{Cc}/gu, ' ').trim()).slice(0, 48).join('') : 'Flow'
    if (!step) throw new Error('Failed step has no display name')
    return { step, reason: reason(run) }
}

function reason(run: Run): FlowFailureReason {
    if (run.status === FlowRunStatus.TIMEOUT) return 'timeout'
    if (run.status === FlowRunStatus.QUOTA_EXCEEDED) return 'quota'
    if (run.status === FlowRunStatus.MEMORY_LIMIT_EXCEEDED) return 'memory'
    if (run.status === FlowRunStatus.LOG_SIZE_EXCEEDED) return 'log_limit'
    if (run.status === FlowRunStatus.INTERNAL_ERROR) return 'internal'
    if (run.failedStep?.code === 'tls') return 'tls'
    if (run.failedStep?.code === 'network') return 'network'
    if (run.failedStep?.code === 'warehouse') return 'warehouse'
    // Only the typed status is public metadata. Messages, bodies, URLs and logs can contain secrets or rows.
    const status = run.failedStep?.http
    if (status === 400 || status === 422) return 'rejected'
    if (status === 401) return 'authentication'
    if (status === 403) return 'denied'
    if (status === 404 || status === 410) return 'missing'
    if (status === 409 || status === 412) return 'conflict'
    if (status === 429) return 'throttled'
    if (status === 408 || status === 504) return 'timeout'
    if (status && status >= 500 && status <= 599) return 'unavailable'
    return 'step'
}

type Run = { status: FlowRunStatus, failedStep?: Pick<NonNullable<FlowRun['failedStep']>, 'displayName' | 'http' | 'code'> | null }
export type Payload = Omit<FlowNotice, 'credential' | 'failure'> & { fault?: Run }
