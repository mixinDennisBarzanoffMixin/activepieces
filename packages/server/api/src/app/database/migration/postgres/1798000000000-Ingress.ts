import { QueryRunner } from 'typeorm'
import { Migration } from '../../migration'

export class Ingress1798000000000 implements Migration {
    name = 'Ingress1798000000000'
    breaking = false
    release = '0.83.2'

    async up(query: QueryRunner): Promise<void> {
        await query.query(`CREATE TABLE veritly_flow_hook (
            "flowId" varchar(21) PRIMARY KEY REFERENCES flow(id) ON DELETE CASCADE,
            digest varchar(64) NOT NULL)`)
        await query.query(`CREATE TABLE veritly_flow_event (
            id varchar(21) PRIMARY KEY, created timestamptz NOT NULL DEFAULT now(), updated timestamptz NOT NULL DEFAULT now(),
            "flowId" varchar(21) NOT NULL REFERENCES flow(id) ON DELETE CASCADE,
            event varchar(128) NOT NULL, "runId" varchar(21) NOT NULL REFERENCES flow_run(id) ON DELETE CASCADE,
            CONSTRAINT uq_flow_event_identity UNIQUE("flowId",event))`)
        await query.query(`CREATE TABLE veritly_flow_outbox (
            id varchar(21) PRIMARY KEY, created timestamptz NOT NULL DEFAULT now(), updated timestamptz NOT NULL DEFAULT now(),
            "runId" varchar(21) NOT NULL REFERENCES flow_run(id) ON DELETE CASCADE, state varchar(16) NOT NULL,
            failure varchar(32), job jsonb NOT NULL, attempts integer NOT NULL DEFAULT 0,
            "availableAt" timestamptz NOT NULL, "leaseToken" varchar(128), "leaseExpiresAt" timestamptz,
            "deliveredAt" timestamptz, "terminalAt" timestamptz, CONSTRAINT uq_flow_outbox_run UNIQUE("runId"))`)
        await query.query('CREATE INDEX idx_flow_outbox_pending ON veritly_flow_outbox(state,"availableAt")')
    }

    async down(query: QueryRunner): Promise<void> {
        await query.query('DROP TABLE veritly_flow_outbox,veritly_flow_event,veritly_flow_hook')
    }
}
