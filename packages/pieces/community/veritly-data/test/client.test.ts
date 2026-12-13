import { describe, expect, test } from 'bun:test'
import { DataClientError, data } from '../src/lib/client'
import { native } from '../src/lib/native'

describe('Veritly Data automation client', () => {
  test('preserves native refresh authentication and permission failures', async () => {
    for (const [status, code] of [[401, 'authentication'], [403, 'denied']] as const) {
      const server = Bun.serve({
        port: 0,
        fetch() {
          return Response.json({ code, message: 'The source rejected the refresh.' }, { status })
        },
      })
      const request = native.call({ server: context(server.port), path: 'refreshes', body: {} })
      await expect(request).rejects.toMatchObject({ __apErrorVersion: 1, code, status })
      server.stop(true)
    }
  })
  test('decodes ETL pages through the current worker route', async () => {
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        expect(new URL(request.url).pathname).toBe('/v1/veritly/worker/data/etls')
        expect(request.headers.get('x-veritly-step')).toBe('step_1')
        expect(request.headers.get('x-veritly-slot')).toBe('slot_1')
        return Response.json({ etls: [], unreadable: [], next_cursor: null })
      },
    })
    try {
      expect(await data.create(context(server.port), 'step_1', 'slot_1').etls()).toEqual({ etls: [], unreadable: [], next_cursor: null })
    } finally { server.stop(true) }
  })
  test('decodes canonical dataset pages from the engine proxy', async () => {
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        expect(new URL(request.url).pathname).toBe('/v1/veritly/worker/data/datasets')
        expect(new URL(request.url).searchParams.get('limit')).toBe('100')
        expect(request.headers.get('authorization')).toBe('Bearer engine')
        return Response.json({ datasets: [], unreadable: [], next_cursor: null })
      },
    })
    const value = await data.create(context(server.port), 'step_1', 'slot_1').datasets()
    server.stop(true)
    expect(value).toEqual({ datasets: [], unreadable: [], next_cursor: null })
  })

  test('rejects literal and escaped-equivalent duplicate response keys', async () => {
    for (const body of [
      '{"datasets":[],"datasets":[],"next_cursor":null}',
      '{"datasets":[],"\\u0064atasets":[],"next_cursor":null}',
    ]) {
      const server = Bun.serve({
        port: 0,
        fetch() {
          return new Response(body, { headers: { 'content-type': 'application/json' } })
        },
      })
      await expect(data.create(context(server.port), 'step_1', 'slot_1').datasets()).rejects.toBeInstanceOf(SyntaxError)
      server.stop(true)
    }
  })

  test('preserves route-narrowed Data errors', async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        return Response.json({
          code: 'project_unavailable',
          project: 'project_1',
          request: '01992e25-6f9d-4a4c-8fb6-548d014a1ff2',
        }, { status: 404 })
      },
    })
    const request = data.create(context(server.port), 'step_1', 'slot_1').etls()
    await expect(request).rejects.toMatchObject({
      status: 404,
      route: {
        code: 'project_unavailable',
        project: 'project_1',
        request: '01992e25-6f9d-4a4c-8fb6-548d014a1ff2',
      },
    })
    await expect(request).rejects.toBeInstanceOf(DataClientError)
    server.stop(true)
  })
})

function context(port: number) {
  const apiUrl = `http://127.0.0.1:${port}`
  return { apiUrl, publicUrl: apiUrl, token: 'engine' }
}
