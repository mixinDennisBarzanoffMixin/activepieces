import { QueryRunner } from 'typeorm'
import { Migration } from '../../migration'

export class RunnerFence1805000000000 implements Migration {
    name = 'RunnerFence1805000000000'
    breaking = false
    release = '0.83.0'

    async up(query: QueryRunner): Promise<void> {
        await query.query('ALTER TABLE veritly_flow_binding ADD COLUMN person varchar')
        await query.query('UPDATE veritly_flow_binding b SET person=f.metadata#>>\'{veritly,runnerUserId}\' FROM flow f WHERE f.id=b."flowId"')
        await query.query('ALTER TABLE veritly_flow_binding ALTER COLUMN person SET NOT NULL')
    }

    async down(query: QueryRunner): Promise<void> {
        await query.query('ALTER TABLE veritly_flow_binding DROP COLUMN person')
    }
}
