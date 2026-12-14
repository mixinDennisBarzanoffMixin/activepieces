import { createAction, Property } from '@activepieces/pieces-framework'
import { z } from 'zod'
import { native } from './native'

export const report = createAction({
    name: 'export_report',
    displayName: 'Export Report Page',
    description: 'Export a saved report page or dashboard as the flow runner, with searchable vector PDF or PNG output.',
    effect: 'non_idempotent',
    props: {
        surface: Property.StaticDropdown({ displayName: 'Surface', required: true, defaultValue: 'report', options: { options: [{ label: 'Report page', value: 'report' }, { label: 'Dashboard', value: 'dashboard' }] } }),
        id: Property.ShortText({ displayName: 'Report or dashboard ID', required: true }),
        revision: Property.Number({ displayName: 'Saved report revision', required: true }),
        page: Property.ShortText({ displayName: 'Page ID (reports only)', required: false }),
        format: Property.StaticDropdown({ displayName: 'File format', required: true, defaultValue: 'pdf', options: { options: [
            { label: 'PDF', value: 'pdf' }, { label: 'PNG image', value: 'png' },
        ] } }),
    },
    async run(ctx) {
        const snapshot = z.object({ data: z.string().max(12 * 1024 * 1024), name: z.string().max(120) }).parse(
            await native.call({ server: ctx.server, path: 'report-exports', body: { step: ctx.step.name, slot: ctx.run.slot,
                report: { surface: ctx.propsValue.surface, id: ctx.propsValue.id, revision: ctx.propsValue.revision, page: ctx.propsValue.page, format: ctx.propsValue.format },
            } }),
        )
        const bytes = Buffer.from(snapshot.data, 'base64')
        if (bytes.length > 8 * 1024 * 1024) throw new Error('The exported file exceeds the 8 MiB limit.')
        const filename = `${snapshot.name}.${ctx.propsValue.format}`
        const file = await ctx.files.write({ fileName: filename, data: Buffer.from(bytes) })
        return { file, filename, format: ctx.propsValue.format, bytes: bytes.length, report: ctx.propsValue.id, revision: ctx.propsValue.revision, page: ctx.propsValue.page }
    },
})
