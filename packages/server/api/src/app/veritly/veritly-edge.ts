export function edge() {
    const raw = process.env.AP_WEBHOOK_URL?.trim()
    if (!raw) throw new Error('AP_WEBHOOK_URL is required')
    const url = new URL(raw)
    const clusterLocal = url.protocol === 'http:' && url.hostname.endsWith('.svc.cluster.local')
    if ((!clusterLocal && url.protocol !== 'https:')
        || url.username
        || url.password
        || url.search
        || url.hash
        || url.pathname !== '/activepieces') {
        throw new Error('AP_WEBHOOK_URL must be the canonical Edge /activepieces endpoint')
    }
    return url.origin
}

export function webhook(flow: string) {
    const origin = edge()
    const base = origin.startsWith('http:') ? `https://${authority()}` : origin
    return new URL(`/activepieces/api/v1/webhooks/${encodeURIComponent(flow)}`, base).toString()
}

// Local workers construct their callback from the internal frontend address.
// Only translate that exact flow URL before applying the HTTPS wire contract.
export function registration(value: unknown) {
    if (!value || typeof value !== 'object' || !('flowId' in value) || !('endpoint' in value)
        || typeof value.flowId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(value.flowId)) return value
    const front = process.env.AP_FRONTEND_URL
    if (!front || !/^http:\/\/veritly-edge\.[a-z0-9-]+\.svc\.cluster\.local:8080\/activepieces$/.test(front)
        || value.endpoint !== `${front}/api/v1/webhooks/${value.flowId}` || !edge().startsWith('http:')) return value
    return { ...value, endpoint: webhook(value.flowId) }
}

// The gateway authenticates the configured public authority even when the TCP hop stays inside the cluster.
export function authority() {
    const raw = process.env.PUBLIC_BASE_URL?.trim()
    if (!raw) throw new Error('PUBLIC_BASE_URL is required')
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
        throw new Error('PUBLIC_BASE_URL must be the canonical public origin')
    }
    return url.host
}
