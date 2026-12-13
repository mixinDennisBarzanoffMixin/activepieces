import { randomUUID } from 'node:crypto'
import { FastifyBaseLogger } from 'fastify'
import { databaseConnection } from '../../database/database-connection'
import { returning as postgresReturningRows } from '../postgres'
import { unsubscribe } from '../veritly-office.service'

const BATCH = 8
const LEASE_MS = 30_000
const SWEEP_MS = 3_000
const MAX_ATTEMPTS = 10_080

let timer: NodeJS.Timeout | undefined
let running: Promise<void> | undefined
let logger: FastifyBaseLogger | undefined

export const officeRegistrationCleanup = {
    start(log: FastifyBaseLogger) {
        if (timer) return
        logger = log
        timer = setInterval(() => void officeRegistrationCleanup.wake(), SWEEP_MS)
        timer.unref()
        void officeRegistrationCleanup.wake()
    },

    async wake() {
        if (running) return running
        if (!logger) return
        const log = logger
        running = drain(log)
            .catch((err: unknown) =>
                log.error({ err }, 'Office registration cleanup sweep failed'),
            )
            .finally(() => {
                running = undefined
            })
        return running
    },

    async close() {
        if (timer) clearInterval(timer)
        timer = undefined
        await running
        logger = undefined
    },

    async removeFlow(input: {
        log: FastifyBaseLogger
        project: string
        flow: string
    }) {
        await databaseConnection().query(
            `UPDATE veritly_office_registration
             SET state = CASE WHEN state = 'active' THEN 'deleting' ELSE state END,
                 "cleanupAt" = now(),
                 updated = now()
             WHERE "projectId" = $1
               AND "flowId" = $2
               AND state IN ('destination_pending', 'hook_pending', 'active', 'deleting', 'idle')`,
            [input.project, input.flow],
        )
        await drain(input.log)
        const rows: Array<{ id: string }> = await databaseConnection().query(
            `SELECT id
             FROM veritly_office_registration
             WHERE "projectId" = $1
               AND "flowId" = $2
               AND state <> 'deleted'
             LIMIT 1`,
            [input.project, input.flow],
        )
        if (rows.length !== 0) throw new OfficeRegistrationCleanupIncompleteError()
    },
}

async function drain(log: FastifyBaseLogger): Promise<void> {
    const rows = await claim()
    await Promise.all(
        rows.map((row) =>
            clean(log, row).catch(async () => {
                await fail(row)
                log.warn(
                    { registrationId: row.id, attempts: row.cleanupAttempts },
                    'Office registration cleanup deferred',
                )
            }),
        ),
    )
    if (rows.length === BATCH) await drain(log)
}

async function clean(log: FastifyBaseLogger, row: CleanupRow) {
    await renew(row)
    await unsubscribe(log, row, true)
    if (!row.destinationId) {
        const deleted = postgresReturningRows<{ id: string }>(await databaseConnection().query(
            `DELETE FROM veritly_office_registration
             WHERE id = $1 AND state = 'purging' AND "cleanupToken" = $2 AND "destinationId" IS NULL
             RETURNING id`,
            [row.id, row.cleanupToken],
        ))
        if (deleted.length !== 1) throw new OfficeRegistrationCleanupLeaseError()
        return
    }
    const result = postgresReturningRows<{ id: string }>(
        await databaseConnection().query(
            `UPDATE veritly_office_registration
         SET state = 'deleted',
             "cleanupAt" = NULL,
             "cleanupToken" = NULL,
             "cleanupExpiresAt" = NULL,
             "deletedAt" = now(),
             updated = now()
         WHERE id = $1
           AND state = 'purging'
           AND "cleanupToken" = $2
         RETURNING id`,
            [row.id, row.cleanupToken],
        ),
    )
    if (result.length !== 1) throw new OfficeRegistrationCleanupLeaseError()
}

async function renew(row: CleanupRow) {
    const result = postgresReturningRows<{ id: string }>(
        await databaseConnection().query(
            `UPDATE veritly_office_registration
         SET "cleanupExpiresAt" = $3,
             updated = now()
         WHERE id = $1
           AND state = 'purging'
           AND "cleanupToken" = $2
         RETURNING id`,
            [row.id, row.cleanupToken, new Date(Date.now() + LEASE_MS).toISOString()],
        ),
    )
    if (result.length !== 1) throw new OfficeRegistrationCleanupLeaseError()
}

async function claim(): Promise<CleanupRow[]> {
    const token = randomUUID()
    return databaseConnection().transaction(async (manager) =>
        postgresReturningRows<CleanupRow>(
            await manager.query(
                `WITH next AS (
             SELECT id
             FROM veritly_office_registration
             WHERE (
                    state IN ('destination_pending', 'hook_pending', 'deleting', 'idle')
                    AND "cleanupAt" <= now()
                 ) OR (
                    state = 'purging'
                    AND "cleanupExpiresAt" <= now()
                 )
             ORDER BY "cleanupAt", id
             FOR UPDATE SKIP LOCKED
             LIMIT $1
         )
         UPDATE veritly_office_registration item
         SET state = 'purging',
             "cleanupToken" = $2,
             "cleanupExpiresAt" = $3,
             "cleanupAttempts" = LEAST("cleanupAttempts" + 1, $4),
             updated = now()
         FROM next
         WHERE item.id = next.id
         RETURNING item.*`,
                [
                    BATCH,
                    token,
                    new Date(Date.now() + LEASE_MS).toISOString(),
                    MAX_ATTEMPTS,
                ],
            ),
        ),
    )
}

async function fail(row: CleanupRow) {
    const terminal = row.cleanupAttempts >= MAX_ATTEMPTS
    const result = postgresReturningRows<{ id: string }>(
        await databaseConnection().query(
            `UPDATE veritly_office_registration
         SET state = CASE
                 WHEN $3 THEN 'cleanup_failed'
                 WHEN "destinationId" IS NULL THEN 'destination_pending'
                 WHEN "webhookId" IS NULL THEN 'hook_pending'
                 ELSE 'idle'
             END,
             "cleanupAt" = CASE WHEN $3 THEN NULL ELSE now() + interval '1 minute' END,
             "cleanupToken" = NULL,
             "cleanupExpiresAt" = NULL,
             "deletedAt" = CASE WHEN $3 THEN now() ELSE NULL END,
             updated = now()
         WHERE id = $1
           AND state = 'purging'
           AND "cleanupToken" = $2
         RETURNING id`,
            [row.id, row.cleanupToken, terminal],
        ),
    )
    if (result.length !== 1) throw new OfficeRegistrationCleanupLeaseError()
}

export class OfficeRegistrationCleanupLeaseError extends Error {}
export class OfficeRegistrationCleanupIncompleteError extends Error {}

type CleanupRow = {
    id: string
    projectId: string
    flowId: string
    trigger: string
    endpoint: string
    event: string
    fileId: string
    sheetId: string
    generation: string
    destinationId: string | null
    registrationId: string | null
    webhookId: string | null
    cleanupAttempts: number
    cleanupToken: string
}
