import { QueryRunner } from 'typeorm'
import { Migration } from '../../migration'

export class Membership1796000000000 implements Migration {
    name = 'Membership1796000000000'
    breaking = false
    release = '0.83.2'

    async up(query: QueryRunner): Promise<void> {
        await query.query('UPDATE project SET metadata = jsonb_set(metadata, \'{veritly,members}\', \'{}\') WHERE metadata -> \'veritly\' IS NOT NULL AND NOT (metadata -> \'veritly\' ? \'members\')')
    }

    async down(query: QueryRunner): Promise<void> {
        await query.query('UPDATE project SET metadata = metadata #- \'{veritly,members}\' WHERE metadata -> \'veritly\' IS NOT NULL')
    }
}
