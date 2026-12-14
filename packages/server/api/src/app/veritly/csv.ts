import { createHash } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { safeHttp } from '@activepieces/server-utils'
import type { SignedUpload } from '@veritly/contracts'
import { isAxiosError } from 'axios'
import { z } from 'zod'
import { link } from './link'

const schema = z.object({
    id: z.string().regex(/^dataset_[A-Za-z0-9_-]{1,80}$/).optional(),
    name: z.string().trim().min(1).max(100).regex(/^[^/\\\u0000-\u001f]+$/).optional(),
    filename: z.string().max(1024).optional(),
    mode: z.enum(['append', 'replace']),
    revision: z.number().int().positive().optional(),
    url: link.optional(),
    data: z.string().min(4).max(12 * 1024 * 1024).regex(/^[A-Za-z0-9+/]*={0,2}$/).optional(),
}).strict().refine((value) => (value.url === undefined) !== (value.data === undefined), 'Choose one CSV file or URL.')

function identity(input: { project: string, flow: string, step: string }) {
    return `dataset_csv_${createHash('sha256').update(JSON.stringify([input.project, input.flow, input.step])).digest('hex')}`
}

function name(input: z.infer<typeof schema>) {
    if (input.name) return input.name
    const path = input.url === undefined ? input.filename : new URL(input.url).pathname
    if (!path) return 'CSV import'
    const segment = path.split(/[\\/]/).pop()
    if (!segment) return 'CSV import'
    // URL decoding may fail on malformed percent escapes; reject rather than hiding a bad link.
    const decoded = input.url === undefined ? segment : decodeURIComponent(segment)
    const title = decoded.replace(/\.csv$/i, '').replace(/[\\/\u0000-\u001f]/g, ' ').trim().slice(0, 100)
    return title || 'CSV import'
}

async function download(raw: string) {
    const url = new URL(link.parse(raw))
    return safeHttp.axios.get<ArrayBuffer>(url.toString(), {
        timeout: 5000, maxRedirects: 0, maxContentLength: 8 * 1024 * 1024, responseType: 'arraybuffer',
    }).then((response) => Buffer.from(response.data)).catch(() => {
        throw new CsvError('csv_url', 'The CSV link could not be downloaded. Use a direct public CSV URL of at most 8 MiB.')
    })
}

async function upload(signed: SignedUpload, bytes: Buffer) {
    const condition = signed.headers.if_none_match
    if (condition !== null && condition !== 'absent') throw new CsvError('csv_upload', 'The CSV upload precondition is invalid.')
    const url = new URL(signed.url)
    const raw = process.env.AP_S3_ENDPOINT
    if (!raw) throw new CsvError('csv_upload', 'The original-file storage endpoint is not configured.')
    const endpoint = new URL(raw)
    const internal = endpoint.protocol === 'http:' && /^minio\.[a-z0-9-]+\.svc\.cluster\.local$/.test(endpoint.hostname) && endpoint.port === '9000'
    if ((!internal && endpoint.protocol !== 'https:') || endpoint.pathname !== '/' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash)
        throw new CsvError('csv_upload', 'The original-file storage endpoint is invalid.')
    // Keep the signed Host and object path on the configured storage route.
    // The browser's public edge endpoint may be unreachable from workers.
    const agents = safeHttp.buildAgents({ allowList: internal ? (await lookup(endpoint.hostname, { all: true })).map((entry) => entry.address) : [] })
    await safeHttp.axios.put(new URL(url.pathname + url.search, endpoint).toString(), bytes, {
        ...agents, timeout: 5000, maxRedirects: 0, maxBodyLength: 8 * 1024 * 1024,
        headers: { host: url.host, 'content-length': String(signed.headers.content_length), 'x-amz-checksum-sha256': signed.headers.x_amz_checksum_sha256,
            'x-amz-meta-sha256': signed.headers.x_amz_meta_sha256, ...(condition === 'absent' ? { 'if-none-match': '*' } : {}) },
        // A successful earlier PUT may have lost its response; finalization verifies checksum and size.
        validateStatus: (status) => [200, 408, 409, 412, 500, 502, 503, 504].includes(status),
    }).catch((err: unknown) => {
        if (isAxiosError(err) && !err.response && err.request) return
        throw new CsvError('csv_upload', 'Storage rejected the CSV upload.')
    }).finally(() => {
        agents.httpAgent.destroy()
        agents.httpsAgent.destroy()
    })
}

class CsvError extends Error {
    constructor(readonly code: 'csv_url' | 'csv_upload', message: string) {
        super(message)
    }
}

export const csv = { schema, file: schema.refine((value) => value.url === undefined && value.data !== undefined, 'S3 imports require file bytes.'), identity, name, download, upload, Error: CsvError }
