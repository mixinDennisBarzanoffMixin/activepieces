import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { limited } from '../../../../src/app/veritly/grant-limit'

describe('grant limit', () => {
    const before = process.env.DATA_SERVER_URL
    beforeAll(() => {
        // A name that does not resolve: the data service cannot be asked.
        process.env.DATA_SERVER_URL = 'http://data-api.absent.svc.cluster.local:8080'
    })
    afterAll(() => {
        process.env.DATA_SERVER_URL = before
    })

    test('counts a viewer as limited when the data service cannot answer', async () => {
        expect(await limited({ token: 'none', project: 'project_absent' })).toBe(true)
    })
})
