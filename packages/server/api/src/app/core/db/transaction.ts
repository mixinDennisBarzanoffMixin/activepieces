import { AsyncLocalStorage } from 'node:async_hooks'
import { EntityManager } from 'typeorm'
import { databaseConnection } from '../../database/database-connection'

// Request-local transaction context for normal service saves. Explicit managers
// still take precedence; concurrent requests never share a manager.
export const context = new AsyncLocalStorage<EntityManager>()

export const transaction = async <T>(operation: (manager: EntityManager) => Promise<T>): Promise<T> => {
    return databaseConnection().transaction(operation)
}
