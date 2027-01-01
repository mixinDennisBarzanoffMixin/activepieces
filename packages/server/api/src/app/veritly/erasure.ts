import { isNil } from '@activepieces/shared'
import { Queue } from 'bullmq'
import { FastifyBaseLogger } from 'fastify'
import { EntityManager } from 'typeorm'
import { databaseConnection } from '../database/database-connection'
import { distributedLock, distributedStore } from '../database/redis-connections'
import { s3Helper } from '../file/s3-helper'
import { runsMetadataQueue } from '../flows/flow-run/flow-runs-queue'
import { systemJobsQueue } from '../helper/system-jobs/system-job'
import { redisMetadataKey } from '../workers/job'
import { jobQueue } from '../workers/job-queue/job-queue'
import { returning } from './postgres'

/** Tables that name a project without a foreign key, so deleting the project row leaves them behind. */
export const UNBOUND = [
    { table: 'store-entry', column: 'projectId', key: 'id' },
    { table: 'variable', column: 'projectId', key: 'id' },
    { table: 'mcp_oauth_token', column: 'projectId', key: 'id' },
    { table: 'mcp_oauth_authorization_code', column: 'projectId', key: 'id' },
    { table: 'knowledge_base_chunk', column: 'projectId', key: 'id' },
    { table: 'app_event_routing', column: 'projectId', key: 'id' },
    { table: 'veritly_history_preview', column: 'project', key: 'id' },
    { table: 'veritly_project_restore', column: 'project', key: 'project' },
] as const
const BATCH = 500
const SWEEP_MS = 60_000
const JOB_PAGE = 500

let timer: NodeJS.Timeout | undefined
let running: Promise<void> | undefined

/**
 * What a deleted project leaves outside the database's cascades. `record` writes it down in the transaction that deletes
 * the project row; `drain` removes it, and fails the request when it cannot, so the deletion is asked for again. A
 * second pass an hour later removes what was still on its way: an upload through a signed URL, a job that was running.
 */
export const erasure = {
    /** Every new row that names the project waits on this lock, then fails because the project is gone. */
    async lock(tx: EntityManager, id: string) {
        await tx.query('SELECT 1 FROM project WHERE id=$1 FOR UPDATE', [id])
    },

    async record(tx: EntityManager, input: { id: string, tenant: string, project: string }) {
        const files = returning<{ id: string }>(await tx.query(
            `INSERT INTO veritly_erasure ("projectId",tenant,project,key)
             SELECT "projectId",$2,$3,"s3Key" FROM file WHERE "projectId"=$1 AND "s3Key" IS NOT NULL RETURNING id`,
            [input.id, input.tenant, input.project],
        ))
        await tx.query('INSERT INTO veritly_erasure ("projectId",tenant,project) VALUES ($1,$2,$3)', [input.id, input.tenant, input.project])
        return { storedFiles: files.length, rows: await unbound(tx, input) }
    },

    /**
     * The first pass over what is written down for a workspace or one of its projects; false while some is left, also
     * while a job of a deleted project still runs: it cannot be removed, and it is retried when it fails.
     */
    async drain(log: FastifyBaseLogger, input: { tenant: string, project: string | null }): Promise<boolean> {
        const pending = async (): Promise<Entry[]> => databaseConnection().query(
            `SELECT id,"projectId",project,key FROM veritly_erasure
             WHERE due IS NULL AND tenant=$1 AND ($2::varchar IS NULL OR project=$2) ORDER BY id LIMIT $3`,
            [input.tenant, input.project, BATCH],
        )
        const entries = await pending()
        if (entries.length === 0) return true
        const done = await remove(log, entries, 1)
        await databaseConnection().query('UPDATE veritly_erasure SET due=now() + interval \'1 hour\' WHERE id=ANY($1)', [done])
        return (await pending()).length === 0
    },

    start(log: FastifyBaseLogger) {
        if (timer) return
        timer = setInterval(() => {
            if (running) return
            running = sweep(log)
                .catch((err: unknown) => log.error({ err }, 'veritly project data second pass failed, will retry'))
                .finally(() => {
                    running = undefined
                })
        }, SWEEP_MS)
        timer.unref()
    },

    async close() {
        if (timer) clearInterval(timer)
        timer = undefined
        await running
    },
}

/** The second pass, and the first one for what its caller stopped asking about (the server gives up after an hour). */
async function sweep(log: FastifyBaseLogger) {
    // One replica at a time: two would remove the same jobs.
    await distributedLock(log).runExclusive({
        key: 'veritly:erasure:sweep',
        timeoutInSeconds: 5,
        fn: async () => {
            const entries: Entry[] = await databaseConnection().query(
                `SELECT id,"projectId",project,key FROM veritly_erasure
                 WHERE due<=now() OR (due IS NULL AND created<=now() - interval '1 hour') ORDER BY created,id LIMIT $1`,
                [BATCH],
            )
            if (entries.length === 0) return
            const done = await remove(log, entries, 2)
            await databaseConnection().query('DELETE FROM veritly_erasure WHERE id=ANY($1)', [done])
        },
    })
}

/**
 * Stored objects by key; for a project's own entry, the jobs and rows that no cascade reaches. Returns the entries with
 * nothing left to do.
 */
async function remove(log: FastifyBaseLogger, entries: Entry[], pass: number) {
    const keys = entries.flatMap((entry) => isNil(entry.key) ? [] : [entry.key])
    await s3Helper(log).deleteFiles(keys)
    if (keys.length > 0) log.info({ objects: keys.length, pass }, 'veritly project stored files deleted')
    const done = entries.filter((entry) => !isNil(entry.key)).map((entry) => entry.id)
    const marks = entries.filter((entry) => isNil(entry.key))
    if (marks.length === 0) return done
    const queues: Queue[] = [...jobQueue(log).getAllQueues(), runsMetadataQueue(log).get(), systemJobsQueue]
    const active = (await Promise.all(queues.map((queue) => queue.getJobs(['active'])))).flat()
    const idle = marks.filter((entry) => !active.some((job) => job?.data?.projectId === entry.projectId))
    if (idle.length === 0) return done
    const removed = await jobs(queues, new Set(idle.map((entry) => entry.projectId)))
    for (const entry of idle) {
        const rows = await unbound(databaseConnection().manager, { id: entry.projectId, project: entry.project })
        log.info({ project: entry.projectId, jobs: removed.filter((id) => id === entry.projectId).length, rows, pass }, 'veritly project jobs and leftovers deleted')
    }
    return [...done, ...idle.map((entry) => entry.id)]
}

async function unbound(tx: EntityManager, target: { id: string, project: string }) {
    const counts: Record<string, number> = {}
    for (const item of UNBOUND) {
        const rows = returning<unknown>(
            await tx.query(`DELETE FROM "${item.table}" WHERE "${item.column}"=$1 RETURNING 1`, [target[item.key]]),
        )
        if (rows.length > 0) counts[item.table] = rows.length
    }
    return counts
}

/**
 * Queued, delayed and finished jobs carry what they were given, a stored credential among it. One walk through the queues
 * for all the projects; returns the project of every job it removed.
 */
async function jobs(queues: Queue[], projects: Set<string>) {
    const removed: string[] = []
    for (const queue of queues) {
        const found = []
        for (let start = 0; ; start += JOB_PAGE) {
            const page = await queue.getJobs(['waiting', 'delayed', 'prioritized', 'paused', 'completed', 'failed'], start, start + JOB_PAGE - 1)
            if (page.length === 0) break
            found.push(...page.filter((job) => projects.has(job?.data?.projectId)))
        }
        for (const job of found) {
            if (!isNil(job.data.runId)) await distributedStore.delete(redisMetadataKey(job.data.runId))
            await job.remove()
            removed.push(job.data.projectId)
        }
    }
    return removed
}

type Entry = { id: string, projectId: string, project: string, key: string | null }
