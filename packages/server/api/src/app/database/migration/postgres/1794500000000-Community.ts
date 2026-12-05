import { QueryRunner } from 'typeorm'
import { system } from '../../../helper/system/system'
import { AppSystemProp } from '../../../helper/system/system-props'
import { DatabaseType } from '../../database-type'
import { Migration } from '../../migration'
import { schema } from './community-schema'

export class Community1794500000000 implements Migration {
    name = 'Community1794500000000'
    breaking = true
    release = '0.83.2'

    async up(query: QueryRunner): Promise<void> {
        if (await query.hasTable('flow')) return
        const embedded = system.get(AppSystemProp.DB_TYPE) === DatabaseType.PGLITE
        if (!embedded) await query.query('CREATE COLLATION en_natural (LOCALE = \'en-US-u-kn-true\', PROVIDER = \'icu\')')
        await query.query('CREATE EXTENSION IF NOT EXISTS "vector"')
        for (const statement of schema) await query.query(embedded ? statement.replaceAll(' COLLATE "en_natural"', '') : statement)
    }

    async down(): Promise<void> {
        throw new Error('The community baseline cannot be rolled back')
    }
}
