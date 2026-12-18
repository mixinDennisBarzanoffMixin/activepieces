import { createAction, Property } from '@activepieces/pieces-framework'
import { decodeRouteResponse } from '@veritly/contracts/client'
import type { WorkflowAgentCommand } from '@veritly/contracts'
import { ExecutionType } from '@activepieces/shared'
import { z } from 'zod'

/** Each control call (start, read, answer, cancel). The first one starts the AI chat, which on a cold server takes longer than a read. */
export const CALL_DEADLINE = 60_000

export const agent = createAction({
    name: 'ai_agent',
    displayName: 'AI Agent',
    description: 'Analyse a query with the flow owner’s in-app AI, permissions and workspace credits.',
    redact: true,
    props: {
        query: Property.ShortText({ displayName: 'Query Receipt', required: true }),
        prompt: Property.LongText({ displayName: 'Task', required: true }),
        timeout: Property.Number({ displayName: 'Answer timeout (hours)', required: true, defaultValue: 24 }),
    },
    async run(ctx) {
        const call = async (command: WorkflowAgentCommand) => {
            const ctrl = new AbortController()
            const timer = setTimeout(() => ctrl.abort(), CALL_DEADLINE)
            const res = await fetch(new URL('v1/veritly/worker/agents', ctx.server.apiUrl.endsWith('/') ? ctx.server.apiUrl : `${ctx.server.apiUrl}/`), {
                method: 'POST', redirect: 'error', signal: ctrl.signal,
                headers: { authorization: `Bearer ${ctx.server.token}`, 'content-type': 'application/json' },
                body: JSON.stringify({ step: ctx.step.name, slot: ctx.run.slot, command }),
            }).finally(() => clearTimeout(timer))
            if (!res.ok) throw new Error('AI could not finish. Check the owner’s access, workspace credits and linked chat, then retry.')
            return decodeRouteResponse('server', 'workflow_agent', res.status, await res.text())
        }
        const hours = z.number().positive().max(168).parse(ctx.propsValue.timeout)
        const task = await call({ action: 'start', query: ctx.propsValue.query, prompt: ctx.propsValue.prompt })
        await ctx.output.update({ data: task })
        if (ctx.executionType === ExecutionType.RESUME) {
            const resume = z.object({ answer: z.string().optional(), question: z.string().optional(), timeout: z.boolean().optional() }).parse(ctx.resumePayload.body)
            if (resume.timeout) {
                await call({ action: 'cancel', id: task.id })
                throw new Error('The runner did not answer the AI question before its timeout.')
            }
            if (!resume.answer || !resume.question) throw new Error('The AI question answer is missing.')
            await call({ action: 'answer', id: task.id, question: resume.question, answer: resume.answer })
        }
        const end = Date.now() + 300_000
        const wait = async (): Promise<typeof task> => {
            const state = await call({ action: 'read', id: task.id })
            await ctx.output.update({ data: state })
            const question = state.questions.find((question) => question.answer === null)
            if (question) {
                const point = await ctx.run.createWaitpoint({ type: 'WEBHOOK', resumeDateTime: new Date(Date.now() + hours * 3600_000).toISOString() })
                ctx.run.waitForWaitpoint(point.id)
                return state
            }
            if (state.state === 'succeeded') return state
            if (state.state === 'failed' || state.state === 'cancelled') throw new Error('AI could not finish. Open its chat to review the error, then retry.')
            if (Date.now() >= end) throw new Error('AI is still working. Open its chat to review progress before retrying.')
            await new Promise((resolve) => setTimeout(resolve, 1000))
            return wait()
        }
        return task.state === 'succeeded' ? task : wait()
    },
})
