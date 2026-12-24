import pino from 'pino'
import { DataSource } from 'typeorm'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { AuditDelivery1801000000000 } from '../../../../src/app/database/migration/postgres/1801000000000-AuditDelivery'
import { AuditFailure1802000000000 } from '../../../../src/app/database/migration/postgres/1802000000000-AuditFailure'
import { WebhookExpiry1803000000000 } from '../../../../src/app/database/migration/postgres/1803000000000-WebhookExpiry'
import { ProjectRestore1807000000000 } from '../../../../src/app/database/migration/postgres/1807000000000-ProjectRestore'
import { encryptUtils } from '../../../../src/app/helper/encryption'
import { beforeRotation, Delivery } from '../../../../src/app/veritly/audit-delivery'
import { Expiries } from '../../../../src/app/veritly/expiry'

const url = process.env.SERVER_POSTGRES_URL
if (!url || !/^\/server_test_[a-f0-9]+$/.test(new URL(url).pathname)) {
    throw new Error('Run this test through Veritly script/with-server-db.ts; it requires an owned disposable database')
}
const db = new DataSource({ type: 'postgres', url, synchronize: false, entities: [], migrations: [], extra: { connectionTimeoutMillis: 3000 } })
const state = { fail: true, sent: [] as string[] }
const delivery = new Delivery({ db: () => db, send: async (_flow, payload) => {
    state.sent.push(payload.run)
    if (state.fail) throw new Error('Bridge unavailable')
} })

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
    await db.query(`INSERT INTO flow VALUES('flow','{"veritly":{"path":"flows/Test.auto"}}')`)
    await db.query(`INSERT INTO veritly_flow_binding VALUES('flow')`)
}, 5000)

beforeAll(async () => {
    for (const sql of `CREATE TABLE project(id varchar PRIMARY KEY,"platformId" varchar);
        INSERT INTO project VALUES('project','platform');
        ALTER TABLE flow ADD "projectId" varchar DEFAULT 'project',ADD "publishedVersionId" varchar;
        ALTER TABLE flow_version ADD trigger jsonb;
        CREATE TABLE app_connection(id varchar PRIMARY KEY,"externalId" varchar,"platformId" varchar,"projectIds" varchar[],"displayName" text,value jsonb);
        CREATE TABLE veritly_flow_hook("flowId" varchar PRIMARY KEY REFERENCES flow(id),digest varchar NOT NULL);
        INSERT INTO veritly_flow_hook VALUES('flow',repeat('a',64))`.split(';')) await db.query(sql)
    await new WebhookExpiry1803000000000().up(db.createQueryRunner())
}, 5000)

afterAll(async () => {
    await delivery.close()
    if (db.isInitialized) {
        await new AuditFailure1802000000000().down(db.createQueryRunner())
        await new AuditDelivery1801000000000().down(db.createQueryRunner())
        await db.destroy()
    }
})

it('commits audit work with the edit, retries bridge failure and fences concurrent delivery', async () => {
    await expect(db.transaction(async (tx) => {
        await tx.query(`INSERT INTO flow_version VALUES('discard','flow','Discard','LOCKED',now(),now())`)
        throw new Error('Rollback')
    })).rejects.toThrow('Rollback')
    expect(await db.query('SELECT count(*)::int count FROM veritly_audit_delivery')).toEqual([{ count: 0 }])
    await db.query(`INSERT INTO flow_version VALUES('version','flow','Test','DRAFT',now(),now())`)
    await db.query(`UPDATE flow_version SET state='LOCKED'`)
    expect(await db.query(`SELECT payload->>'state' state,payload#>>'{version,revision}' revision FROM veritly_audit_delivery`)).toEqual([{ state: 'saved', revision: '1' }])
    delivery.start(pino({ enabled: false }))
    await delivery.close()
    expect(await db.query('SELECT attempts,delivered FROM veritly_audit_delivery')).toEqual([{ attempts: 1, delivered: null }])
    state.fail = false
    await db.query('UPDATE veritly_audit_delivery SET available=now()')
    delivery.start(pino({ enabled: false }))
    delivery.start(pino({ enabled: false }))
    await delivery.close()
    expect(await db.query('SELECT count(*)::int count FROM veritly_audit_delivery WHERE delivered IS NOT NULL')).toEqual([{ count: 1 }])
    expect(state.sent).toEqual(['version', 'version'])
}, 5000)

it('captures person waits and restore provenance but excludes delay waits', async () => {
    for (const sql of `INSERT INTO flow_run(id,"flowId",status,updated) VALUES('delay','flow','RUNNING',now()),('person','flow','RUNNING',now());
        INSERT INTO waitpoint VALUES('delay','DELAY'),('person','WEBHOOK');
        UPDATE flow_run SET status='PAUSED';
        UPDATE flow SET metadata=jsonb_set(metadata,'{veritly,history}','{"version":"source"}')`.split(';')) await db.query(sql)
    expect(await db.query(`SELECT payload->>'run' run,payload->>'state' state FROM veritly_audit_delivery WHERE payload->>'state' IN ('waiting','restored') ORDER BY id`))
        .toEqual([{ run: 'person', state: 'waiting' }, { run: 'version', state: 'restored' }])
}, 5000)

it('fences edits and holds provisional restore audit until the coordinator finishes', async () => {
    await db.query(`INSERT INTO veritly_project_restore VALUES('native','restore',repeat('a',64),'person','prepared','[{"flow":"flow"}]',NULL)`)
    await expect(db.query(`UPDATE flow SET metadata=metadata WHERE id='flow'`)).rejects.toThrow('Project restore is in progress')
    await expect(db.query(`INSERT INTO flow_version(id,"flowId",state,created,updated) VALUES('blocked','flow','DRAFT',now(),now())`)).rejects.toThrow('Project restore is in progress')
    await db.transaction(async (tx) => {
        await tx.query(`SELECT set_config('veritly.project_restore','restore',true)`)
        await tx.query(`INSERT INTO flow_version(id,"flowId","displayName",state,created,updated) VALUES('provisional','flow','Restored','LOCKED',now(),now())`)
    })
    await expect(delivery.flush('flow', pino({ enabled: false }))).rejects.toThrow('Project restore is in progress')
    delivery.start(pino({ enabled: false }))
    await delivery.close()
    expect(await db.query(`SELECT delivered FROM veritly_audit_delivery WHERE payload->>'run'='provisional'`)).toEqual([{ delivered: null }])
    await db.query(`UPDATE veritly_project_restore SET state='finished',items='[]' WHERE key='restore'`)
    delivery.start(pino({ enabled: false }))
    await delivery.close()
    expect(await db.query(`SELECT delivered IS NOT NULL delivered FROM veritly_audit_delivery WHERE payload->>'run'='provisional'`)).toEqual([{ delivered: true }])
}, 5000)

it('indexes a pending saved version synchronously before deletion can revoke its runner', async () => {
    await db.query(`INSERT INTO flow(id,metadata) VALUES('flush','{"veritly":{"path":"flows/Flush.auto"}}')`)
    await db.query(`INSERT INTO veritly_flow_binding VALUES('flush')`)
    await db.query(`INSERT INTO flow_version(id,"flowId","displayName",state,created,updated) VALUES('flush-version','flush','Flush','LOCKED',now(),now())`)
    const sent: string[] = []
    const scoped = new Delivery({ db: () => db, send: async (_flow, payload) => { sent.push(payload.run) } })
    await scoped.flush('flush', pino({ enabled: false }))
    expect(sent).toEqual(['flush-version'])
    expect(await db.query(`SELECT delivered IS NOT NULL delivered FROM veritly_audit_delivery WHERE "flowId"='flush'`)).toEqual([{ delivered: true }])
    await scoped.flush('flush', pino({ enabled: false }))
    expect(sent).toEqual(['flush-version'])
}, 5000)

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
    try {
        // The second settle is really waiting on the first one's row lock.
        await expect.poll(async () => db.query(`SELECT count(*)::int count FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'`), { timeout: 3000 }).toEqual([{ count: 1 }])
        expect(done).toBe(false)
    }
    finally {
        gate.resolve()
    }
    await Promise.all([first, second])
    expect(sent).toEqual(['held'])
    await db.transaction((tx) => beforeRotation({ tx, flow }))
}, 5000)

it('captures safe failure metadata in the run transaction before retries or later run changes', async () => {
    await db.query(`INSERT INTO flow_run VALUES('failure','flow','FAILED',now(),$1)`, [JSON.stringify({ displayName: 'Write to Sheet', http: 404, message: 'private provider body' })])
    await db.query(`UPDATE flow_run SET "failedStep"=NULL,status='SUCCEEDED' WHERE id='failure'`)
    const [row] = await db.query(`SELECT payload FROM veritly_audit_delivery WHERE payload->>'run'='failure' AND payload->>'state'='failed'`)
    expect(row.payload.fault).toEqual({ status: 'FAILED', failedStep: { displayName: 'Write to Sheet', http: 404 } })
    expect(JSON.stringify(row.payload)).not.toContain('private provider body')
}, 5000)

it('keeps queued edits and runs with their runner until delivery succeeds', async () => {
    const flow = 'transfer'
    await db.query(`INSERT INTO flow(id,metadata) VALUES('transfer','{"veritly":{"path":"flows/Transfer.auto"}}')`)
    await db.query(`INSERT INTO veritly_flow_binding VALUES('transfer')`)
    await db.query(`INSERT INTO flow_version(id,"flowId","displayName",state,created,updated) VALUES('prior','transfer','Prior','LOCKED',now(),now())`)
    await db.query(`INSERT INTO flow_run(id,"flowId",status,updated) VALUES('execution','transfer','RUNNING',now())`)
    const transfer = () => db.transaction(async (tx) => {
        await beforeRotation({ tx, flow })
        await tx.query(`UPDATE veritly_flow_binding SET person='second' WHERE "flowId"=$1`, [flow])
    })
    const sent: string[] = []
    const scoped = new Delivery({ db: () => db, send: async (id, payload) => {
        if (id !== flow) return
        const [row] = await db.query('SELECT person FROM veritly_flow_binding WHERE "flowId"=$1', [flow])
        sent.push(`${payload.run}:${row.person}`)
    } })
    const log = pino({ enabled: false })
    await expect(transfer()).rejects.toMatchObject({ error: { code: 'FLOW_OPERATION_IN_PROGRESS' } })
    await scoped.flush(flow, log)
    await expect(transfer()).rejects.toMatchObject({ error: { code: 'FLOW_OPERATION_IN_PROGRESS' } })
    scoped.start(log)
    await scoped.close()
    await transfer()
    await db.query(`INSERT INTO flow_run(id,"flowId",status,updated) VALUES('next','transfer','RUNNING',now())`)
    scoped.start(log)
    await scoped.close()
    expect(sent).toEqual(['prior:first', 'execution:first', 'next:second'])
}, 5000)

it('serializes a concurrent audit insert with consent replacement', async () => {
    const flow = 'concurrent'
    await db.query(`INSERT INTO flow(id,metadata) VALUES('concurrent','{"veritly":{"path":"flows/Concurrent.auto"}}')`)
    await db.query(`INSERT INTO veritly_flow_binding VALUES('concurrent')`)
    const insert = () => db.transaction(async (tx) => {
        await tx.query("SET LOCAL lock_timeout='250ms'")
        await tx.query(`INSERT INTO flow_run(id,"flowId",status,updated) VALUES('during',$1,'RUNNING',now())`, [flow])
    })
    await db.transaction(async (tx) => {
        await beforeRotation({ tx, flow })
        await expect(insert()).rejects.toMatchObject({ code: '55P03' })
    })
    await insert()
    expect(await db.query('SELECT delivered FROM veritly_audit_delivery WHERE "flowId"=$1', [flow])).toEqual([{ delivered: null }])
}, 5000)

it('projects only referenced non-refreshable OAuth expiry and expires existing webhook keys', async () => {
    const value = { type: 'OAUTH2', access_token: 'private-access-token', refresh_token: '', claimed_at: 1893452400, expires_in: 3600,
        client_id: 'client', client_secret: 'private-client-secret', token_url: 'https://example.invalid/token', scope: '', token_type: 'Bearer' }
    const cipher = await encryptUtils.encryptObject(value)
    await db.query(`INSERT INTO app_connection VALUES('connection','referenced','platform',ARRAY['project'],'Sales OAuth',$1),('foreign','referenced','platform',ARRAY['elsewhere'],'Private foreign connection',$1)`, [cipher])
    await db.query(`UPDATE flow_version SET trigger=$1 WHERE id='version'`, [{ name: 'trigger', type: 'PIECE_TRIGGER', settings: { input: { auth: "{{connections['referenced']}}" } } }])
    await db.query(`UPDATE flow SET "publishedVersionId"='version' WHERE id='flow'`)
    const worker = new Expiries(() => db)
    const input = await worker.snapshot('flow')
    expect(input?.items.find(item => item.kind === 'oauth')).toEqual({ id: 'connection', kind: 'oauth', name: 'Sales OAuth', expires: 1893456000 })
    expect(input?.items.some(item => item.id === 'foreign')).toBe(false)
    const hook = input?.items.find(item => item.kind === 'webhook')
    expect(hook?.expires).toBeGreaterThan(Date.now() / 1000 + 29 * 86400)
    expect(hook?.expires).toBeLessThan(Date.now() / 1000 + 31 * 86400)
    expect(JSON.stringify(input)).not.toContain('private-')
    expect(JSON.stringify(input)).not.toContain('refresh_token')
    await db.query(`UPDATE app_connection SET value=$1 WHERE id='connection'`, [await encryptUtils.encryptObject({ ...value, refresh_token: 'private-refresh-token' })])
    await db.query(`DELETE FROM veritly_flow_hook WHERE "flowId"='flow'`)
    expect((await worker.snapshot('flow'))?.items).toEqual([])
}, 5000)
