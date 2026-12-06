import { PieceMetadata } from '@activepieces/pieces-framework'
import { AppConnectionWithoutSensitiveData, Flow, FlowRun, Folder } from '@activepieces/shared'
import swagger from '@fastify/swagger'
import { createAdapter } from '@socket.io/redis-adapter'
import { FastifyInstance, FastifyRequest } from 'fastify'
import { jsonSchemaTransform, jsonSchemaTransformObject } from 'fastify-type-provider-zod'
import { globalRegistry } from 'zod/v4/core'
import { agentsModule } from './agents/agents-module'
import { aiProviderService } from './ai/ai-provider-service'
import { aiProviderModule } from './ai/ai-provider.module'
import { appConnectionModule } from './app-connection/app-connection.module'
import { collaborativeModule } from './core/collaborative/collaborative.module'
import { rateLimitModule } from './core/security/rate-limit'
import { authenticationMiddleware } from './core/security/v2/authn/authentication-middleware'
import { authorizationMiddleware } from './core/security/v2/authz/authorization-middleware'
import { distributedLock, redisConnections } from './database/redis-connections'
import { fileModule } from './file/file.module'
import { flagModule } from './flags/flag.module'
import { flowBackgroundJobs } from './flows/flow/flow.jobs'
import { humanInputModule } from './flows/flow/human-input/human-input.module'
import { flowRunModule } from './flows/flow-run/flow-run-module'
import { flowModule } from './flows/flow.module'
import { folderModule } from './flows/folder/folder.module'
import { SystemJobName } from './helper/system-jobs/common'
import { systemJobHandlers } from './helper/system-jobs/job-handlers'
import { systemJobsSchedule } from './helper/system-jobs/system-job'
import { validateEnvPropsOnStartup } from './helper/system-validator'
import { knowledgeBaseModule } from './knowledge-base/knowledge-base.module'
import { mcpServerModule } from './mcp/mcp-module'
import { mcpOAuthApproveController } from './mcp/oauth/code/mcp-oauth-approve.controller'
import { communityPiecesModule } from './pieces/community-piece-module'
import { startDevPieceWatcher } from './pieces/dev-piece-watcher'
import { pieceModule } from './pieces/metadata/piece-metadata-controller'
import { pieceMetadataService } from './pieces/metadata/piece-metadata-service'
import { pieceSyncService } from './pieces/piece-sync-service'
import { tagsModule } from './pieces/tags/tags-module'
import { platformModule } from './platform/platform.module'
import { storeEntryModule } from './store-entry/store-entry.module'
import { tablesModule } from './tables/tables.module'
import { templateModule } from './template/template.module'
import { appEventRoutingModule } from './trigger/app-event-routing/app-event-routing.module'
import { triggerModule } from './trigger/trigger.module'
import { userBadgeModule } from './user/badges/badge-module'
import { platformUserModule } from './user/platform/platform-user-module'
import { variableModule } from './variable/variable.module'
import { veritlyModule } from './veritly/veritly.module'
import { webhookModule } from './webhooks/webhook-module'
import { engineResponseWatcher } from './workers/engine-response-watcher'
import { migrateQueuesAndRunConsumers, workerModule } from './workers/worker-module'

export async function setupApp(app: FastifyInstance): Promise<FastifyInstance> {
    app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, async (_request: FastifyRequest, payload: unknown) => payload)
    await documentation(app)
    await app.register(rateLimitModule)
    app.addHook('onResponse', async (request, reply) => {
        void reply.header('x-request-id', request.id)
    })
    app.addHook('preHandler', authenticationMiddleware)
    app.addHook('preHandler', authorizationMiddleware)
    await systemJobsSchedule(app.log).init()
    await pieceSyncService(app.log).setup()
    await pieceMetadataService(app.log).setup()
    await aiProviderService(app.log).setup()
    await contributions(app)
    systemJobHandlers.registerJobHandler(SystemJobName.DELETE_FLOW, (data) => flowBackgroundJobs(app.log).deleteFlowHandler(data))
    await validateEnvPropsOnStartup(app.log)
    await systemJobsSchedule(app.log).startWorker()
    app.addHook('onClose', async () => {
        await systemJobsSchedule(app.log).close()
        await redisConnections.destroy()
        await distributedLock(app.log).destroy()
        await engineResponseWatcher(app.log).shutdown()
    })
    return app
}

async function contributions(app: FastifyInstance) {
    for (const module of [
        fileModule, flagModule, storeEntryModule, folderModule, pieceModule,
        collaborativeModule, flowModule, flowRunModule, webhookModule,
        appConnectionModule, variableModule, appEventRoutingModule, triggerModule,
        platformModule, humanInputModule, tagsModule, workerModule,
        communityPiecesModule, veritlyModule,
        agentsModule, aiProviderModule, knowledgeBaseModule, mcpServerModule,
        mcpOAuthApproveController, tablesModule, templateModule, userBadgeModule,
        platformUserModule,
    ]) await app.register(module)
}

async function documentation(app: FastifyInstance) {
    globalRegistry.add(Flow, { id: 'flow' })
    globalRegistry.add(FlowRun, { id: 'flow-run' })
    globalRegistry.add(Folder, { id: 'folder' })
    globalRegistry.add(AppConnectionWithoutSensitiveData, { id: 'app-connection' })
    globalRegistry.add(PieceMetadata, { id: 'piece' })
    await app.register(swagger, {
        hideUntagged: true,
        transform: jsonSchemaTransform,
        transformObject: jsonSchemaTransformObject,
        openapi: { info: { title: 'Veritly Workflows', version: '1' } },
    })
}

export async function getAdapter() {
    const connection = await redisConnections.useExisting()
    return createAdapter(connection.duplicate(), connection.duplicate(), { requestsTimeout: 30000 })
}

export async function appPostBoot(app: FastifyInstance): Promise<void> {
    await migrateQueuesAndRunConsumers(app)
    void startDevPieceWatcher(app)
}
