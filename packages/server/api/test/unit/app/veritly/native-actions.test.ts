import { once } from 'node:events'
import { createServer } from 'node:http'
import { expect, it } from 'vitest'
import { etls, getJob, listDatasets } from '../../../../../../pieces/community/veritly-data/src/lib/actions'
import { downloadDocument } from '../../../../../../pieces/community/veritly-office/src/lib/actions/download-document'

it('runs native actions using the saved step and the current iteration on every worker call', async () => {
    const id = 'office_file_12345678-1234-1234-1234-123456789abc'
    const rights = { view: true, edit: true, download: true, print: false, review: false, comment: false, fill: false, share: false }
    const job = {
        id: 'job_launch', project: 'project_launch', kind: 'etl', state: 'queued', revision: 1,
        resource: { kind: 'etl', id: 'etl_launch' }, input: { kind: 'etl', etl: 'etl_launch', revision: 1 },
        result: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
    }
    const calls: unknown[] = []
    const server = createServer((req, res) => {
        calls.push([req.url, req.headers['x-veritly-step'], req.headers['x-veritly-slot']])
        if (req.url?.endsWith('/content')) return res.end('fixture')
        const page = { unreadable: [], next_cursor: null }
        const body = req.url?.includes('/datasets?') ? { ...page, datasets: [] }
            : req.url?.includes('/etls?') ? { ...page, etls: [] }
                : req.url?.includes('/jobs/') ? job
                    : { items: [{ id, path: 'report.docx', kind: 'word', revision: 1, updated: 1, rights }], nextCursor: null }
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
        const addr = server.address()
        if (!addr || typeof addr === 'string') throw new Error('Loopback listener missing')
        const context = (name: string, slot: string) => ({
            step: { name }, run: { slot }, server: { apiUrl: `http://127.0.0.1:${addr.port}/`, token: 'fixture' },
            propsValue: { job_id: job.id, document_id: id }, files: { write: (file: unknown) => file },
        })
        await Promise.all(['first', 'second'].map(async slot => {
            const result = await listDatasets.run(context('tables', slot) as unknown as Parameters<typeof listDatasets.run>[0])
            expect(result).toMatchObject({ datasets: [] })
        }))
        expect(await etls.run(context('list', 'first') as unknown as Parameters<typeof etls.run>[0])).toMatchObject({ etls: [] })
        expect(await getJob.run(context('job', 'first') as unknown as Parameters<typeof getJob.run>[0])).toEqual(job)
        expect(await downloadDocument.run(context('export', 'first') as unknown as Parameters<typeof downloadDocument.run>[0]))
            .toEqual({ fileName: 'report.docx', data: Buffer.from('fixture') })
        const prefix = '/v1/veritly/worker/'
        expect(calls).toEqual(expect.arrayContaining([
            [prefix + 'data/datasets?limit=100', 'tables', 'first'],
            [prefix + 'data/datasets?limit=100', 'tables', 'second'],
            [prefix + 'data/etls?limit=100', 'list', 'first'],
            [prefix + 'data/jobs/job_launch', 'job', 'first'],
            [prefix + 'office/files?limit=100', 'export', 'first'],
            [prefix + 'office/documents/' + id + '/content', 'export', 'first'],
        ]))
    }
    finally {
        server.close()
    }
})
