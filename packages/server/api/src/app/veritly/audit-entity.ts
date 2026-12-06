import { EntitySchema } from 'typeorm'

export const AuditEntity = new EntitySchema({
    name: 'veritly_audit_delivery',
    columns: {
        id: { type: 'bigint', primary: true, generated: 'increment' },
        flowId: { type: String },
        payload: { type: 'jsonb' },
        attempts: { type: Number, default: 0 },
        available: { type: 'timestamptz', default: () => 'now()' },
        delivered: { type: 'timestamptz', nullable: true },
    },
    indices: [{ name: 'veritly_audit_pending', columns: ['available', 'id'], where: 'delivered IS NULL' }],
    foreignKeys: [{ target: 'veritly_flow_binding', columnNames: ['flowId'], referencedColumnNames: ['flowId'], onDelete: 'CASCADE' }],
})
