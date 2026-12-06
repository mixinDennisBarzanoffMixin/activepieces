import { QueryRunner } from 'typeorm'
import { Migration } from '../../migration'

export class WebhookExpiry1803000000000 implements Migration {
    name = 'WebhookExpiry1803000000000'
    breaking = false
    release = '0.83.0'

    async up(query: QueryRunner): Promise<void> {
        // Existing keys enter the same policy at migration time; no perpetual keys remain.
        await query.query('ALTER TABLE veritly_flow_hook ADD expires TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()+interval \'30 days\'')
    }

    async down(query: QueryRunner): Promise<void> {
        await query.query('ALTER TABLE veritly_flow_hook DROP COLUMN expires')
    }
}
