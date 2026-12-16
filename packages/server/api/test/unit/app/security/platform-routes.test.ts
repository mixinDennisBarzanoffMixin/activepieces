import { PrincipalType } from '@activepieces/shared'
import { describe, expect, it } from 'vitest'
import { aiProviderController } from '../../../../src/app/ai/ai-provider-controller'
import { triggerRunController } from '../../../../src/app/trigger/trigger-run/trigger-run.controller'

// All customers share one Activepieces platform, so what changes platform-wide state or reads
// platform-wide numbers is for the platform owner only.
type Route = { method: string, path: string, security: { authorization: { adminOnly: boolean, allowedPrincipals: readonly string[] } } }

async function routes(plugin: (app: never, opts: never) => Promise<void>): Promise<Route[]> {
    const found: Route[] = []
    const record = (method: string) => (path: string, options: { config: { security: Route['security'] } }) => {
        found.push({ method, path, security: options.config.security })
    }
    const app = { get: record('GET'), post: record('POST'), delete: record('DELETE'), log: {} }
    await plugin(app as never, {} as never)
    return found
}

describe('platform-wide routes', () => {
    it('only the platform owner creates, changes or deletes AI providers', async () => {
        const found = await routes(aiProviderController as never)
        const writes = found.filter((route) => route.method !== 'GET')
        expect(writes.map((route) => `${route.method} ${route.path}`).sort()).toEqual(['DELETE /:id', 'POST /', 'POST /:id'])
        for (const route of writes) {
            expect(route.security.authorization.adminOnly, `${route.method} ${route.path}`).toBe(true)
            expect(route.security.authorization.allowedPrincipals).toEqual([PrincipalType.USER])
        }
    })

    it('only the platform owner reads platform-wide run statistics', async () => {
        const found = await routes(triggerRunController as never)
        expect(found.map((route) => `${route.method} ${route.path}`)).toEqual(['GET /status'])
        expect(found[0].security.authorization.adminOnly).toBe(true)
    })
})
