import { createAction, Property } from '@activepieces/pieces-framework'
import { z } from 'zod'
import { native } from './native'

export const refresh = createAction({
    name: 'refresh_data',
    displayName: 'Refresh Data',
    description: 'Read the latest source data as the flow runner. Wait for a dataset row count or a published model result; store no source rows.',
    props: {
        kind: Property.StaticDropdown({ displayName: 'Refresh', required: true, options: { options: [
            { label: 'Dataset', value: 'dataset' }, { label: 'Published model', value: 'model' },
        ] } }),
        id: Property.ShortText({ displayName: 'Dataset or model ID', required: true }),
        revision: Property.Number({ displayName: 'Saved revision', required: true }),
    },
    async run(ctx) {
        return z.object({
            id: z.string().uuid(), resource: z.object({ kind: z.enum(['dataset', 'model']), id: z.string(), revision: z.number().int().positive() }),
            status: z.literal('succeeded'), rows: z.string().nullable(), sources: z.number().int().nonnegative(), finished: z.string(),
        }).parse(await native.call({ server: ctx.server, path: 'refreshes', body: {
            step: ctx.step.name, slot: ctx.run.slot,
            resource: { kind: ctx.propsValue.kind, id: ctx.propsValue.id, revision: ctx.propsValue.revision },
        } }))
    },
})
