import { QueryRunner } from 'typeorm'
import { Migration } from '../../migration'

export class NativeFailure1806000000000 implements Migration {
    name = 'NativeFailure1806000000000'
    breaking = false
    release = '0.83.0'

    async up(query: QueryRunner): Promise<void> {
        await query.query(definition(true))
    }

    async down(query: QueryRunner): Promise<void> {
        await query.query(definition(false))
    }
}

function definition(enabled: boolean) {
    const code = enabled ? ' || CASE WHEN r."failedStep"->>\'code\' IN (\'tls\',\'network\',\'warehouse\') THEN jsonb_build_object(\'code\',r."failedStep"->>\'code\') ELSE \'{}\'::jsonb END' : ''
    return `CREATE OR REPLACE FUNCTION veritly_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
        IF NEW.payload->>'state'='failed' THEN
            SELECT NEW.payload || jsonb_build_object('fault',jsonb_build_object(
                'status',r.status,'failedStep',CASE WHEN r."failedStep" IS NULL THEN NULL ELSE
                jsonb_build_object('displayName',r."failedStep"->>'displayName','http',r."failedStep"->'http')${code} END))
              INTO NEW.payload FROM flow_run r WHERE r.id=NEW.payload->>'run' AND r."flowId"=NEW."flowId";
            IF NEW.payload IS NULL THEN RAISE EXCEPTION 'Missing failed run'; END IF;
        END IF;
        RETURN NEW;
    END; $$`
}
