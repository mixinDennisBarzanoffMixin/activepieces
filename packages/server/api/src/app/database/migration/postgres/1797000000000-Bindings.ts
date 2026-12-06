import { QueryRunner } from 'typeorm'
import { Migration } from '../../migration'

export class Bindings1797000000000 implements Migration {
    name = 'Bindings1797000000000'
    breaking = false
    release = '0.83.2'

    async up(query: QueryRunner): Promise<void> {
        await query.query('CREATE TABLE veritly_flow_binding ("flowId" varchar PRIMARY KEY REFERENCES flow(id) ON DELETE CASCADE, credential jsonb NOT NULL)')
    }

    async down(query: QueryRunner): Promise<void> {
        await query.query('DROP TABLE veritly_flow_binding')
    }
}
