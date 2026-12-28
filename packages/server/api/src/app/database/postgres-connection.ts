import 'pg'
import { isNil, spreadIfDefined } from '@activepieces/shared'
import { DataSource } from 'typeorm'
import { system } from '../helper/system/system'
import { AppSystemProp } from '../helper/system/system-props'
import { commonProperties } from './database-connection'
import { Community1794500000000 } from './migration/postgres/1794500000000-Community'
import { AddVeritlyOfficeInbox1795000000000 } from './migration/postgres/1795000000000-AddVeritlyOfficeInbox'
import { Membership1796000000000 } from './migration/postgres/1796000000000-Membership'
import { Bindings1797000000000 } from './migration/postgres/1797000000000-Bindings'
import { Ingress1798000000000 } from './migration/postgres/1798000000000-Ingress'
import { IngressRetention1799000000000 } from './migration/postgres/1799000000000-IngressRetention'
import { RunAttempts1800000000000 } from './migration/postgres/1800000000000-RunAttempts'
import { AuditDelivery1801000000000 } from './migration/postgres/1801000000000-AuditDelivery'
import { AuditFailure1802000000000 } from './migration/postgres/1802000000000-AuditFailure'
import { HistoryPreviews1808000000000 } from './migration/postgres/1808000000000-HistoryPreviews'
import { WebhookExpiry1803000000000 } from './migration/postgres/1803000000000-WebhookExpiry'
import { SharedFlowRunner1804000000000 } from './migration/postgres/1804000000000-SharedFlowRunner'
import { RunnerFence1805000000000 } from './migration/postgres/1805000000000-RunnerFence'
import { NativeFailure1806000000000 } from './migration/postgres/1806000000000-NativeFailure'
import { ProjectRestore1807000000000 } from './migration/postgres/1807000000000-ProjectRestore'
import { RunRunners1809000000000 } from './migration/postgres/1809000000000-RunRunners'
import { ProjectErasure1810000000000 } from './migration/postgres/1810000000000-ProjectErasure'

export const getMigrations = () => [Community1794500000000, AddVeritlyOfficeInbox1795000000000, Membership1796000000000, Bindings1797000000000, Ingress1798000000000, IngressRetention1799000000000, RunAttempts1800000000000, AuditDelivery1801000000000, AuditFailure1802000000000, WebhookExpiry1803000000000, SharedFlowRunner1804000000000, RunnerFence1805000000000, NativeFailure1806000000000, ProjectRestore1807000000000, HistoryPreviews1808000000000, RunRunners1809000000000, ProjectErasure1810000000000]

export const createPostgresDataSource = (): DataSource => {
    const config = {
        migrationsRun: true,
        migrationsTransactionMode: 'each' as const,
        migrations: getMigrations(),
        synchronize: false,
        ssl: system.get(AppSystemProp.POSTGRES_USE_SSL) === 'true'
            ? { ca: system.get(AppSystemProp.POSTGRES_SSL_CA)?.replace(/\\n/g, '\n') }
            : false,
        ...spreadIfDefined('poolSize', system.get(AppSystemProp.POSTGRES_POOL_SIZE)),
        ...commonProperties,
    }
    const url = system.get(AppSystemProp.POSTGRES_URL)
    if (!isNil(url)) return new DataSource({ type: 'postgres', url, ...config })
    return new DataSource({
        type: 'postgres',
        database: system.getOrThrow(AppSystemProp.POSTGRES_DATABASE),
        host: system.getOrThrow(AppSystemProp.POSTGRES_HOST),
        password: system.getOrThrow(AppSystemProp.POSTGRES_PASSWORD),
        port: system.getNumberOrThrow(AppSystemProp.POSTGRES_PORT),
        username: system.getOrThrow(AppSystemProp.POSTGRES_USERNAME),
        extra: { idleTimeoutMillis: system.getNumberOrThrow(AppSystemProp.POSTGRES_IDLE_TIMEOUT_MS) },
        ...config,
    })
}
