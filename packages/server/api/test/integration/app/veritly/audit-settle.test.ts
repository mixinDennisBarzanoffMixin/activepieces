import pino from 'pino'
import { DataSource } from 'typeorm'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { AuditDelivery1801000000000 } from '../../../../src/app/database/migration/postgres/1801000000000-AuditDelivery'
import { AuditFailure1802000000000 } from '../../../../src/app/database/migration/postgres/1802000000000-AuditFailure'
import { ProjectRestore1807000000000 } from '../../../../src/app/database/migration/postgres/1807000000000-ProjectRestore'
import { beforeRotation, Delivery } from '../../../../src/app/veritly/audit-delivery'

const url = process.env.SERVER_POSTGRES_URL
if (!url || !/^\/server_test_[a-f0-9]+$/.test(new URL(url).pathname)) {
    throw new Error('Run this test through Veritly script/with-server-db.ts; it requires an owned disposable database')
}
const db = new DataSource({ type: 'postgres', url, synchronize: false, entities: [], migrations: [], extra: { connectionTimeoutMillis: 3000 } })
beforeAll(async () => {
    await db.initialize()
    for (const sql of `CREATE TABLE flow(id varchar PRIMARY KEY, metadata jsonb);
        CREATE TABLE veritly_flow_binding("flowId" varchar PRIMARY KEY REFERENCES flow(id),person varchar NOT NULL DEFAULT 'first');
        CREATE TABLE flow_version(id varchar PRIMARY KEY,"flowId" varchar,"displayName" text,state text,created timestamptz,updated timestamptz);
        CREATE TABLE flow_run(id varchar PRIMARY KEY,"flowId" varchar,status text,updated timestamptz,"failedStep" jsonb);
        CREATE TABLE waitpoint("flowRunId" varchar,type text)`.split(';')) await db.query(sql)
    await new AuditDelivery1801000000000().up(db.createQueryRunner())
    await new AuditFailure1802000000000().up(db.createQueryRunner())
    await new ProjectRestore1807000000000().up(db.createQueryRunner())
}, 5000)

afterAll(async () => {
    if (db.isInitialized) await db.destroy()
})

it('settles a save before its runner is replaced: waits for the send in flight, keeps a failed one', async () => {
    const flow = 'settle'
    await db.query(`INSERT INTO flow(id,metadata) VALUES('settle','{"veritly":{"path":"flows/Settle.auto"}}')`)
    await db.query(`INSERT INTO veritly_flow_binding VALUES('settle')`)
    await db.query(`INSERT INTO flow_version(id,"flowId","displayName",state,created,updated) VALUES('held','settle','Held','LOCKED',now(),now())`)
    const log = pino({ enabled: false })
    const down = new Delivery({ db: () => db, send: async () => {
        throw new Error('Bridge unavailable') 
    } })
    await expect(down.settle(flow, log)).rejects.toThrow('Bridge unavailable')
    expect(await db.query(`SELECT delivered FROM veritly_audit_delivery WHERE "flowId"='settle'`)).toEqual([{ delivered: null }])
    const sent: string[] = []
    const gate = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()
    const slow = new Delivery({ db: () => db, send: async (id, payload) => {
        if (id !== flow) return
        entered.resolve()
        await gate.promise
        sent.push(payload.run)
    } })
    const first = slow.settle(flow, log)
    await entered.promise
    let done = false
    const second = slow.settle(flow, log).then(() => {
        done = true 
    })
    await new Promise((next) => setTimeout(next, 200))
    expect(done).toBe(false)
    gate.resolve()
    await Promise.all([first, second])
    expect(sent).toEqual(['held'])
    await db.transaction((tx) => beforeRotation({ tx, flow }))
}, 5000)
