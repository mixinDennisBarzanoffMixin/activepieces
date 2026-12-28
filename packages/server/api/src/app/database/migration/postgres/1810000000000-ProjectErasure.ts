import { QueryRunner } from 'typeorm'
import { Migration } from '../../migration'

export class ProjectErasure1810000000000 implements Migration {
    name = 'ProjectErasure1810000000000'
    breaking = false
    release = '0.83.0'

    async up(query: QueryRunner): Promise<void> {
        // What a deleted project still has to lose. No foreign key: the project row is already gone.
        await query.query(`CREATE TABLE veritly_erasure (
            id bigserial PRIMARY KEY,
            "projectId" varchar(21) NOT NULL, tenant varchar NOT NULL, project varchar NOT NULL,
            key varchar, due timestamptz, created timestamptz NOT NULL DEFAULT now())`)
        await query.query('CREATE INDEX idx_erasure_pending ON veritly_erasure (tenant, project) WHERE due IS NULL')
        await query.query('CREATE INDEX idx_erasure_due ON veritly_erasure (due)')
        await query.query('CREATE INDEX idx_erasure_created ON veritly_erasure (created) WHERE due IS NULL')
        // A running flow can write a stored value after its project is deleted. NOT VALID checks new rows only and
        // leaves what earlier deletions orphaned as it is.
        await query.query('ALTER TABLE "store-entry" ADD CONSTRAINT fk_veritly_store_entry_project FOREIGN KEY ("projectId") REFERENCES project(id) ON DELETE CASCADE NOT VALID')
    }

    async down(query: QueryRunner): Promise<void> {
        await query.query('ALTER TABLE "store-entry" DROP CONSTRAINT fk_veritly_store_entry_project')
        await query.query('DROP TABLE veritly_erasure')
    }
}
