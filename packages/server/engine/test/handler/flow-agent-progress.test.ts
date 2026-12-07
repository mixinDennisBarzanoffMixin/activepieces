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
        return new Response(JSON.stringify({ ...task, state: command.action === 'start' ? 'running' : 'failed', questions: [] }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetch)
    const result = await pieceExecutor.handle({
        action: buildPieceAction({ name: 'agent', pieceName: '@activepieces/piece-veritly-data', actionName: 'ai_agent', input: { query: 'query_receipt', prompt: 'Summarise the aggregate', timeout: 24 } }),
        executionState: FlowExecutorContext.empty(), constants: generateMockEngineConstants(),
    })
    expect(result.verdict.status).toBe(FlowRunStatus.FAILED)
    expect(result.steps.agent.status).toBe('FAILED')
    expect(result.steps.agent.errorMessage).toContain('AI could not finish')
    expect(result.steps.agent.output).toEqual({ ...task, state: 'failed', questions: [] })
    expect(result.steps.agent.input).toEqual({})
    expect(fetch).toHaveBeenCalledTimes(3)
})

it.each(['answer', 'timeout'])('checkpoints an AI question, then resumes the same task on %s', async (mode) => {
    const task = { id: '550e8400-e29b-41d4-a716-446655440000', session: 'session_question', message: 'message_question' }
    const question = { id: 'tool_question', text: 'Which label?', choices: ['Blue', 'Green'], answer: null, person: null }
    const commands: unknown[] = []
    vi.spyOn(pieceLoader, 'getPieceAndActionOrThrow').mockResolvedValue({ piece: veritlyData, pieceAction: agent })
    vi.spyOn(flowRunProgressReporter, 'createOutputContext').mockReturnValue({ update: async () => {} })
    vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: RequestInit) => {
        if (String(url).endsWith('/effects/attempt')) return Response.json({ kind: 'untracked' })
        if (String(url).endsWith('/waitpoints')) {
            expect(JSON.parse(String(init?.body))).toMatchObject({ type: 'WEBHOOK', stepName: 'agent' })
            return Response.json({ id: 'point_question', resumeUrl: 'http://localhost/resume' })
        }
        const command = JSON.parse(String(init?.body)).command
        commands.push(command)
        const answered = commands.some((item) => typeof item === 'object' && item !== null && Reflect.get(item, 'action') === 'answer')
        return Response.json({ ...task, state: answered ? 'succeeded' : 'running', questions: [{ ...question, ...(answered ? { answer: 'Green', person: 'runner' } : {}) }] })
    }))
    const action = buildPieceAction({ name: 'agent', pieceName: '@activepieces/piece-veritly-data', actionName: 'ai_agent', input: { query: 'query_receipt', prompt: 'Ask for a label', timeout: 24 } })
    const paused = await pieceExecutor.handle({ action, executionState: FlowExecutorContext.empty(), constants: generateMockEngineConstants() })
    expect(paused.verdict.status).toBe(FlowRunStatus.PAUSED)
    expect(paused.steps.agent.output).toMatchObject({ ...task, questions: [question] })
    const body = mode === 'answer' ? { question: question.id, answer: 'Green' } : { timeout: true }
    const resumed = await pieceExecutor.handle({ action, executionState: paused.setVerdict({ status: FlowRunStatus.RUNNING }), constants: generateMockEngineConstants({ resumePayload: { body } }) })
    if (mode === 'timeout') {
        expect(resumed.verdict.status).toBe(FlowRunStatus.FAILED)
        expect(resumed.steps.agent.errorMessage).toContain('did not answer the AI question before its timeout')
        expect(resumed.steps.agent.output).toMatchObject({ ...task, questions: [question] })
        expect(commands).toContainEqual({ action: 'cancel', id: task.id })
        expect(commands).not.toContainEqual(expect.objectContaining({ action: 'answer' }))
        return
    }
    expect(resumed.steps.agent.status).toBe('SUCCEEDED')
    expect(resumed.steps.agent.output).toMatchObject({ ...task, state: 'succeeded', questions: [{ answer: 'Green', person: 'runner' }] })
    expect(commands).toContainEqual({ action: 'answer', id: task.id, question: question.id, answer: 'Green' })
})
