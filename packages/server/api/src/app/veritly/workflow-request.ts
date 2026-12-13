import { type Principal, PrincipalType } from '@activepieces/shared'
import type { FastifyBaseLogger } from 'fastify'
import { denied } from './authority'

export type Runner = {
    flow: string
    run: string
    step: string
    slot: string
    claim: string
}

export function workerScope(log: FastifyBaseLogger, principal: Principal, step: string) {
    if (principal.type !== PrincipalType.ENGINE || principal.scope.kind !== 'flow') return denied()
    const scope = principal.scope
    return {
        log, project: principal.projectId, runner: {
            flow: scope.flowId, claim: principal.claim, step, slot: principal.id,
            run: scope.runId === undefined ? scope.flowVersionId : scope.runId,
        },
    }
}
