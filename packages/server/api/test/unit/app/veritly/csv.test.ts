import { expect, it, vi } from 'vitest'
import { safeHttp } from '@activepieces/server-utils'
import { csv } from '../../../../src/app/veritly/csv'

it('the scoped S3 import contract accepts bytes and rejects bearer URLs', () => {
    expect(csv.file.parse({ data: 'YSxiCg==', filename: 'sales.csv', mode: 'replace' })).not.toHaveProperty('url')
    const url = 'https://example.invalid/sales.csv?X-Amz-Signature=SYNTHETIC_BEARER_DO_NOT_RETAIN'
    expect(csv.schema.safeParse({ url, mode: 'replace' }).success).toBe(false)
    expect(csv.file.safeParse({ url, mode: 'replace' }).success).toBe(false)
    expect(csv.file.safeParse({ url, data: 'YSxiCg==', mode: 'replace' }).success).toBe(false)
})

it('owns a stable collision-safe identity per project, flow and step, independent of runs and filenames', () => {
    const scope = { project: 'project', flow: 'flow', step: 'step_1' }
    const id = csv.identity(scope)
    expect(id).toMatch(/^dataset_csv_[a-f0-9]{64}$/)
    expect(csv.identity(Object.assign({}, scope, { run: 'new-run', slot: 'another-iteration' }))).toBe(id)
    expect(new Set([
        id, csv.identity({ ...scope, project: 'other' }), csv.identity({ ...scope, flow: 'other' }),
        csv.identity({ ...scope, step: 'step_2' }), csv.identity({ project: 'project-flow', flow: 'step', step: '1' }),
    ]).size).toBe(5)
})

it('accepts a URL without user-entered identity or name and preserves explicit targets', () => {
    const input = { url: 'https://example.com/Quarterly%20Sales.csv?download=1', mode: 'replace' }
    const value = csv.schema.parse(input)
    expect(value.id).toBeUndefined()
    expect(csv.name(value)).toBe('Quarterly Sales')
    expect(csv.schema.parse({ ...input, id: 'dataset_existing', name: 'Chosen name' })).toMatchObject({ id: 'dataset_existing', name: 'Chosen name' })
    expect(csv.name(csv.schema.parse({ ...input, name: ' Chosen name ' }))).toBe('Chosen name')
})

it('keeps the file path, derives safe bounded names and rejects ambiguous inputs', () => {
    const input = { data: 'YSxiCg==', filename: 'folder/Sales.csv', mode: 'append' }
    expect(csv.name(csv.schema.parse(input))).toBe('Sales')
    expect(csv.name(csv.schema.parse({ ...input, filename: undefined }))).toBe('CSV import')
    expect(csv.name(csv.schema.parse({ url: 'https://example.com/', mode: 'replace' }))).toBe('CSV import')
    expect(csv.name(csv.schema.parse({ url: 'https://example.com/a%2Fb%00.csv', mode: 'replace' }))).toBe('a b')
    expect(csv.name(csv.schema.parse({ ...input, filename: 'x'.repeat(150) + '.csv' }))).toHaveLength(100)
    expect(csv.schema.safeParse({ ...input, url: 'https://example.com/file.csv' }).success).toBe(false)
    expect(csv.schema.safeParse({ mode: 'replace' }).success).toBe(false)
    expect(csv.schema.safeParse({ ...input, id: 'typo' }).success).toBe(false)
})

it.each([null, 'absent'] as const)('uses the signed CSV precondition %s and reconciles ambiguous responses', async (condition) => {
    vi.stubEnv('AP_S3_ENDPOINT', 'https://storage.example')
    const put = vi.spyOn(safeHttp.axios, 'put').mockRejectedValue({ isAxiosError: true, request: {} })
    const headers = { content_length: 3, x_amz_checksum_sha256: 'A'.repeat(43) + '=', x_amz_meta_sha256: '0'.repeat(64), if_none_match: condition }
    const signed = { headers, url: 'https://uploads.example/data/asset.csv', token: 'test', expires_at: '2026-12-01T00:00:00Z' }
    try {
        await csv.upload(signed, Buffer.from('abc'))
        const config = put.mock.calls[0][2]
        expect(config?.headers?.['if-none-match']).toBe(condition === null ? undefined : '*')
        expect(config?.headers?.['x-amz-checksum-sha256']).toBe(headers.x_amz_checksum_sha256)
        expect(config?.validateStatus?.(412)).toBe(true)
        expect(config?.validateStatus?.(501)).toBe(false)
        put.mockRejectedValueOnce({ isAxiosError: true, response: { status: 501 } })
        await expect(csv.upload(signed, Buffer.from('abc'))).rejects.toThrow('Storage rejected')
    }
    finally {
        put.mockRestore()
        vi.unstubAllEnvs()
    }
})
