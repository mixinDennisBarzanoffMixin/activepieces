import { afterEach, describe, expect, test, vi } from 'vitest'
import { limited } from '../../../../src/app/veritly/grant-limit'

describe('grant limit', () => {
    afterEach(() => vi.unstubAllEnvs())

    test('refuses as unavailable when the data service cannot answer', async () => {
        // A name that does not resolve.
        vi.stubEnv('DATA_SERVER_URL', 'http://data-api.absent.svc.cluster.local:8080')
        await expect(limited({ token: 'none', project: 'project_absent' })).rejects.toMatchObject({ statusCode: 503 })
    })
})
