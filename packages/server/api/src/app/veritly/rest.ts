import { safeHttp } from '@activepieces/server-utils'
import { z } from 'zod'
import { link, secret } from './link'

const limit = { pages: 10, rows: 100000, cols: 200, bytes: 8 * 1024 * 1024, depth: 3 }

const schema = z.object({
    id: z.string().regex(/^dataset_[A-Za-z0-9_-]{1,80}$/).optional(),
    name: z.string().trim().min(1).max(100).regex(/^[^/\\\u0000-\u001f]+$/).optional(),
    mode: z.enum(['append', 'replace']),
    revision: z.number().int().positive().optional(),
    url: link,
    path: z.string().max(200).regex(/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$|^$/),
    page: z.object({
        param: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,40}$/),
        start: z.number().int().min(0).max(1000000),
        step: z.number().int().min(1).max(100000),
        pages: z.number().int().min(1).max(limit.pages),
    }).strict().optional(),
}).strict()

class RestError extends Error {
    constructor(message: string) {
        super(message)
    }
}

function check(raw: string) {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new RestError('Use a public HTTPS link without a password or fragment.')
    if ([...url.searchParams.keys()].some((key) => secret.test(key))) throw new RestError('Keys and tokens cannot be saved in a link. Use a public link that needs no sign-in.')
    return url
}

async function get(url: URL, signal: AbortSignal): Promise<unknown> {
    const agents = safeHttp.buildAgents({ allowList: [] })
    const response = await safeHttp.axios.get<ArrayBuffer>(url.toString(), {
        ...agents, proxy: false, signal,
        timeout: 5000, maxRedirects: 0, maxContentLength: limit.bytes, responseType: 'arraybuffer', headers: { accept: 'application/json', 'user-agent': 'Veritly-Flow' },
    }).catch(() => {
        throw new RestError('The link could not be read. Use a public HTTPS JSON link that answers within five seconds with at most 8 MiB.')
    }).finally(() => {
        agents.httpAgent.destroy()
        agents.httpsAgent.destroy()
    })
    return parse(new Uint8Array(response.data))
}

function parse(bytes: Uint8Array): unknown {
    try {
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes), (_key, value: unknown) => {
            if (typeof value === 'number' && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))))
                throw new RestError('A number exceeds safe precision. Ask the source to send large identifiers as strings.')
            return value
        })
    } catch (error) {
        if (error instanceof RestError) throw error
        throw new RestError('The link did not return JSON.')
    }
}

/** Dot path into objects and arrays; digits index an array, empty path is the root. */
function select(doc: unknown, path: string): unknown[] {
    const found = path === '' ? doc : path.split('.').reduce<unknown>((node, key) => {
        if (Array.isArray(node) && /^\d+$/.test(key)) return node[Number(key)]
        if (node !== null && typeof node === 'object' && !Array.isArray(node) && Object.hasOwn(node, key)) return Reflect.get(node, key)
        return undefined
    }, doc)
    if (!Array.isArray(found)) throw new RestError(`No list of records was found at "${path}". Point the path at an array.`)
    return found
}

function flat(value: unknown, prefix: string, depth: number, out: Map<string, string>) {
    if (value !== null && typeof value === 'object' && !Array.isArray(value) && depth < limit.depth) {
        Object.entries(value).forEach(([key, item]) => {
            if (!key.trim() || /[\u0000-\u001f]/.test(key)) throw new RestError('Records must have nonempty field names without control characters.')
            flat(item, prefix === '' ? key : `${prefix}.${key}`, depth + 1, out)
        })
        return out
    }
    const text = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value)
    const key = prefix === '' ? 'value' : prefix
    if (out.has(key)) throw new RestError('Nested and dotted field names overlap. Choose records with distinct field names.')
    out.set(key, text)
    return out
}

function cell(text: string) {
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

function csv(rows: unknown[]) {
    if (!rows.length) throw new RestError('The list is empty, so there is nothing to import.')
    if (rows.length > limit.rows) throw new RestError(`The import is limited to ${limit.rows} records.`)
    const maps = rows.map((row) => flat(row, '', 0, new Map()))
    const cols = [...new Set(maps.flatMap((map) => [...map.keys()]))]
    if (!cols.length || cols.some((col) => !col.trim() || /[\u0000-\u001f]/.test(col))) throw new RestError('Records must have nonempty field names without control characters.')
    if (cols.length > limit.cols) throw new RestError(`The records have more than ${limit.cols} fields. Point the path at a narrower list.`)
    const lines = [cols.map(cell).join(','), ...maps.map((map) => cols.map((col) => cell(map.has(col) ? map.get(col)! : '')).join(','))]
    const bytes = Buffer.from(lines.join('\n') + '\n', 'utf8')
    if (bytes.length > limit.bytes) throw new RestError('The records are larger than 8 MiB.')
    return bytes
}

/** Fetch one page, or up to `pages` pages of the same link with one numeric query parameter, until a page is empty. */
async function download(input: z.infer<typeof schema>) {
    const base = check(input.url)
    const signal = AbortSignal.timeout(10000)
    if (input.page && secret.test(input.page.param)) throw new RestError('Keys and tokens cannot be used as page parameters.')
    const rows: unknown[] = []
    const next = async (index: number): Promise<void> => {
        const url = new URL(base)
        if (input.page) url.searchParams.set(input.page.param, String(input.page.start + index * input.page.step))
        const list = select(await get(url, signal), input.path)
        if (rows.length + list.length > limit.rows) throw new RestError(`The import is limited to ${limit.rows} records.`)
        list.forEach((row) => rows.push(row))
        if (input.page && list.length > 0 && index + 1 < input.page.pages) return next(index + 1)
    }
    await next(0)
    return csv(rows)
}

export const rest = { schema, download, csv, select, check, parse, Error: RestError }
