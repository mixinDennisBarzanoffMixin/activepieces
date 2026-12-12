import { expect, test } from 'bun:test'
import { ApFile, createMockActionContext, PropertyType } from '@activepieces/pieces-framework'
import { csv } from '../src/lib/import'

test('CSV action accepts link-only setup and preserves earlier-step file bytes', async () => {
    const requests: unknown[] = []
    const server = Bun.serve({ port: 0, async fetch(request) {
        requests.push(await request.json())
        return Response.json({ id: 'dataset_import', revision: 1, source: 'source_import', mode: 'replace', status: 'succeeded', finished: new Date().toISOString() })
    } })
    try {
        const ctx = createMockActionContext({ propsValue: { id: '', name: '', mode: 'replace', url: ' https://example.com/sales.csv ', file: undefined } })
        ctx.server.apiUrl = server.url.toString()
        await csv.run(ctx)
        expect(requests[0]).toMatchObject({ csv: { mode: 'replace', url: 'https://example.com/sales.csv' } })
        expect(requests[0]).not.toHaveProperty('csv.id')
        expect(requests[0]).not.toHaveProperty('csv.name')
        const file = createMockActionContext({ propsValue: { id: 'dataset_chosen', name: 'Sales', mode: 'replace', url: '', file: new ApFile('Sales.csv', Buffer.from('a,b\n1,2\n')) } })
        file.server.apiUrl = server.url.toString()
        await csv.run(file)
        expect(requests[1]).toMatchObject({ csv: { id: 'dataset_chosen', name: 'Sales', filename: 'Sales.csv', data: Buffer.from('a,b\n1,2\n').toString('base64') } })
        expect(requests[1]).not.toHaveProperty('csv.url')
    } finally { server.stop(true) }
})

test('CSV action keeps optional FILE input and rejects missing or competing inputs', async () => {
    expect(csv.props.file.type).toBe(PropertyType.FILE)
    expect(csv.props.file.required).toBe(false)
    expect(csv.props.id.required).toBe(false)
    expect(csv.props.name.required).toBe(false)
    const ctx = createMockActionContext({ propsValue: { mode: 'replace', url: '', file: undefined, id: undefined, name: undefined } })
    await expect(csv.run(ctx)).rejects.toThrow('exactly one')
    const both = createMockActionContext({ propsValue: { mode: 'replace', url: 'https://example.com/a.csv', file: new ApFile('a.csv', Buffer.from('a\n1')), id: undefined, name: undefined } })
    await expect(csv.run(both)).rejects.toThrow('exactly one')
})
