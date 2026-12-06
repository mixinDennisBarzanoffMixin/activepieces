import { databaseConnection } from '../../database/database-connection'
import { jobQueue, JobType } from '../../workers/job-queue/job-queue'
import { Outbox } from '../outbox'

export const officeOutbox = new Outbox({
    table: 'veritly_office_outbox',
    db: databaseConnection,
    enqueue: (job, id, log) => jobQueue(log).add({ id, type: JobType.ONE_TIME, data: job }),
    async failed(tx, run) {
        await tx.query(
            `UPDATE veritly_office_inbox SET state='failed',"commitToken"=NULL,"terminalAt"=now(),updated=now()
             WHERE "runId"=$1 AND state='queued'`, [run],
        )
    },
    async prune(tx, before) {
        await tx.query(
            `DELETE FROM veritly_office_effect WHERE id IN (
                SELECT effect.id FROM veritly_office_effect effect
                JOIN veritly_office_inbox inbox ON inbox."runId"=effect."runId"
                WHERE inbox.state IN ('succeeded','failed') AND inbox."terminalAt"<$1
                ORDER BY effect."terminalAt",effect.id LIMIT 1000)`, [before],
        )
        await tx.query(
            `DELETE FROM veritly_office_inbox WHERE id IN (
                SELECT id FROM veritly_office_inbox WHERE state IN ('succeeded','failed') AND "terminalAt"<$1
                  AND NOT EXISTS (SELECT 1 FROM veritly_office_effect WHERE veritly_office_effect."runId"=veritly_office_inbox."runId")
                ORDER BY "terminalAt" LIMIT 1000)`, [before],
        )
        await tx.query(
            `DELETE FROM veritly_office_registration WHERE id IN (
                SELECT id FROM veritly_office_registration WHERE state='deleted' AND "deletedAt"<$1
                ORDER BY "deletedAt" LIMIT 1000)`, [before],
        )
    },
})
