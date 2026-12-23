import { ActivepiecesError, ErrorCode } from '@activepieces/shared'
import type { FastifyBaseLogger } from 'fastify'
import type { DataSource, EntityManager } from 'typeorm'
import { context } from '../core/db/transaction'
import type { Payload } from './notice'

// Hold the binding lock through credential replacement. Audit inserts take a
// foreign-key lock here, so check the queue in a fresh statement after waiting.
export async function beforeRotation({ tx, flow }: { tx: EntityManager, flow: string }) {
    await tx.query('SELECT "flowId" FROM veritly_flow_binding WHERE "flowId"=$1 FOR UPDATE', [flow])
    const pending: { id: string }[] = await tx.query(
        'SELECT id FROM veritly_audit_delivery WHERE "flowId"=$1 AND delivered IS NULL LIMIT 1', [flow],
    )
    if (pending.length) {
        throw new ActivepiecesError({ code: ErrorCode.FLOW_OPERATION_IN_PROGRESS, params: { message: 'Flow history is still syncing. Try saving again in a few seconds.' } })
    }
}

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

    /** A delete must index every saved version before its runner credential is revoked. */
    async flush(flow: string, log: FastifyBaseLogger) {
        await this.opts.db().transaction(async (tx) => {
            const active: { active: boolean }[] = await tx.query(
                'SELECT EXISTS(SELECT 1 FROM veritly_project_restore r,jsonb_array_elements(r.items) s WHERE r.state IN (\'prepared\',\'committed\') AND s->>\'flow\'=$1) active', [flow],
            )
            if (!active[0]) throw new Error('Project restore state is unavailable')
            if (active[0].active) throw new Error('Project restore is in progress')
            const rows: Queued[] = await tx.query(
                'SELECT id,payload FROM veritly_audit_delivery WHERE "flowId"=$1 AND delivered IS NULL AND payload->>\'state\' IN (\'saved\',\'restored\') ORDER BY id FOR UPDATE',
                [flow],
            )
            await this.deliver({ tx, flow, rows, log })
        })
    }

    /** A save is over once its notices are sent, and they must go before the credential that sends them is replaced. */
    async settle(flow: string, log: FastifyBaseLogger) {
        await this.opts.db().transaction(async (tx) => {
            // FOR UPDATE also waits for a notice the timer is sending right now.
            const rows: Queued[] = await tx.query(
                'SELECT id,payload FROM veritly_audit_delivery d WHERE "flowId"=$1 AND delivered IS NULL AND NOT EXISTS(SELECT 1 FROM veritly_project_restore r,jsonb_array_elements(r.items) s WHERE r.state IN (\'prepared\',\'committed\') AND s->>\'flow\'=d."flowId") ORDER BY id FOR UPDATE',
                [flow],
            )
            await this.deliver({ tx, flow, rows, log })
        })
    }

    // The send reads on this transaction's connection: asking the pool for another while holding one can exhaust it.
    private send({ tx, flow, payload, log }: { tx: EntityManager, flow: string, payload: Payload, log: FastifyBaseLogger }) {
        return context.run(tx, () => this.opts.send(flow, payload, log))
    }

    private async deliver({ tx, flow, rows, log }: { tx: EntityManager, flow: string, rows: Queued[], log: FastifyBaseLogger }) {
        for (const row of rows) {
            await this.send({ tx, flow, payload: row.payload, log })
            await tx.query('UPDATE veritly_audit_delivery SET delivered=now() WHERE id=$1', [row.id])
        }
    }

    private async drain(log: FastifyBaseLogger) {
        for (let count = 0; count < 16; count++) {
            const found = await this.opts.db().transaction(async (tx) => {
                const rows: { id: string, flowId: string, payload: Payload }[] = await tx.query(
                    'SELECT id,"flowId",payload FROM veritly_audit_delivery d WHERE delivered IS NULL AND available<=now() AND NOT EXISTS(SELECT 1 FROM veritly_project_restore r,jsonb_array_elements(r.items) s WHERE r.state IN (\'prepared\',\'committed\') AND s->>\'flow\'=d."flowId") ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1',
                )
                const row = rows[0]
                if (!row) return false
                await this.send({ tx, flow: row.flowId, payload: row.payload, log })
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

type Queued = { id: string, payload: Payload }
