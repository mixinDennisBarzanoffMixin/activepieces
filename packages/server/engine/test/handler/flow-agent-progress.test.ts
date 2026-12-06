import { FlowRunStatus } from '@activepieces/shared'
import { veritlyData } from '../../../../pieces/community/veritly-data/src'
import { agent } from '../../../../pieces/community/veritly-data/src/lib/agent'
import { FlowExecutorContext } from '../../src/lib/handler/context/flow-execution-context'
import { pieceExecutor } from '../../src/lib/handler/piece-executor'
import { flowRunProgressReporter } from '../../src/lib/helper/flow-run-progress-reporter'
import { pieceLoader } from '../../src/lib/helper/piece-loader'
import { buildPieceAction, generateMockEngineConstants } from './test-helper'

afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

it('retains the native task receipt when an admitted AI task fails', async () => {
    const task = { id: '550e8400-e29b-41d4-a716-446655440000', session: 'session_progress', message: 'message_progress' }
    vi.spyOn(pieceLoader, 'getPieceAndActionOrThrow').mockResolvedValue({ piece: veritlyData, pieceAction: agent })
    vi.spyOn(flowRunProgressReporter, 'createOutputContext').mockReturnValue({ update: async () => {} })
    const fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
        if (String(url).endsWith('/effects/attempt')) return new Response(JSON.stringify({ kind: 'untracked' }), { status: 200 })
        const command = JSON.parse(String(init?.body)).command
        return new Response(JSON.stringify({ ...task, state: command.action === 'start' ? 'running' : 'failed' }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetch)
    const result = await pieceExecutor.handle({
        action: buildPieceAction({ name: 'agent', pieceName: '@activepieces/piece-veritly-data', actionName: 'ai_agent', input: { query: 'query_receipt', prompt: 'Summarise the aggregate' } }),
        executionState: FlowExecutorContext.empty(), constants: generateMockEngineConstants(),
    })
    expect(result.verdict.status).toBe(FlowRunStatus.FAILED)
    expect(result.steps.agent.status).toBe('FAILED')
    expect(result.steps.agent.errorMessage).toContain('AI could not finish')
    expect(result.steps.agent.output).toEqual({ ...task, state: 'running' })
    expect(result.steps.agent.input).toEqual({})
    expect(fetch).toHaveBeenCalledTimes(3)
})
