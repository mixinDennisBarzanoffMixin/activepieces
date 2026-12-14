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

it('reopens a saved file with each execution credential and never forwards it to other URLs', async () => {
    const seen: (string | undefined)[] = []
    const server = createServer((request, response) => {
        if (request.headers.authorization === 'Bearer expired') {
            response.writeHead(302, { location: '/elsewhere' }).end()
            return
        }
        seen.push(request.headers.authorization)
        response.writeHead(200, { 'content-disposition': "attachment; filename*=UTF-8''sample%20file.docx" }).end('document')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test listener')
    const internalApiUrl = `http://127.0.0.1:${address.port}/api/`
    const publicApiUrl = 'https://example.test/activepieces/api/'
    const path = 'v1/files/abcdefghijklmnopqrstu/download'
    const property = Property.File({ displayName: 'Document', required: true })
    try {
        for (const engineToken of ['first', 'retry']) {
            const file = await fileProcessor(property, publicApiUrl + path, { internalApiUrl, publicApiUrl, engineToken })
            expect(file.filename).toBe('sample file.docx')
            expect(file.data.toString()).toBe('document')
        }
        await fileProcessor(property, internalApiUrl + path, { internalApiUrl, publicApiUrl, engineToken: 'private' })
        await expect(fileProcessor(property, publicApiUrl + path, { internalApiUrl, publicApiUrl, engineToken: 'expired' }))
            .rejects.toThrow('The saved file is unavailable to this run.')
        expect(seen).toEqual(['Bearer first', 'Bearer retry', undefined])
    }
    finally {
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    }
})
