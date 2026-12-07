import { FastifyBaseLogger } from 'fastify'
import { DataSource } from 'typeorm'
import { databaseConnection } from '../database/database-connection'
import { binding } from './binding'
import { Payload } from './notice'

export class Delivery {
    private timer: NodeJS.Timeout | undefined
    private running: Promise<void> | undefined

    constructor(private readonly opts: {
        db: () => DataSource
        send: (flow: string, payload: Payload, log: FastifyBaseLogger) => Promise<void>
    }) {}

    start(log: FastifyBaseLogger) {
        if (this.timer) return
        const tick = () => {
            if (this.running) return
            this.running = this.drain(log).catch((err: unknown) => log.error({ err }, 'Flow audit reconciliation failed'))
                .finally(() => {
                    this.running = undefined 
                })
        }
        this.timer = setInterval(tick, 3000)
        this.timer.unref()
        tick()
    }

    async close() {
        if (this.timer) clearInterval(this.timer)
        this.timer = undefined
        await this.running
    }

    private async drain(log: FastifyBaseLogger) {
        for (let count = 0; count < 16; count++) {
            const found = await this.opts.db().transaction(async (tx) => {
                const rows: { id: string, flowId: string, payload: Payload }[] = await tx.query(
                    'SELECT id,"flowId",payload FROM veritly_audit_delivery d WHERE delivered IS NULL AND available<=now() AND NOT EXISTS(SELECT 1 FROM veritly_project_restore r,jsonb_array_elements(r.items) s WHERE r.state IN (\'prepared\',\'committed\') AND s->>\'flow\'=d."flowId") ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1',
                )
                const row = rows[0]
                if (!row) return false
                await this.opts.send(row.flowId, row.payload, log)
                    .then(async () => {
                        await tx.query('UPDATE veritly_audit_delivery SET delivered=now() WHERE id=$1', [row.id]) 
                    })
                    .catch(async () => {
                        await tx.query('UPDATE veritly_audit_delivery SET attempts=attempts+1,available=now()+interval \'10 seconds\' WHERE id=$1', [row.id])
                        log.warn({ id: row.id }, 'Flow audit delivery deferred')
                    })
                return true
            })
            if (!found) return
        }
    }
}

export const audit = new Delivery({ db: databaseConnection, send: (flow, payload, log) => binding(log).deliver(flow, payload) })
