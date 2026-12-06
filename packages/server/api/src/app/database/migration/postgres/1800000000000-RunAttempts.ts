import { QueryRunner } from 'typeorm'
import { Migration } from '../../migration'

export class RunAttempts1800000000000 implements Migration {
    name = 'RunAttempts1800000000000'
    breaking = false
    release = '0.83.0'

    async up(query: QueryRunner): Promise<void> {
        await query.query('ALTER TABLE "flow_run" ADD "attempt" integer NOT NULL DEFAULT \'1\'')
        await query.query('ALTER TABLE "flow_run" ADD "attemptRoot" character varying(21)')
        await query.query('ALTER TABLE "flow_run" ADD "retryOf" character varying(21)')
        await query.query('CREATE INDEX "idx_run_attempt_root" ON "flow_run" ("projectId", "attemptRoot")')
        await query.query('CREATE UNIQUE INDEX "idx_run_retry_of" ON "flow_run" ("projectId", "retryOf")')
    }

    async down(query: QueryRunner): Promise<void> {
        await query.query('DROP INDEX "public"."idx_run_retry_of"')
        await query.query('DROP INDEX "public"."idx_run_attempt_root"')
        await query.query('ALTER TABLE "flow_run" DROP COLUMN "retryOf"')
        await query.query('ALTER TABLE "flow_run" DROP COLUMN "attemptRoot"')
        await query.query('ALTER TABLE "flow_run" DROP COLUMN "attempt"')
    }
}
