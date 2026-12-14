import { ApId, Permission, Principal, PrincipalType, TestFlowRunRequestBody, WebsocketClientEvent, WebsocketServerEvent } from '@activepieces/shared'
import { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { ProjectResourceType } from '../core/security/authorization/common'
import { securityAccess } from '../core/security/authorization/fastify-security'
import { websocketService } from '../core/websockets.service'
import { testOwner } from '../veritly/ownership'
import { flowVersionController } from './flow/flow-version.controller'
import { flowController } from './flow/flow.controller'
import { flowRunService } from './flow-run/flow-run-service'
import { sampleDataController } from './step-run/sample-data.controller'

export const flowModule: FastifyPluginAsyncZod = async (app) => {
    await app.register(flowVersionController, { prefix: '/v1/flows' })
    await app.register(flowController, { prefix: '/v1/flows' })
    await app.register(sampleDataController, { prefix: '/v1/sample-data' })
    const test = async (input: { principal: Principal, project: string, version: string }) => {
        await testOwner({ ...input, log: app.log })
        return flowRunService(app.log).test({
            projectId: input.project,
            flowVersionId: input.version,
            triggeredBy: input.principal.id,
        })
    }
    app.post('/v1/flow-runs/test', {
        config: {
            security: securityAccess.project([PrincipalType.USER], Permission.WRITE_FLOW, { type: ProjectResourceType.BODY }),
        },
        schema: {
            body: TestFlowRunRequestBody.extend({ projectId: ApId }).strict(),
        },
    }, async (request) => test({
        principal: request.principal,
        project: request.projectId,
        version: request.body.flowVersionId,
    }))
    websocketService.addListener(PrincipalType.USER, WebsocketServerEvent.TEST_FLOW_RUN, (socket) => {
        return async (data: TestFlowRunRequestBody, principal, projectId) => {
            const flowRun = await test({ principal, project: projectId, version: data.flowVersionId })
            socket.emit(WebsocketClientEvent.TEST_FLOW_RUN_STARTED, flowRun)
        }
    })
    websocketService.addListener(PrincipalType.USER, WebsocketServerEvent.MANUAL_TRIGGER_RUN_STARTED, (socket) => {
        return async (data: TestFlowRunRequestBody, principal, projectId) => {
            await testOwner({ principal, project: projectId, version: data.flowVersionId, log: app.log })
            const flowRun = await flowRunService(app.log).startManualTrigger({
                projectId,
                flowVersionId: data.flowVersionId,
                triggeredBy: principal.id,
            })
            socket.emit(WebsocketClientEvent.MANUAL_TRIGGER_RUN_STARTED, flowRun)
        }
    })
}
