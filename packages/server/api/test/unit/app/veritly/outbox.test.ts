import { apId, ExecutionType, LATEST_JOB_DATA_SCHEMA_VERSION, RunEnvironment, StreamStepProgress, WorkerJobType } from '@activepieces/shared'
import pino from 'pino'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createPGliteDataSource } from '../../../../src/app/database/pglite-connection'
import { getMigrations } from '../../../../src/app/database/postgres-connection'
import { Outbox } from '../../../../src/app/veritly/outbox'

const db = createPGliteDataSource().setOptions({ synchronize: false, migrations: getMigrations() })
const state = { fail: true, sent: [] as string[], failed: [] as string[] }
const outbox = new Outbox({
    table: 'fixture_outbox', db: () => db,
    async enqueue(_job, id) {
        state.sent.push(id)
        if (state.fail) throw new Error('Queue response lost')
    },
    async failed(_tx, id) {
        state.failed.push(id) 
    },
    async prune() {},
})

beforeAll(async () => {
    await db.initialize()
    await db.runMigrations()
    // A real migration's queue shape, without product foreign keys, in this isolated in-memory database.
    await db.query('CREATE TABLE fixture_outbox (LIKE veritly_flow_outbox INCLUDING ALL)')
}, 10_000)

afterAll(async () => {
    await outbox.close()
    if (db.isInitialized) await db.destroy()
})

it('retains a failed enqueue, releases its lease and redelivers the same run identity', async () => {
    const id = apId()
    const job = {
        schemaVersion: LATEST_JOB_DATA_SCHEMA_VERSION, workerHandlerId: null,
        projectId: apId(), platformId: apId(), flowId: apId(), flowVersionId: apId(), runId: id,
        environment: RunEnvironment.PRODUCTION, jobType: WorkerJobType.EXECUTE_FLOW,
        payload: { type: 'inline', value: { id: 'opaque-receipt' } }, streamStepProgress: StreamStepProgress.NONE,
        logsFileId: apId(), traceContext: {}, executionType: ExecutionType.BEGIN, executeTrigger: false,
    }
    await db.query('INSERT INTO fixture_outbox(id,"runId",state,job,"availableAt") VALUES($1,$2,\'pending\',$3,now())', [apId(), id, job])
    outbox.start(pino({ enabled: false }))
    await outbox.wake()
    const first = await db.query('SELECT state,attempts,"leaseToken","leaseExpiresAt" FROM fixture_outbox')
    expect(first).toEqual([{ state: 'pending', attempts: 1, leaseToken: null, leaseExpiresAt: null }])
    state.fail = false
    await db.query('UPDATE fixture_outbox SET "availableAt"=now()')
    await Promise.all([outbox.wake(), outbox.wake()])
    expect(await db.query('SELECT state,attempts FROM fixture_outbox')).toEqual([{ state: 'delivered', attempts: 2 }])
    expect(state.sent).toEqual([id, id])
    expect(state.failed).toEqual([])
    await outbox.close()
}, 5000)

it('marks invalid durable jobs terminal rather than silently dropping their receipts', async () => {
    const id = apId()
    await db.query('INSERT INTO fixture_outbox(id,"runId",state,job,"availableAt") VALUES($1,$2,\'pending\',\'{}\',now())', [apId(), id])
    outbox.start(pino({ enabled: false }))
    await outbox.wake()
    expect(await db.query('SELECT state,failure,"leaseToken" FROM fixture_outbox WHERE "runId"=$1', [id]))
        .toEqual([{ state: 'failed', failure: 'job_invalid', leaseToken: null }])
    expect(state.failed).toEqual([id])
    await outbox.close()
}, 5000)
