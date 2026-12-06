import { ApId, FlowStatus, Permission, PiecesFilterType, PrincipalType, ProjectRole, ProjectWithLimits, SeekPage } from '@activepieces/shared'
import { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { repoFactory } from '../core/db/repo-factory'
import { ProjectResourceType } from '../core/security/authorization/common'
import { securityAccess } from '../core/security/authorization/fastify-security'
import { FlowEntity } from '../flows/flow/flow.entity'
import { projectRepo } from '../project/project-repo'
import { authority } from './authority'
import { membership } from './membership'

export const projects: FastifyPluginAsyncZod = async (app) => {
    app.get('/v1/project-members/role', {
        config: { security: securityAccess.project([PrincipalType.USER], Permission.READ_FLOW, { type: ProjectResourceType.QUERY }) },
        schema: { querystring: z.object({ projectId: ApId }), response: { 200: ProjectRole.nullable() } },
    }, async (request) => membership(request.log).getRole({ projectId: request.projectId, userId: request.principal.id }))

    app.get('/v1/projects', {
        config: { security: securityAccess.publicPlatform([PrincipalType.USER]) },
        schema: { response: { 200: SeekPage(ProjectWithLimits) } },
    }, async (request) => {
        const scope = authority.scope(request.principal)
        const project = await projectRepo().findOneByOrFail({ id: scope.project })
        const [total, active, users] = await Promise.all([
            repoFactory(FlowEntity)().countBy({ projectId: project.id }),
            repoFactory(FlowEntity)().countBy({ projectId: project.id, status: FlowStatus.ENABLED }),
            membership(request.log).users({ projectId: project.id, platformId: project.platformId }),
        ])
        return { next: null, previous: null, data: [{
            ...project,
            plan: { id: project.id, projectId: project.id, created: project.created, updated: project.updated, locked: false, name: 'Community', piecesFilterType: PiecesFilterType.NONE, pieces: [] },
            analytics: { totalUsers: users.length, activeUsers: users.length, totalFlows: total, activeFlows: active },
        }] }
    })
}
