import { createServer } from 'node:http'
import { Property } from '@activepieces/pieces-framework'
import { expect, it } from 'vitest'
import { fileProcessor } from '../src/lib/variables/processors/file'

it('downloads a file with its name and rejects an HTTP error', async () => {
    const server = createServer((request, response) => {
        if (request.url === '/missing') {
            response.writeHead(404).end()
            return
        }
        response.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="report.pdf"' }).end('%PDF-report')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test listener')
    const base = `http://127.0.0.1:${address.port}`
    const property = Property.File({ displayName: 'Report', required: true })
    try {
        const file = await fileProcessor(property, `${base}/report`)
        expect(file.filename).toBe('report.pdf')
        expect(file.data.toString()).toBe('%PDF-report')
        expect(await fileProcessor(property, `${base}/missing`)).toBeNull()
    }
    finally {
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    }
})
