import { QueryRunner } from 'typeorm'
import { Migration } from '../../migration'

export class ProjectRestore1807000000000 implements Migration {
    name = 'ProjectRestore1807000000000'
    breaking = false
    release = '0.83.0'

    async up(query: QueryRunner): Promise<void> {
        await query.query(`CREATE TABLE veritly_project_restore (
            project varchar NOT NULL, key varchar NOT NULL, capability varchar NOT NULL,
            person varchar NOT NULL, state varchar NOT NULL, items jsonb NOT NULL,
            receipt jsonb, PRIMARY KEY(project,key)
        )`)
        await query.query(`CREATE FUNCTION veritly_restore_fence() RETURNS trigger LANGUAGE plpgsql AS $$
        DECLARE item text;
        BEGIN
            IF TG_TABLE_NAME='flow' THEN item:=coalesce(NEW.id,OLD.id);
            ELSE item:=coalesce(NEW."flowId",OLD."flowId"); END IF;
            IF EXISTS(SELECT 1 FROM veritly_project_restore r,jsonb_array_elements(r.items) s
                WHERE r.state IN ('prepared','committed') AND s->>'flow'=item
                AND r.key IS DISTINCT FROM current_setting('veritly.project_restore',true)) THEN
                RAISE EXCEPTION 'Project restore is in progress' USING ERRCODE='40001';
            END IF;
            IF TG_OP='DELETE' THEN RETURN OLD; END IF;
            RETURN NEW;
        END; $$`)
        await query.query('CREATE TRIGGER veritly_restore_fence BEFORE UPDATE OR DELETE ON flow FOR EACH ROW EXECUTE FUNCTION veritly_restore_fence()')
        await query.query('CREATE TRIGGER veritly_restore_fence BEFORE INSERT OR UPDATE OR DELETE ON flow_version FOR EACH ROW EXECUTE FUNCTION veritly_restore_fence()')
    }

    async down(query: QueryRunner): Promise<void> {
        await query.query('DROP TRIGGER veritly_restore_fence ON flow_version')
        await query.query('DROP TRIGGER veritly_restore_fence ON flow')
        await query.query('DROP FUNCTION veritly_restore_fence()')
        await query.query('DROP TABLE veritly_project_restore')
    }
}
