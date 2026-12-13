import { FlowActionType, FlowTriggerType, PrincipalType } from '@activepieces/shared'
import type { FastifyRequest } from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import { execution, scope } from '../../../../src/app/veritly/execution'

const piece = '@activepieces/piece-veritly-data'
const flow = vi.hoisted(() => vi.fn())
const version = vi.hoisted(() => vi.fn())
vi.mock('../../../../src/app/flows/flow/flow.service', () => ({ flowService: () => ({ getOneOrThrow: flow }) }))
vi.mock('../../../../src/app/flows/flow-version/flow-version.service', () => ({ flowVersionService: () => ({ getOneOrThrow: version }) }))

function request() {
    return {
        headers: { 'x-veritly-step': 'step_1', 'x-veritly-slot': 'iteration_1' },
        principal: { type: PrincipalType.ENGINE, projectId: 'private', claim: 'claim', id: 'run',
            scope: { kind: 'flow', flowId: 'flow', flowVersionId: 'version', runId: 'run' } },
    } as unknown as FastifyRequest
}

describe('native reads', () => {
    it('binds the signed engine project, flow and run to the saved action', async () => {
        flow.mockResolvedValue({ id: 'flow' })
        version.mockResolvedValue({ id: 'version', flowId: 'flow', trigger: {
            name: 'trigger', type: FlowTriggerType.EMPTY, nextAction: {
                name: 'step_1', type: FlowActionType.PIECE, settings: { pieceName: piece, actionName: 'list_datasets' },
            },
        } })
        expect(await execution(request(), 'list_datasets', piece)).toMatchObject({
            project: 'private', run: 'run', claim: 'claim', flow: 'flow', step: 'step_1', slot: 'iteration_1',
        })
        expect(flow).toHaveBeenCalledWith({ id: 'flow', projectId: 'private' })
        await expect(execution(request(), 'get_job', piece)).rejects.toThrow()
        await expect(execution(request(), 'list_datasets', 'other')).rejects.toThrow()
        version.mockResolvedValueOnce({ id: 'version', flowId: 'other' })
        await expect(execution(request(), 'list_datasets', piece)).rejects.toThrow()
    })

    it('authorizes the saved data threshold trigger independently of Office', async () => {
        flow.mockResolvedValue({ id: 'flow' })
        version.mockResolvedValue({ id: 'version', flowId: 'flow', trigger: {
            name: 'trigger', type: FlowTriggerType.PIECE, settings: { pieceName: piece, triggerName: 'threshold' },
        } })
        await expect(scope(request(), 'trigger', 'threshold', piece, true)).resolves.toMatchObject({ flow: 'flow' })
        await expect(scope(request(), 'trigger', 'threshold', piece)).rejects.toThrow()
    })

    it('limits webhook registration to the saved workbook, sheet and event', async () => {
        const office = '@activepieces/piece-veritly-office'
        flow.mockResolvedValue({ id: 'flow' })
        version.mockResolvedValue({ id: 'version', flowId: 'flow', trigger: {
            name: 'trigger', type: FlowTriggerType.PIECE, settings: {
                pieceName: office, triggerName: 'row_changed', input: { workbook_id: 'file', sheet_id: 'sheet' },
            },
        } })
        const target = { fileId: 'file', sheetId: 'sheet' }
        await expect(scope(request(), 'trigger', 'row_changed', office, target)).resolves.toMatchObject({ flow: 'flow' })
        await expect(scope(request(), 'trigger', 'new_row_added', office, target)).rejects.toThrow()
        await expect(scope(request(), 'trigger', 'row_changed', office, { ...target, fileId: 'other' })).rejects.toThrow()
        await expect(scope(request(), 'trigger', 'row_changed', office, { ...target, sheetId: 'other' })).rejects.toThrow()
    })

    it('rejects missing execution details before loading any project', async () => {
        flow.mockClear()
        const input = request()
        delete input.headers['x-veritly-slot']
        await expect(execution(input, 'list_datasets', piece)).rejects.toThrow()
        expect(flow).not.toHaveBeenCalled()
    })
})
