import { QueryRunner } from 'typeorm'
import { Migration } from '../../migration'

export class RunRunners1809000000000 implements Migration {
    name = 'RunRunners1809000000000'
    breaking = false
    release = '0.83.0'

    async up(query: QueryRunner): Promise<void> {
        // No backfill: the identity of an earlier run was never recorded. A production run row
        // is written asynchronously, so there is deliberately no foreign key to flow_run.
        await query.query(`CREATE TABLE veritly_run_runner (
            "runId" varchar(21) NOT NULL, person varchar NOT NULL,
            "projectId" varchar(21) NOT NULL,
            "flowId" varchar(21) NOT NULL REFERENCES flow(id) ON DELETE CASCADE,
            created timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY ("runId", person))`)
        await query.query('CREATE INDEX idx_run_runner_flow ON veritly_run_runner ("flowId")')
    }

    async down(query: QueryRunner): Promise<void> {
        await query.query('DROP TABLE veritly_run_runner')
    }
}
