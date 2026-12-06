import { QueryRunner } from 'typeorm'
import { Migration } from '../../migration'

export class IngressRetention1799000000000 implements Migration {
    name = 'IngressRetention1799000000000'
    breaking = false
    release = '0.83.2'

    async up(query: QueryRunner): Promise<void> {
        const table = await query.getTable('veritly_flow_event')
        if (!table) throw new Error('Webhook receipt storage is missing')
        const key = table.foreignKeys.find((key) => key.columnNames.includes('runId'))
        if (!key) throw new Error('Webhook run retention constraint is missing')
        await query.dropForeignKey(table, key)
    }

    async down(): Promise<void> {
        throw new Error('Webhook receipts can outlive deleted run logs; their run constraint cannot be restored')
    }
}
