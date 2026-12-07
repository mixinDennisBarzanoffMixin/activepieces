import { databaseConnection } from '../database/database-connection'
import { binding } from './binding'
import { Delivery } from './audit-delivery'

export const audit = new Delivery({ db: databaseConnection, send: (flow, payload, log) => binding(log).deliver(flow, payload) })
