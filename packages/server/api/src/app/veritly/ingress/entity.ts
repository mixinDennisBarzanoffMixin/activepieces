import { EntitySchema } from 'typeorm'
import { ApIdSchema, BaseColumnSchemaPart } from '../../database/database-common'

export type Hook = { flowId: string, digest: string, expires: string }
export const HookEntity = new EntitySchema<Hook>({
    name: 'veritly_flow_hook',
    columns: { flowId: { ...ApIdSchema, primary: true }, digest: { type: String, length: 64 }, expires: { type: 'timestamp with time zone', default: () => 'now()+interval \'30 days\'' } },
    foreignKeys: [{ target: 'flow', columnNames: ['flowId'], referencedColumnNames: ['id'], onDelete: 'CASCADE' }],
})

export type Event = { id: string, created: string, updated: string, flowId: string, event: string, runId: string }
export const EventEntity = new EntitySchema<Event>({
    name: 'veritly_flow_event',
    columns: { ...BaseColumnSchemaPart, flowId: ApIdSchema, event: { type: String, length: 128 }, runId: ApIdSchema },
    uniques: [{ name: 'uq_flow_event_identity', columns: ['flowId', 'event'] }],
    foreignKeys: [
        { target: 'flow', columnNames: ['flowId'], referencedColumnNames: ['id'], onDelete: 'CASCADE' },
    ],
})

export type Delivery = {
    id: string
    created: string
    updated: string
    runId: string
    state: 'pending' | 'delivered' | 'failed'
    failure: string | null
    job: unknown
    attempts: number
    availableAt: string
    leaseToken: string | null
    leaseExpiresAt: string | null
    deliveredAt: string | null
    terminalAt: string | null
}
export const DeliveryEntity = new EntitySchema<Delivery>({
    name: 'veritly_flow_outbox',
    columns: {
        ...BaseColumnSchemaPart,
        runId: ApIdSchema,
        state: { type: String, length: 16 },
        failure: { type: String, length: 32, nullable: true },
        job: { type: 'jsonb' },
        attempts: { type: Number, default: 0 },
        availableAt: { type: 'timestamp with time zone' },
        leaseToken: { type: String, length: 128, nullable: true },
        leaseExpiresAt: { type: 'timestamp with time zone', nullable: true },
        deliveredAt: { type: 'timestamp with time zone', nullable: true },
        terminalAt: { type: 'timestamp with time zone', nullable: true },
    },
    uniques: [{ name: 'uq_flow_outbox_run', columns: ['runId'] }],
    indices: [{ name: 'idx_flow_outbox_pending', columns: ['state', 'availableAt'] }],
    foreignKeys: [{ target: 'flow_run', columnNames: ['runId'], referencedColumnNames: ['id'], onDelete: 'CASCADE' }],
})
