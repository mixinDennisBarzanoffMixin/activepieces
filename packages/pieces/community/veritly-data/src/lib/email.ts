import { createAction, Property } from '@activepieces/pieces-framework'
import { z } from 'zod'
import { native } from './native'

export const email = createAction({
    name: 'email_report',
    displayName: 'Email Report',
    description: 'Send a saved report page as a Veritly email: its name, key numbers, a picture of the page and the exported PDF.',
    effect: 'non_idempotent',
    props: {
        to: Property.Array({ displayName: 'To', required: true }),
        id: Property.ShortText({ displayName: 'Report ID', required: true }),
        revision: Property.Number({ displayName: 'Saved report revision', required: true }),
        page: Property.ShortText({ displayName: 'Page ID', required: true }),
        attachment: Property.File({ displayName: 'PDF to attach', description: 'The file from an Export Report Page step.', required: false }),
        numbers: Property.Array({
            displayName: 'Key numbers', description: 'Up to three numbers shown above the picture.', required: false,
            properties: {
                label: Property.ShortText({ displayName: 'Label', required: true }),
                value: Property.ShortText({ displayName: 'Value', required: true }),
            },
        }),
    },
    async run(ctx) {
        const file = ctx.propsValue.attachment
        return z.object({ subject: z.string(), recipients: z.number(), sent: z.string() }).parse(
            await native.call({ server: ctx.server, path: 'emails', body: { step: ctx.step.name, slot: ctx.run.slot, email: {
                to: z.array(z.string()).parse(ctx.propsValue.to),
                numbers: z.array(z.object({ label: z.string(), value: z.string() })).parse(ctx.propsValue.numbers === undefined ? [] : ctx.propsValue.numbers),
                file: file ? { name: file.filename, data: file.data.toString('base64') } : null,
                report: { id: ctx.propsValue.id, revision: ctx.propsValue.revision, page: ctx.propsValue.page },
            } } }),
        )
    },
})
