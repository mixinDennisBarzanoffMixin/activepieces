import { CancelTestTriggerRequestBody, PrincipalType, TestTriggerRequestBody } from '@activepieces/shared'
import { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { ProjectResourceType } from '../../core/security/authorization/common'
import { securityAccess } from '../../core/security/authorization/fastify-security'
import { testTriggerService } from '../../trigger/test-trigger/test-trigger-service'
import { owner, testOwner } from '../../veritly/ownership'

export const testTriggerController: FastifyPluginAsyncZod = async (app) => {
    app.post('/', TestTriggerRequest, async (req) => {
        await testOwner({ principal: req.principal, project: req.projectId, version: req.body.flowVersionId, flow: req.body.flowId, log: req.log })
        const { flowId, flowVersionId, testStrategy } = req.body

        const logWithContext = req.log.child({
            flowId,
            flowVersionId,
            projectId: req.projectId,
            testStrategy,
        })
        return testTriggerService(logWithContext).test({
            flowId,
            flowVersionId,
            projectId: req.projectId,
            testStrategy,
        })
    })
    app.delete('/', CancelTestTriggerRequest, async (req) => {
        await owner(req, req.body.flowId)
        const { flowId } = req.body

        return testTriggerService(req.log).cancel({
            flowId,
            projectId: req.projectId,
        })
    })
}

const TestTriggerRequest = {
    schema: {
        body: TestTriggerRequestBody,
    },
    config: {
        security: securityAccess.project([PrincipalType.USER], undefined, {
            type: ProjectResourceType.BODY,
        }),
    },
}

const CancelTestTriggerRequest = {
    schema: {
        body: CancelTestTriggerRequestBody,
    },
    config: {
        security: securityAccess.project([PrincipalType.USER], undefined, {
            type: ProjectResourceType.BODY,
        }),
    },
}
