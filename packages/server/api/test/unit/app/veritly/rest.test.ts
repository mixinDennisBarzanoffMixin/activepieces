import { expect, it } from 'vitest'
import { rest } from '../../../../src/app/veritly/rest'

const base = { id: 'dataset_x', name: 'x', mode: 'replace' as const, url: 'https://example.com/a', path: '' }

it('selects a nested array by dot path and array index', () => {
    expect(rest.select({ a: { b: [1, 2] } }, 'a.b')).toEqual([1, 2])
    expect(rest.select([{ page: 1 }, [{ id: 1 }]], '1')).toEqual([{ id: 1 }])
    expect(() => rest.select({ a: 1 }, 'a')).toThrow('No list of records')
    expect(() => rest.select({}, 'a.__proto__.x')).toThrow('No list of records')
})

it('flattens nested objects to dotted columns, quotes cells and keeps deep or list values as JSON', () => {
    const text = rest.csv([{ id: 1, who: { name: 'A, "B"', deep: { a: { b: 1 } } }, tags: ['x'] }, { id: 2, extra: null }]).toString()
    expect(text).toBe('id,who.name,who.deep.a,tags,extra\n1,"A, ""B""","{""b"":1}","[""x""]",\n2,,,,\n')
})

it('refuses empty lists and secrets, plain HTTP, embedded passwords and unknown schema fields', () => {
    expect(() => rest.csv([])).toThrow('empty')
    expect(() => rest.check('https://example.com/a?api_key=1')).toThrow('Keys and tokens')
    expect(() => rest.check('https://example.com/a?Token=1')).toThrow('Keys and tokens')
    expect(() => rest.check('https://example.com/a?X-Amz-Signature=1')).toThrow('Keys and tokens')
    expect(() => rest.check('https://example.com/a?X-Goog-Credential=1')).toThrow('Keys and tokens')
    expect(() => rest.check('http://example.com/a')).toThrow('HTTPS')
    expect(() => rest.check('https://u:p@example.com/a')).toThrow('HTTPS')
    expect(rest.schema.safeParse({ ...base, headers: { authorization: 'x' } }).success).toBe(false)
    expect(rest.schema.safeParse({ ...base, page: { param: 'page', start: 1, step: 1, pages: 11 } }).success).toBe(false)
    expect(rest.schema.safeParse({ ...base, path: 'a b' }).success).toBe(false)
})

it('does not reach private or loopback addresses', async () => {
    for (const url of ['https://127.0.0.1/x', 'https://169.254.169.254/latest', 'https://10.0.0.1/x', 'https://localhost/x'])
        await expect(rest.download({ ...base, url })).rejects.toThrow('could not be read')
})

it('allows automatic identity and name while rejecting invalid explicit targets', () => {
    expect(rest.schema.safeParse({ mode: 'replace', url: base.url, path: '' }).success).toBe(true)
    expect(rest.schema.safeParse({ ...base, id: '' }).success).toBe(false)
    expect(rest.schema.safeParse({ ...base, name: '   ' }).success).toBe(false)
})

it('accepts underscore-prefixed paging parameters used by public JSON APIs', () => {
    expect(rest.schema.safeParse({ ...base, page: { param: '_page', start: 1, step: 1, pages: 3 } }).success).toBe(true)
    expect(rest.schema.safeParse({ ...base, page: { param: 'page&token', start: 1, step: 1, pages: 3 } }).success).toBe(false)
})

it('rejects ambiguous columns, empty headers and oversized record lists', () => {
    expect(() => rest.csv([{ a: { b: 1 }, 'a.b': 2 }])).toThrow('overlap')
    expect(() => rest.csv([{}])).toThrow('nonempty')
    expect(() => rest.csv([{ '': 1 }])).toThrow('nonempty')
    expect(() => rest.csv(Array(100001).fill(1))).toThrow('100000')
    expect(() => rest.select(Object.create({ rows: [1] }), 'rows')).toThrow('No list')
})

it('rejects a secret-like pagination parameter before fetching', async () => {
    await expect(rest.download({ ...base, page: { param: 'token', start: 1, step: 1, pages: 1 } })).rejects.toThrow('page parameters')
})

it('rejects lossy numeric identifiers and invalid UTF-8 before importing', () => {
    expect(() => rest.parse(Buffer.from('[{"id":9007199254740993}]'))).toThrow('safe precision')
    expect(() => rest.parse(Buffer.from('[1e400]'))).toThrow('safe precision')
    expect(() => rest.parse(new Uint8Array([0x22, 0xff, 0x22]))).toThrow('did not return JSON')
    expect(rest.parse(Buffer.from('[{"id":"9007199254740993","value":1.25}]'))).toEqual([{ id: '9007199254740993', value: 1.25 }])
})
