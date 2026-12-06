import {
    ActivepiecesError,
    AppConnection,
    assertNotNullOrUndefined,
    ErrorCode,
    GetAppConnectionForWorkerRequestQuery,
    isNil,
    PrincipalType,
} from '@activepieces/shared'
import { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { securityAccess } from '../core/security/authorization/fastify-security'
import { flowService } from '../flows/flow/flow.service'
import { denied } from '../veritly/authority'
import { binding } from '../veritly/binding'
import { connections } from '../veritly/connections'
import { appConnectionService } from './app-connection-service/app-connection-service'

export const appConnectionWorkerController: FastifyPluginAsyncZod = async (app) => {

    app.get('/:externalId', GetAppConnectionRequest, async (request): Promise<AppConnection> => {
        const enginePrincipal = request.principal
        if (enginePrincipal.type !== PrincipalType.ENGINE || enginePrincipal.scope.kind !== 'flow') return denied()
        const flow = await flowService(request.log).getOneOrThrow({ id: enginePrincipal.scope.flowId, projectId: enginePrincipal.projectId })
        if (!flow.ownerId) return denied()
        await binding(request.log).permit({ flow: flow.id, project: flow.projectId, run: enginePrincipal.scope.runId === undefined ? enginePrincipal.scope.flowVersionId : enginePrincipal.scope.runId, step: 'connection', claim: enginePrincipal.claim, operation: 'dispatch' })
        await connections.use({ ids: [request.params.externalId], project: flow.projectId, platform: enginePrincipal.platform.id, person: flow.ownerId })
        assertNotNullOrUndefined(enginePrincipal.projectId, 'projectId')
        const appConnection = await appConnectionService(request.log).getOne({
            projectId: enginePrincipal.projectId,
            platformId: enginePrincipal.platform.id,
            externalId: request.params.externalId,
        })

        if (isNil(appConnection)) {
            throw new ActivepiecesError({
                code: ErrorCode.ENTITY_NOT_FOUND,
                params: {
                    entityId: `externalId=${request.params.externalId}`,
                    entityType: 'AppConnection',
                },
            })
        }

        return {
            ...appConnection,
            value: appConnection.value,
        }
    },
    )

}

const GetAppConnectionRequest = {
    config: {
        security: securityAccess.engine(),
    },
    schema: {
        params: GetAppConnectionForWorkerRequestQuery,
    },
}
