import { lookup } from 'node:dns/promises'
import { safeHttp } from '@activepieces/server-utils'
import type { SignedUpload } from '@veritly/contracts'
import { z } from 'zod'

const schema = z.object({
    id: z.string().regex(/^dataset_[A-Za-z0-9_-]{1,80}$/),
    name: z.string().min(1).max(100).regex(/^[^/\\\u0000-\u001f]+$/),
    mode: z.enum(['append', 'replace']),
    revision: z.number().int().positive().optional(),
    url: z.string().url().max(8192).optional(),
    data: z.string().min(4).max(12 * 1024 * 1024).regex(/^[A-Za-z0-9+/]*={0,2}$/).optional(),
}).strict().refine((value) => (value.url === undefined) !== (value.data === undefined), 'Choose one CSV file or URL.')

async function download(raw: string) {
    const url = new URL(raw)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new CsvError('csv_url', 'Use an HTTP(S) CSV link without embedded credentials.')
    return safeHttp.axios.get<ArrayBuffer>(url.toString(), {
        timeout: 5000, maxRedirects: 0, maxContentLength: 8 * 1024 * 1024, responseType: 'arraybuffer',
    }).then((response) => Buffer.from(response.data)).catch(() => {
        throw new CsvError('csv_url', 'The CSV link could not be downloaded. Use a direct public CSV URL of at most 8 MiB.')
    })
}

async function upload(signed: SignedUpload, bytes: Buffer) {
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
            'x-amz-meta-sha256': signed.headers.x_amz_meta_sha256, 'if-none-match': '*' },
        // A successful earlier PUT may have lost its response; finalization verifies checksum and size.
        validateStatus: (status) => status === 200 || status === 412,
    }).catch(() => {
        throw new CsvError('csv_upload', 'The original CSV could not be uploaded.')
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

export const csv = { schema, download, upload, Error: CsvError }
