import { databaseConnection } from '../database/database-connection'
import { Delivery } from './audit-delivery'
import { binding } from './binding'
import { target } from './target'

export const audit = new Delivery({ db: databaseConnection, send: async (flow, payload, log) => {
    // The server refuses such a path for good, and a retry would also block the flow's deletion.
    if (!target(payload.path)) return log.warn({ flow }, 'Flow notice dropped: its path is not a .auto file')
    await binding(log).deliver(flow, payload)
} })
