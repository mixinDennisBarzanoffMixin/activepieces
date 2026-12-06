import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Community1794500000000 } from '../../../../src/app/database/migration/postgres/1794500000000-Community'
import { createPGliteDataSource } from '../../../../src/app/database/pglite-connection'
import { getMigrations } from '../../../../src/app/database/postgres-connection'
import { FlagEntity } from '../../../../src/app/flags/flag.entity'

const source = createPGliteDataSource().setOptions({ synchronize: false, migrations: getMigrations() })

beforeAll(async () => {
    await source.initialize()
    await source.runMigrations()
}, 10000)

afterAll(async () => {
    if (source.isInitialized) await source.destroy()
})

describe('community database', () => {
    it('creates flow, run, waitpoint and Veritly delivery storage without enterprise entities', async () => {
        const query = source.createQueryRunner()
        expect(await query.hasTable('flow')).toBe(true)
        expect(await query.hasTable('flow_run')).toBe(true)
        expect(await query.hasTable('waitpoint')).toBe(true)
        expect(await query.hasTable('veritly_office_registration')).toBe(true)
        expect(await query.hasTable('veritly_flow_hook')).toBe(true)
        expect(await query.hasTable('veritly_flow_event')).toBe(true)
        expect(await query.hasTable('veritly_flow_outbox')).toBe(true)
        expect((await query.getTable('veritly_flow_event'))?.foreignKeys.some((key) => key.columnNames.includes('runId'))).toBe(false)
        expect(source.hasMetadata('platform_plan')).toBe(false)
        expect(source.hasMetadata('project_member')).toBe(false)
        await query.release()
    })

    it('adopts an existing community schema and preserves its data', async () => {
        await source.getRepository(FlagEntity).save({ id: 'community-preserve', value: true })
        const query = source.createQueryRunner()
        await new Community1794500000000().up(query)
        expect((await source.getRepository(FlagEntity).findOneByOrFail({ id: 'community-preserve' })).value).toBe(true)
        expect(await source.runMigrations()).toHaveLength(0)
        await query.release()
    })
})
