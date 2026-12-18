import type { ServerContext } from '@activepieces/pieces-framework'
import type { DataRouteName, RouteErrorFor } from '@veritly/contracts/client'
import { decodeDataRouteError, decodeRouteResponse } from '@veritly/contracts/client'

class DataClient {
  constructor(private readonly server: ServerContext, private readonly step: string, private readonly slot: string) {}

  async etls() {
    return await this.request({
      route: 'data_etls',
      path: 'etls?limit=100',
    })
  }

  async datasets() {
    return await this.request({
      route: 'data_datasets',
      path: 'datasets?limit=100',
    })
  }

  async job(id: string) {
    if (!id) throw new Error('Job ID is required')
    return await this.request({
      route: 'data_job',
      path: `jobs/${encodeURIComponent(id)}`,
    })
  }

  private async request<Name extends DataRouteName>(input: Call<Name>) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), READ_DEADLINE)
    const res = await fetch(url(this.server.apiUrl, input.path), {
      method: 'GET',
      redirect: 'error',
      headers: { 'x-veritly-step': this.step, 'x-veritly-slot': this.slot, authorization: `Bearer ${this.server.token}` },
      signal: ctrl.signal,
    }).finally(() => clearTimeout(timer))
    const body = await res.text()
    if (!res.ok) fail({ route: input.route, status: res.status, body })
    return decodeRouteResponse('data', input.route, res.status, body)
  }
}

function fail<Name extends DataRouteName>(input: Failure<Name>): never {
  throw new DataClientError(
    input.status,
    decodeDataRouteError(input.route, input.status, input.body),
  )
}

function url(base: string, path: string) {
  const root = base.endsWith('/') ? base : `${base}/`
  return new URL(`v1/veritly/worker/data/${path}`, root)
}

export const data = { create: (server: ServerContext, step: string, slot: string) => new DataClient(server, step, slot) }

/** One read of a job's state. */
export const READ_DEADLINE = 30_000

export class DataClientError<Name extends DataRouteName = DataRouteName> extends Error {
  readonly response: { status: number }
  constructor(
    readonly status: number,
    readonly route: RouteErrorFor<'data', Name>,
  ) {
    super(`Data request failed with ${route.code}/${status}`)
    this.response = { status }
  }
}

type Call<Name extends DataRouteName> = {
  route: Name
  path: string
}

type Failure<Name extends DataRouteName> = {
  route: Name
  status: number
  body: string
}
