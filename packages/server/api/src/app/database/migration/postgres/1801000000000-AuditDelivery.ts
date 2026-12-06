import { QueryRunner } from 'typeorm'
import { Migration } from '../../migration'

export class AuditDelivery1801000000000 implements Migration {
    name = 'AuditDelivery1801000000000'
    breaking = false
    release = '0.83.0'

    async up(query: QueryRunner): Promise<void> {
        await query.query(`CREATE TABLE veritly_audit_delivery (
            id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            "flowId" varchar NOT NULL REFERENCES veritly_flow_binding("flowId") ON DELETE CASCADE,
            payload jsonb NOT NULL, attempts integer NOT NULL DEFAULT 0,
            available timestamptz NOT NULL DEFAULT now(), delivered timestamptz
        )`)
        await query.query('CREATE INDEX veritly_audit_pending ON veritly_audit_delivery(available,id) WHERE delivered IS NULL')
        await query.query(`CREATE FUNCTION veritly_audit_capture() RETURNS trigger LANGUAGE plpgsql AS $$
        DECLARE flowid text; runid text; state text; stamp bigint; version jsonb; meta jsonb; path text;
        BEGIN
            IF TG_TABLE_NAME='flow_version' THEN
                IF NEW.state<>'LOCKED' THEN RETURN NEW; END IF;
                IF TG_OP='UPDATE' AND OLD.state='LOCKED' THEN RETURN NEW; END IF;
                flowid:=NEW."flowId"; runid:=NEW.id; state:='saved';
                stamp:=floor(extract(epoch from NEW.updated)*1000)::bigint;
                SELECT jsonb_build_object('revision',count(*),'title',NEW."displayName",'created',stamp)
                  INTO version FROM flow_version v WHERE v."flowId"=flowid AND v.state='LOCKED' AND (v.created,v.id)<=(NEW.created,NEW.id);
            ELSIF TG_TABLE_NAME='flow' THEN
                IF NEW.metadata#>'{veritly,history}' IS NOT DISTINCT FROM OLD.metadata#>'{veritly,history}' THEN RETURN NEW; END IF;
                flowid:=NEW.id; state:='restored'; stamp:=floor(extract(epoch from clock_timestamp())*1000)::bigint;
                SELECT key INTO runid FROM jsonb_each(NEW.metadata#>'{veritly,history}') e
                  WHERE OLD.metadata#>ARRAY['veritly','history',e.key] IS DISTINCT FROM e.value LIMIT 1;
            ELSE
                IF TG_OP='UPDATE' AND NEW.status=OLD.status THEN RETURN NEW; END IF;
                flowid:=NEW."flowId"; runid:=NEW.id;
                stamp:=floor(extract(epoch from NEW.updated)*1000)::bigint;
                state:=CASE WHEN NEW.status IN ('FAILED','QUOTA_EXCEEDED','INTERNAL_ERROR','MEMORY_LIMIT_EXCEEDED','TIMEOUT','LOG_SIZE_EXCEEDED') THEN 'failed'
                    WHEN NEW.status='PAUSED' AND EXISTS(SELECT 1 FROM waitpoint WHERE "flowRunId"=NEW.id AND type='WEBHOOK') THEN 'waiting'
                    WHEN NEW.status='SUCCEEDED' THEN 'succeeded' WHEN NEW.status='CANCELED' THEN 'cancelled'
                    WHEN NEW.status='RUNNING' THEN 'running' END;
            END IF;
            IF state IS NULL OR runid IS NULL OR NOT EXISTS(SELECT 1 FROM veritly_flow_binding WHERE "flowId"=flowid) THEN RETURN NEW; END IF;
            SELECT metadata INTO meta FROM flow WHERE id=flowid;
            path:=meta#>>'{veritly,path}';
            IF path IS NULL THEN RETURN NEW; END IF;
            INSERT INTO veritly_audit_delivery("flowId",payload) VALUES(flowid,
                jsonb_build_object('flow',flowid,'run',runid,'path','/'||ltrim(path,'/'),'state',state,'updated',stamp)
                ||CASE WHEN version IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('version',version) END);
            RETURN NEW;
        END; $$`)
        await query.query('CREATE TRIGGER veritly_version_audit AFTER INSERT OR UPDATE OF state ON flow_version FOR EACH ROW EXECUTE FUNCTION veritly_audit_capture()')
        await query.query('CREATE TRIGGER veritly_run_audit AFTER INSERT OR UPDATE OF status ON flow_run FOR EACH ROW EXECUTE FUNCTION veritly_audit_capture()')
        await query.query('CREATE TRIGGER veritly_restore_audit AFTER UPDATE OF metadata ON flow FOR EACH ROW EXECUTE FUNCTION veritly_audit_capture()')
        await query.query(`INSERT INTO veritly_audit_delivery("flowId",payload)
            SELECT v."flowId",jsonb_build_object('flow',v."flowId",'run',v.id,'path','/'||ltrim(f.metadata#>>'{veritly,path}','/'),
                'state','saved','updated',floor(extract(epoch from v.updated)*1000)::bigint,
                'version',jsonb_build_object('revision',row_number() OVER(PARTITION BY v."flowId" ORDER BY v.created,v.id),'title',v."displayName",'created',floor(extract(epoch from v.updated)*1000)::bigint))
            FROM flow_version v JOIN flow f ON f.id=v."flowId" JOIN veritly_flow_binding b ON b."flowId"=f.id
            WHERE v.state='LOCKED' AND f.metadata#>>'{veritly,path}' IS NOT NULL ORDER BY v.created,v.id`)
    }

    async down(query: QueryRunner): Promise<void> {
        await query.query('DROP TRIGGER veritly_restore_audit ON flow')
        await query.query('DROP TRIGGER veritly_run_audit ON flow_run')
        await query.query('DROP TRIGGER veritly_version_audit ON flow_version')
        await query.query('DROP FUNCTION veritly_audit_capture()')
        await query.query('DROP TABLE veritly_audit_delivery')
    }
}
