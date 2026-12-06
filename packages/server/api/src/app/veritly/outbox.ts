import { randomUUID } from 'node:crypto'
import { ExecuteFlowJobData, tryCatch } from '@activepieces/shared'
import { FastifyBaseLogger } from 'fastify'
import { DataSource, EntityManager } from 'typeorm'
import { returning } from './postgres'

const batch = 16
const attempts = 10_080
type Row = { id: string, runId: string, job: unknown, attempts: number, leaseToken: string }
type Options = {
    table: string
    db: () => DataSource
    enqueue: (job: ExecuteFlowJobData, id: string, log: FastifyBaseLogger) => Promise<unknown>
    failed: (tx: EntityManager, run: string) => Promise<void>
    prune: (tx: EntityManager, before: string) => Promise<void>
}

/** Durable queue delivery. Product receipts and retention stay with the caller. */
export class Outbox {
    private timer: NodeJS.Timeout | undefined
    private running: Promise<void> | undefined
    private log: FastifyBaseLogger | undefined
    private pruned = 0

    constructor(private readonly opts: Options) {
        if (!/^[a-z_]+$/.test(opts.table)) throw new TypeError('Invalid outbox table')
    }

    start(log: FastifyBaseLogger) {
        if (this.timer) return
        this.log = log
        this.timer = setInterval(() => void this.wake(), 3000)
        this.timer.unref()
        void this.wake()
    }

    async wake(): Promise<void> {
        if (this.running) return this.running
        if (!this.log) return
        const log = this.log
        this.running = this.drain(log)
            .catch((err: unknown) => log.error({ err, table: this.opts.table }, 'Outbox sweep failed'))
            .finally(() => {
                this.running = undefined 
            })
        return this.running
    }

    async close(): Promise<void> {
        if (this.timer) clearInterval(this.timer)
        this.timer = undefined
        await this.running
        this.log = undefined
    }

    private async drain(log: FastifyBaseLogger): Promise<void> {
        const rows = await this.claim()
        await Promise.all(rows.map(async (row) => {
            const parsed = ExecuteFlowJobData.safeParse(row.job)
            if (!parsed.success) {
                await this.dead(row, 'job_invalid')
                log.error({ runId: row.runId }, 'Outbox job is invalid')
                return
            }
            const result = await tryCatch(() => this.opts.enqueue(parsed.data, row.runId, log))
            if (result.error) {
                if (row.attempts >= attempts) await this.dead(row, 'enqueue_exhausted')
                else await this.defer(row)
                log.warn({ runId: row.runId, attempts: row.attempts }, 'Outbox enqueue deferred')
                return
            }
            await this.delivered(row)
        }))
        if (Date.now() - this.pruned > 60 * 60_000) {
            await this.prune()
            this.pruned = Date.now()
        }
        if (rows.length === batch) await this.drain(log)
    }

    private async claim(): Promise<Row[]> {
        return this.opts.db().transaction(async (tx) => returning<Row>(await tx.query(
            `WITH next AS (
                SELECT id FROM ${this.opts.table}
                WHERE state='pending' AND "availableAt"<=now()
                  AND ((attempts<$4 AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt"<=now()))
                    OR (attempts=$4 AND "leaseExpiresAt"<=now()))
                ORDER BY "availableAt",id FOR UPDATE SKIP LOCKED LIMIT $1
             ) UPDATE ${this.opts.table} item
               SET "leaseToken"=$2,"leaseExpiresAt"=$3,
                   attempts=CASE WHEN attempts<$4 THEN attempts+1 ELSE attempts END,updated=now()
               FROM next WHERE item.id=next.id
               RETURNING item.id,item."runId",item.job,item.attempts,item."leaseToken"`,
            [batch, randomUUID(), new Date(Date.now() + 30_000).toISOString(), attempts],
        )))
    }

    private async delivered(row: Row) {
        this.exact(await this.opts.db().query(
            `UPDATE ${this.opts.table} SET state='delivered',"leaseToken"=NULL,"leaseExpiresAt"=NULL,
                "deliveredAt"=now(),"terminalAt"=now(),updated=now()
             WHERE id=$1 AND state='pending' AND "leaseToken"=$2 RETURNING id`, [row.id, row.leaseToken],
        ))
    }

    private async dead(row: Row, failure: string) {
        await this.opts.db().transaction(async (tx) => {
            this.exact(await tx.query(
                `UPDATE ${this.opts.table} SET state='failed',failure=$3,"leaseToken"=NULL,
                    "leaseExpiresAt"=NULL,"terminalAt"=now(),updated=now()
                 WHERE id=$1 AND state='pending' AND "leaseToken"=$2 RETURNING id`, [row.id, row.leaseToken, failure],
            ))
            await this.opts.failed(tx, row.runId)
        })
    }

    private async defer(row: Row) {
        this.exact(await this.opts.db().query(
            `UPDATE ${this.opts.table} SET "leaseToken"=NULL,"leaseExpiresAt"=NULL,"availableAt"=$3,updated=now()
             WHERE id=$1 AND state='pending' AND "leaseToken"=$2 RETURNING id`,
            [row.id, row.leaseToken, new Date(Date.now() + Math.min(60_000, 500 * 2 ** Math.min(row.attempts, 7))).toISOString()],
        ))
    }

    private async prune() {
        const before = new Date(Date.now() - 30 * 24 * 60 * 60_000).toISOString()
        await this.opts.db().transaction(async (tx) => {
            await tx.query(
                `DELETE FROM ${this.opts.table} WHERE id IN (
                    SELECT id FROM ${this.opts.table} WHERE state IN ('delivered','failed') AND "terminalAt"<$1
                    ORDER BY "terminalAt" LIMIT 1000)`, [before],
            )
            await this.opts.prune(tx, before)
        })
    }

    private exact(value: unknown) {
        if (returning(value).length !== 1) throw new OutboxLeaseError()
    }
}

export class OutboxLeaseError extends Error {}
