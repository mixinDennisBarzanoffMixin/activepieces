import { createAction, Property } from '@activepieces/pieces-framework'
import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'
import { z } from 'zod'
import { native } from './native'

export const report = createAction({
    name: 'export_report',
    displayName: 'Export Report Page',
    description: 'Query a saved report page as the flow runner and export its governed results as a PDF or PNG file.',
    effect: 'non_idempotent',
    props: {
        id: Property.ShortText({ displayName: 'Report ID', required: true }),
        revision: Property.Number({ displayName: 'Saved report revision', required: true }),
        page: Property.ShortText({ displayName: 'Page ID', required: true }),
        format: Property.StaticDropdown({ displayName: 'File format', required: true, defaultValue: 'pdf', options: { options: [
            { label: 'PDF', value: 'pdf' }, { label: 'PNG image', value: 'png' },
        ] } }),
    },
    async run(ctx) {
        const snapshot = z.object({ svg: z.string().max(8 * 1024 * 1024), name: z.string().max(120), width: z.number().int().positive(), height: z.number().int().positive() }).parse(
            await native.call({ server: ctx.server, path: 'report-exports', body: { step: ctx.step.name, slot: ctx.run.slot,
                report: { id: ctx.propsValue.id, revision: ctx.propsValue.revision, page: ctx.propsValue.page },
            } }),
        )
        const png = await sharp(Buffer.from(snapshot.svg), { limitInputPixels: 16_000_000 }).png().toBuffer()
        const bytes = ctx.propsValue.format === 'pdf' ? await pdf({ png, width: snapshot.width, height: snapshot.height }) : png
        if (bytes.length > 8 * 1024 * 1024) throw new Error('The exported file exceeds the 8 MiB limit.')
        const filename = `${snapshot.name}.${ctx.propsValue.format}`
        const stored = new URL(await ctx.files.write({ fileName: filename, data: Buffer.from(bytes) }))
        const match = stored.pathname.match(/\/api\/v1\/files\/([A-Za-z0-9_-]+)$/)
        const token = stored.searchParams.get('token')
        if (!match || !token) throw new Error('The exported file has no signed download receipt.')
        const file = new URL(`v1/files/${match[1]}`, ctx.server.apiUrl.endsWith('/') ? ctx.server.apiUrl : `${ctx.server.apiUrl}/`)
        file.searchParams.set('token', token)
        return { file: file.toString(), filename, format: ctx.propsValue.format, bytes: bytes.length, report: ctx.propsValue.id, revision: ctx.propsValue.revision, page: ctx.propsValue.page }
    },
})

async function pdf(input: { png: Buffer, width: number, height: number }) {
    const document = await PDFDocument.create()
    const image = await document.embedPng(input.png)
    document.addPage([input.width * 0.75, input.height * 0.75]).drawImage(image, { x: 0, y: 0, width: input.width * 0.75, height: input.height * 0.75 })
    return document.save()
}
