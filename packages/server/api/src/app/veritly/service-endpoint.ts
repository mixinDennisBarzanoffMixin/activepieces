import { lookup } from 'node:dns/promises'
import { safeHttp } from '@activepieces/server-utils'

export function endpoint(service: 'data-api' | 'office-server') {
    const raw = process.env.DATA_SERVER_URL
    if (!raw) throw new Error('The native data service is not configured.')
    const base = new URL(raw)
    if (base.protocol !== 'http:' || !/^data-api\.[a-z0-9-]+\.svc\.cluster\.local$/.test(base.hostname) || base.port !== '8080' || base.pathname !== '/' || base.username || base.password || base.search || base.hash)
        throw new Error('The native data service address is invalid.')
    if (service === 'office-server') base.hostname = base.hostname.replace(/^data-api\./, 'office-server.')
    return base
}

export async function agents(base: URL) {
    return safeHttp.buildAgents({ allowList: (await lookup(base.hostname, { all: true })).map((entry) => entry.address) })
}
