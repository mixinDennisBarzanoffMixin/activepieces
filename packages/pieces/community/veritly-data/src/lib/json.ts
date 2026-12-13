import { createAction, Property } from '@activepieces/pieces-framework'
import { z } from 'zod'
import { native } from './native'

export const json = createAction({
    name: 'import_json',
    redact: true,
    displayName: 'Import JSON from a public link',
    description: 'Read records from a public HTTPS JSON link that needs no sign-in or keys, and append or replace a table. Cleaning and queries run in memory.',
    props: {
        id: Property.ShortText({ displayName: 'Existing table ID', description: 'Optional. Leave empty to create a table that this flow updates on later runs.', required: false }),
        name: Property.ShortText({ displayName: 'Table name', description: 'Optional. Derived from the link when empty.', required: false }),
        mode: Property.StaticDropdown({ displayName: 'Rows', required: true, defaultValue: 'replace', options: { options: [
            { label: 'Replace', value: 'replace' }, { label: 'Append (matching headers)', value: 'append' },
        ] } }),
        url: Property.ShortText({ displayName: 'Public HTTPS JSON link', required: true }),
        path: Property.ShortText({ displayName: 'Where the list is', description: 'Dot path to the array, such as data.items or 1 for the second element. Leave empty when the answer is the list.', required: false }),
        param: Property.ShortText({ displayName: 'Page parameter', description: 'Optional query parameter to count up (page, offset). Leave empty for a single request.', required: false }),
        start: Property.Number({ displayName: 'First page value', description: 'Value of the parameter on the first request (1 for page, 0 for offset).', required: false }),
        step: Property.Number({ displayName: 'Increase per page', description: '1 for page numbers, the page size for offsets.', required: false }),
        pages: Property.Number({ displayName: 'Most pages', description: 'At most 10. Stops earlier at an empty page.', required: false }),
    },
    async run(ctx) {
        const prop = ctx.propsValue
        const param = prop.param?.trim()
        return z.object({ id: z.string(), revision: z.number().int().positive(), source: z.string(), mode: z.enum(['append', 'replace']), status: z.literal('succeeded'), finished: z.string() }).parse(
            await native.call({ server: ctx.server, path: 'json-imports', body: { step: ctx.step.name, slot: ctx.run.slot, json: {
                id: prop.id?.trim() || undefined, name: prop.name?.trim() || undefined, mode: prop.mode, url: prop.url.trim(), path: prop.path === undefined ? '' : prop.path.trim(),
                ...(param ? { page: { param, start: prop.start === undefined ? 1 : prop.start, step: prop.step === undefined ? 1 : prop.step, pages: prop.pages === undefined ? 1 : prop.pages } } : {}),
            } } }),
        )
    },
})
