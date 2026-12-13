import { createAction, Property } from '@activepieces/pieces-framework'
import { z } from 'zod'
import { native } from './native'

export const csv = createAction({
    name: 'import_csv',
    redact: true,
    displayName: 'Import CSV into a table',
    description: 'Import a direct CSV link or a file from an earlier step. The first run creates a table. Later runs update the same table. Original files are stored; cleaning and queries run in memory.',
    props: {
        url: Property.ShortText({ displayName: 'Direct CSV URL', description: 'A public HTTPS link without credentials to a CSV file, up to 8 MiB. Supply either this link or a file from an earlier step.', required: false }),
        name: Property.ShortText({ displayName: 'Table name (optional)', description: 'Leave empty to use the CSV filename from the link or earlier step. An existing target keeps its name.', required: false }),
        mode: Property.StaticDropdown({ displayName: 'Rows', required: true, defaultValue: 'replace', options: { options: [
            { label: 'Replace', value: 'replace' }, { label: 'Append (matching headers)', value: 'append' },
        ] } }),
        file: Property.File({ displayName: 'CSV file from an earlier step', required: false }),
        id: Property.ShortText({ displayName: 'Existing table (optional)', description: 'Only choose a table here if you want to update one you already have.', required: false }),
    },
    async run(ctx) {
        const file = ctx.propsValue.file
        const url = ctx.propsValue.url?.trim()
        if ((!file) === (!url)) throw new Error('Choose exactly one CSV file or direct URL.')
        if (file && (!file.data.length || file.data.length > 8 * 1024 * 1024)) throw new Error('The CSV must contain between 1 byte and 8 MiB.')
        return z.object({ id: z.string(), revision: z.number().int().positive(), source: z.string(), mode: z.enum(['append', 'replace']), status: z.literal('succeeded'), finished: z.string() }).parse(
            await native.call({ server: ctx.server, path: 'csv-imports', body: { step: ctx.step.name, slot: ctx.run.slot, csv: {
                id: ctx.propsValue.id?.trim() || undefined, name: ctx.propsValue.name?.trim() || undefined, mode: ctx.propsValue.mode,
                ...(file ? { data: file.data.toString('base64'), filename: file.filename } : { url }),
            } } }),
        )
    },
})
