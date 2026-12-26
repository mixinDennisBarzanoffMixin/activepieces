import { createServer } from 'node:http'
import { AddressInfo } from 'node:net'
import * as Sentry from '@sentry/node'
import { FastifyBaseLogger } from 'fastify'
import { describe, expect, it } from 'vitest'
import { exceptionHandler } from '../../../../src/app/helper/exception-handler'

describe('error reports', () => {
    it('reach the tracker without the credentials in the error and its cause', async () => {
        const sent: string[] = []
        const tracker = createServer((request, response) => {
            const parts: Buffer[] = []
            request.on('data', (part) => parts.push(part))
            request.on('end', () => {
                sent.push(Buffer.concat(parts).toString())
                response.end('{}')
            })
        })
        await new Promise<void>((done) => tracker.listen(0, '127.0.0.1', done))
        exceptionHandler.initializeSentry(`http://key@127.0.0.1:${(tracker.address() as AddressInfo).port}/1`)

        const cause = new Error('connect failed: postgres://reader:MADE_UP_PASSWORD@db.internal:5432/sales')
        exceptionHandler.handle(new Error('refused Bearer MADE_UP_TOKEN_123456', { cause }), { error: () => undefined } as unknown as FastifyBaseLogger)
        await Sentry.flush(3000)
        tracker.close()

        expect(sent.join()).toContain('postgres://reader:·@db.internal:5432/sales')
        expect(sent.join()).toContain('refused Bearer ·')
        expect(sent.join()).not.toContain('MADE_UP')
    })
})
