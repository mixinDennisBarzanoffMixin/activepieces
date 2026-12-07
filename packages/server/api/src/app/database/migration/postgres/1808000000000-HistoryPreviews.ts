import { MigrationInterface, QueryRunner } from 'typeorm';

/** Definitions survive deletion so History can render the last saved native canvas. */
export class HistoryPreviews1808000000000 implements MigrationInterface {
  name = 'HistoryPreviews1808000000000';
  async up(query: QueryRunner): Promise<void> {
    await query.query(`CREATE TABLE veritly_history_preview (
            project TEXT NOT NULL, flow TEXT NOT NULL, version TEXT NOT NULL,
            created TIMESTAMPTZ NOT NULL, value JSONB NOT NULL,
            PRIMARY KEY(project,flow,version))`);
    await query.query(`INSERT INTO veritly_history_preview(project,flow,version,created,value)
            SELECT f."projectId",f.id,v.id,v.created,to_jsonb(f)||jsonb_build_object('version',to_jsonb(v))
            FROM flow f JOIN flow_version v ON v."flowId"=f.id
            WHERE v.state='LOCKED' AND f.metadata#>>'{veritly,projectId}' IS NOT NULL`);
    await query.query(`CREATE FUNCTION veritly_history_preview_capture() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                IF NEW.state<>'LOCKED' THEN RETURN NEW; END IF;
                INSERT INTO veritly_history_preview(project,flow,version,created,value)
                SELECT f."projectId",f.id,NEW.id,NEW.created,to_jsonb(f)||jsonb_build_object('version',to_jsonb(NEW))
                FROM flow f WHERE f.id=NEW."flowId" AND f.metadata#>>'{veritly,projectId}' IS NOT NULL
                ON CONFLICT DO NOTHING;
                RETURN NEW;
            END; $$`);
    await query.query(
      'CREATE TRIGGER veritly_history_preview_capture AFTER INSERT OR UPDATE OF state ON flow_version FOR EACH ROW EXECUTE FUNCTION veritly_history_preview_capture()',
    );
  }
  async down(query: QueryRunner): Promise<void> {
    await query.query(
      'DROP TRIGGER veritly_history_preview_capture ON flow_version',
    );
    await query.query('DROP FUNCTION veritly_history_preview_capture()');
    await query.query('DROP TABLE veritly_history_preview');
  }
}
