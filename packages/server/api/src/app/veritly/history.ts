import { PopulatedFlow } from '@activepieces/shared'
import { FastifyBaseLogger } from 'fastify'
import { z } from 'zod'
import { flowRepo } from '../flows/flow/flow.repo'
import { binding } from './binding'

const schema = z
    .object({
        projectId: z.string(),
        creatorUserId: z.string(),
        path: z.string(),
        history: z.record(z.string(), z.string()).optional(),
    })
    .passthrough()

export const history = (log: FastifyBaseLogger) => ({
    async saved(flow: PopulatedFlow) {
        if (!schema.safeParse(flow.metadata?.veritly).success) return
        await binding(log).version(flow.id, flow.projectId, flow.version.id, 'saved')
    },
    async restored(input: { flow: PopulatedFlow, source: string }) {
        const parsed = schema.safeParse(input.flow.metadata?.veritly)
        if (!parsed.success) return
        await flowRepo().update(
            { id: input.flow.id, projectId: input.flow.projectId },
            {
                metadata: {
                    ...input.flow.metadata,
                    veritly: {
                        ...parsed.data,
                        history: {
                            ...parsed.data.history,
                            [input.flow.version.id]: input.source,
                        },
                    },
                },
            },
        )
        await binding(log).version(input.flow.id, input.flow.projectId, input.flow.version.id, 'restored')
    },
})
