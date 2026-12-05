import { ActivepiecesError, ApId, ErrorCode, FileType, PlatformWithoutSensitiveData, PrincipalType } from '@activepieces/shared'
import { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { securityAccess } from '../core/security/authorization/fastify-security'
import { fileService } from '../file/file.service'
import { platformService } from './platform.service'

export const platformController: FastifyPluginAsyncZod = async (app) => {
    app.get('/:id', {
        config: { security: securityAccess.publicPlatform([PrincipalType.USER]) },
        schema: {
            params: z.object({ id: ApId }),
            response: { 200: PlatformWithoutSensitiveData },
        },
    }, async (request) => {
        if (request.principal.platform.id !== request.params.id) {
            throw new ActivepiecesError({ code: ErrorCode.AUTHORIZATION, params: { message: 'Platform access is denied' } })
        }
        return platformService(request.log).getOneWithPlanAndUsageOrThrow(request.params.id)
    })
    app.get('/assets/:id', {
        config: { security: securityAccess.public() },
        schema: { params: z.object({ id: z.string() }) },
    }, async (request, reply) => {
        const file = await fileService(request.log).getDataOrThrow({
            fileId: request.params.id,
            type: [FileType.PLATFORM_ASSET, FileType.USER_PROFILE_PICTURE],
        })
        return reply.send(file.data)
    })
}
