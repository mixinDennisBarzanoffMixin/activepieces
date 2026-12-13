import { z } from 'zod'
import { createHash } from 'node:crypto'
import { PrincipalType, FlowActionType, flowStructureUtil, FlowTriggerType } from '@activepieces/shared'
import { FastifyRequest } from 'fastify'
import { flowService } from '../flows/flow/flow.service'
import { flowVersionService } from '../flows/flow-version/flow-version.service'
import { denied } from './authority'

export async function scope(request: FastifyRequest, name: string, action: string, piece: string, trigger?: true | { fileId: string, sheetId: string }) {
    const principal = request.principal
    if (principal.type !== PrincipalType.ENGINE || principal.scope.kind !== 'flow') return denied()
    const flow = await flowService(request.log).getOneOrThrow({ id: principal.scope.flowId, projectId: principal.projectId })
    const version = await flowVersionService(request.log).getOneOrThrow(principal.scope.flowVersionId)
    if (version.flowId !== flow.id) return denied()
    const step = flowStructureUtil.getStep(name, version.trigger)
    const valid = step?.type === FlowActionType.PIECE
        ? !trigger && step.settings.pieceName === piece && step.settings.actionName === action
        : step?.type === FlowTriggerType.PIECE && trigger !== undefined
            && step.settings.pieceName === piece && step.settings.triggerName === action
            && (trigger === true || (step.settings.input.workbook_id === trigger.fileId && step.settings.input.sheet_id === trigger.sheetId))
    if (!valid) return denied()
    return {
        flow: flow.id, project: principal.projectId, version: version.id, claim: principal.claim,
        run: principal.scope.runId === undefined ? createHash('sha256').update(principal.id).digest('hex') : principal.scope.runId,
    }
}

export async function execution(request: FastifyRequest, action: string, piece: string) {
    const step = z.string().min(1).max(128).parse(request.headers['x-veritly-step'])
    const slot = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).parse(request.headers['x-veritly-slot'])
    const context = await scope(request, step, action, piece)
    return { ...context, step, slot }
}
