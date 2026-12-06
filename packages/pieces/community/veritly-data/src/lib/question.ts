import { createAction, Property } from '@activepieces/pieces-framework'
import { ExecutionType } from '@activepieces/shared'
import { z } from 'zod'

export const question = createAction({
    name: 'ask_person',
    displayName: 'Ask a person',
    description: 'Wait for the flow runner to answer in the run timeline.',
    redact: true,
    props: {
        question: Property.LongText({ displayName: 'Question', required: true }),
    },
    async run(ctx) {
        if (ctx.executionType === ExecutionType.RESUME) return z.object({ answer: z.string().min(1).max(4000) }).parse(ctx.resumePayload.body)
        const point = await ctx.run.createWaitpoint({ type: 'WEBHOOK' })
        ctx.run.waitForWaitpoint(point.id)
        return { waiting: true }
    },
})
