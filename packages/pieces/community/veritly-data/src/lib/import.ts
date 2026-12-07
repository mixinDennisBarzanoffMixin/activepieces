import { createAction, Property } from '@activepieces/pieces-framework'
import { z } from 'zod'
import { native } from './native'

export const csv = createAction({
    name: 'import_csv',
    redact: true,
    displayName: 'Import CSV into a dataset',
    description: 'Import an original CSV file as an explicit uploaded-file source. Append or replace its dataset; cleaning and queries run in memory.',
    props: {
        id: Property.ShortText({ displayName: 'Dataset ID', description: 'A stable dataset_ ID. Creates it on first run; later runs update the same CSV dataset.', required: true }),
        name: Property.ShortText({ displayName: 'Dataset name', required: true }),
        mode: Property.StaticDropdown({ displayName: 'Rows', required: true, defaultValue: 'replace', options: { options: [
            { label: 'Replace', value: 'replace' }, { label: 'Append (matching headers)', value: 'append' },
        ] } }),
        file: Property.File({ displayName: 'CSV file from an earlier step', required: false }),
        url: Property.ShortText({ displayName: 'Or a direct CSV URL', required: false }),
    },
    async run(ctx) {
        const file = ctx.propsValue.file
        const url = ctx.propsValue.url?.trim()
        if ((!file) === (!url)) throw new Error('Choose exactly one CSV file or direct URL.')
        if (file && (!file.data.length || file.data.length > 8 * 1024 * 1024)) throw new Error('The CSV must contain between 1 byte and 8 MiB.')
        return z.object({ id: z.string(), revision: z.number().int().positive(), source: z.string(), mode: z.enum(['append', 'replace']), status: z.literal('succeeded'), finished: z.string() }).parse(
            await native.call({ server: ctx.server, path: 'csv-imports', body: { step: ctx.step.name, slot: ctx.run.slot, csv: {
                id: ctx.propsValue.id, name: ctx.propsValue.name, mode: ctx.propsValue.mode,
                ...(file ? { data: file.data.toString('base64') } : { url }),
            } } }),
        )
    },
})
