import { QueryRunner } from 'typeorm'
import { Migration } from '../../migration'

export class AuditFailure1802000000000 implements Migration {
    name = 'AuditFailure1802000000000'
    breaking = false
    release = '0.83.0'

    async up(query: QueryRunner): Promise<void> {
        // Capture at the same commit as the run transition. Never copy error text into the outbox.
        await query.query(`CREATE FUNCTION veritly_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF NEW.payload->>'state'='failed' THEN
                SELECT NEW.payload || jsonb_build_object('fault',jsonb_build_object(
                    'status',r.status,'failedStep',CASE WHEN r."failedStep" IS NULL THEN NULL ELSE
                    jsonb_build_object('displayName',r."failedStep"->>'displayName','http',r."failedStep"->'http') END))
                  INTO NEW.payload FROM flow_run r WHERE r.id=NEW.payload->>'run' AND r."flowId"=NEW."flowId";
                IF NEW.payload IS NULL THEN RAISE EXCEPTION 'Missing failed run'; END IF;
            END IF;
            RETURN NEW;
        END; $$`)
        await query.query('CREATE TRIGGER veritly_audit_failure BEFORE INSERT ON veritly_audit_delivery FOR EACH ROW EXECUTE FUNCTION veritly_audit_failure()')
        await query.query(`UPDATE veritly_audit_delivery d SET payload=d.payload || jsonb_build_object('fault',jsonb_build_object(
            'status','FAILED','failedStep',CASE WHEN r."failedStep" IS NULL THEN NULL ELSE
            jsonb_build_object('displayName',r."failedStep"->>'displayName','http',r."failedStep"->'http') END))
            FROM flow_run r WHERE r.id=d.payload->>'run' AND r."flowId"=d."flowId" AND d.delivered IS NULL AND d.payload->>'state'='failed'`)
    }

    async down(query: QueryRunner): Promise<void> {
        await query.query('DROP TRIGGER veritly_audit_failure ON veritly_audit_delivery')
        await query.query('DROP FUNCTION veritly_audit_failure()')
    }
}
