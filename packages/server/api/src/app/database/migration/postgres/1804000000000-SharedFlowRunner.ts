import { QueryRunner } from 'typeorm'
import { Migration } from '../../migration'

export class SharedFlowRunner1804000000000 implements Migration {
    name = 'SharedFlowRunner1804000000000'
    breaking = false
    release = '0.83.0'

    async up(query: QueryRunner): Promise<void> {
        // All versions before shared editing were saved by the immutable creator.
        await query.query(`UPDATE flow f SET metadata=jsonb_set(f.metadata,'{veritly}',
            (f.metadata->'veritly')||jsonb_build_object(
                'runnerUserId',f.metadata#>>'{veritly,creatorUserId}',
                'actors',COALESCE((SELECT jsonb_object_agg(v.id,f.metadata#>>'{veritly,creatorUserId}') FROM flow_version v WHERE v."flowId"=f.id AND v.state='LOCKED'),'{}'::jsonb)))
            WHERE f.metadata#>>'{veritly,creatorUserId}' IS NOT NULL`)
    }

    async down(query: QueryRunner): Promise<void> {
        await query.query('UPDATE flow SET metadata=jsonb_set(metadata,\'{veritly}\',(metadata->\'veritly\')-\'runnerUserId\'-\'actors\') WHERE metadata ? \'veritly\'')
    }
}
