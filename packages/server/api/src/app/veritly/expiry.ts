import { AppConnectionValue, flowStructureUtil, FlowVersion } from '@activepieces/shared'
import { CredentialExpiry, FlowExpiries } from '@veritly/contracts'
import { FastifyBaseLogger } from 'fastify'
import { DataSource } from 'typeorm'
import { databaseConnection } from '../database/database-connection'
import { EncryptedObject, encryptUtils } from '../helper/encryption'
import { binding } from './binding'
import { expiry } from './expiry-value'

export class Expiries {
    private timer: NodeJS.Timeout | undefined
    private running: Promise<void> | undefined

    constructor(private readonly db: () => DataSource) {}

    start(log: FastifyBaseLogger) {
        if (this.timer) return
        const tick = () => {
            if (this.running) return
            this.running = this.reconcile(log).catch(() => log.warn('Credential expiry reconciliation will retry'))
                .finally(() => {
                    this.running = undefined
                })
        }
        this.timer = setInterval(tick, 60_000)
        this.timer.unref()
        tick()
    }

    async close() {
        if (this.timer) clearInterval(this.timer)
        this.timer = undefined
        await this.running
    }

    async snapshot(flow: string): Promise<Omit<FlowExpiries, 'credential'> | undefined> {
        return this.db().transaction('REPEATABLE READ', async (tx) => {
            const clocks: { updated: number }[] = await tx.query('SELECT floor(extract(epoch FROM transaction_timestamp())*1000)::float8 updated')
            const rows: { project: string, platform: string, published: string | null, path: string }[] = await tx.query(`SELECT f."projectId" project,p."platformId" platform,f."publishedVersionId" published,f.metadata#>>'{veritly,path}' path
                FROM veritly_flow_binding b JOIN flow f ON f.id=b."flowId" JOIN project p ON p.id=f."projectId" WHERE f.id=$1`, [flow])
            const row = rows[0]
            if (!row) return undefined
            if (!row.path) throw new Error('Flow target is missing')
            const versions: FlowVersion[] = await tx.query('SELECT * FROM flow_version WHERE "flowId"=$1 AND (state=\'DRAFT\' OR id=$2) ORDER BY created DESC,id', [flow, row.published])
            const version = versions[0]
            if (!version) throw new Error('Flow definition is missing')
            const ids = [...new Set(versions.flatMap(version => flowStructureUtil.extractConnectionIds(version)))]
            const connections: { id: string, displayName: string, value: EncryptedObject }[] = ids.length ? await tx.query('SELECT id,"displayName",value FROM app_connection WHERE "platformId"=$1 AND "projectIds"@>ARRAY[$2]::varchar[] AND "externalId"=ANY($3) ORDER BY id', [row.platform, row.project, ids]) : []
            const tokens = (await Promise.all(connections.map(async (connection): Promise<CredentialExpiry | null> => {
                // Decrypt locally to read expiry metadata; do not retrieve/refresh the provider connection.
                const expires = expiry(await encryptUtils.decryptObject<AppConnectionValue>(connection.value))
                return expires === null ? null : { id: connection.id, kind: 'oauth', name: label(connection.displayName), expires }
            }))).filter((item): item is CredentialExpiry => item !== null)
            const hooks: { expires: string }[] = await tx.query('SELECT expires FROM veritly_flow_hook WHERE "flowId"=$1', [flow])
            const items = [...tokens, ...hooks.map((hook): CredentialExpiry => ({ id: flow, kind: 'webhook', name: label(version.displayName), expires: Math.floor(Date.parse(hook.expires) / 1000) }))]
            if (items.length > 100) throw new Error('Too many credential expiry references')
            if (!clocks[0]) throw new Error('Snapshot clock is missing')
            return { flow, path: `/${row.path.replace(/^\/+/, '')}`, updated: clocks[0].updated, items }
        })
    }

    private async reconcile(log: FastifyBaseLogger) {
        const rows: { flowId: string }[] = await this.db().query('SELECT "flowId" FROM veritly_flow_binding ORDER BY "flowId"')
        for (const row of rows) {
            await this.snapshot(row.flowId).then(async (input) => {
                if (input) await binding(log).expiries(input)
            }).catch(() => log.warn({ flow: row.flowId }, 'Credential expiry reconciliation will retry'))
        }
    }
}

function label(value: string) {
    const name = Array.from(value.replace(/\p{Cc}/gu, ' ').trim()).slice(0, 48).join('')
    if (!name) throw new Error('Credential display name is missing')
    return name
}

export const expiries = new Expiries(databaseConnection)
