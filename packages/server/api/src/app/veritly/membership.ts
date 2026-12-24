import { ActivepiecesError, DefaultProjectRole, ErrorCode, Permission, Principal, PrincipalType, rolePermissions, RoleType } from '@activepieces/shared'
import { FastifyBaseLogger } from 'fastify'
import { z } from 'zod'
import { distributedLock } from '../database/redis-connections'
import { projectRepo } from '../project/project-repo'
import { authority } from './authority'

const schema = z.object({
    veritly: z.object({
        projectId: z.string(),
        tenantId: z.string(),
        members: z.record(z.string(), z.enum(DefaultProjectRole)),
    }).passthrough(),
}).passthrough()

function denied(): never {
    throw new ActivepiecesError({ code: ErrorCode.AUTHORIZATION, params: { message: 'You do not have access to this workspace. Ask a workspace admin to share it with you.' } })
}

async function role(input: { projectId: string, userId: string }) {
    const project = await projectRepo().findOneBy({ id: input.projectId })
    if (!project) return null
    const parsed = schema.safeParse(project.metadata)
    if (!parsed.success) return null
    const name = parsed.data.veritly.members[input.userId]
    if (!name) return null
    return {
        id: name,
        name,
        permissions: rolePermissions[name],
        type: RoleType.DEFAULT,
        platformId: project.platformId,
        created: project.created,
        updated: project.updated,
    }
}

export const membership = (log: FastifyBaseLogger) => ({
    getRole: role,
    async users(input: { projectId: string, platformId: string }) {
        const project = await projectRepo().findOneBy({ id: input.projectId, platformId: input.platformId })
        if (!project) denied()
        return Object.keys(schema.parse(project.metadata).veritly.members)
    },
    async upsert(input: { projectId: string, userId: string, projectRoleName: DefaultProjectRole }) {
        await distributedLock(log).runExclusive({
            key: `veritly:membership:${input.projectId}`,
            timeoutInSeconds: 5,
            fn: async () => {
                const project = await projectRepo().findOneByOrFail({ id: input.projectId })
                const metadata = schema.parse(project.metadata)
                await projectRepo().update(project.id, {
                    metadata: {
                        ...metadata,
                        veritly: { ...metadata.veritly, members: { ...metadata.veritly.members, [input.userId]: input.projectRoleName } },
                    },
                })
            },
        })
    },
    async assert(input: { principal: Principal, projectId: string, permission?: Permission }) {
        const principal = input.principal
        if (principal.type === PrincipalType.ENGINE && principal.projectId === input.projectId) return
        if (principal.type !== PrincipalType.USER) denied()
        authority.project(principal, input.projectId)
        const project = await projectRepo().findOneBy({ id: input.projectId, platformId: principal.platform.id })
        if (!project) denied()
        const value = await role({ projectId: project.id, userId: principal.id })
        if (!value || (input.permission && !value.permissions.includes(input.permission))) denied()
    },
    async hasPermissionOnAnyProject(input: { userId: string, platformId: string, permission: Permission }) {
        const projects = await projectRepo().findBy({ platformId: input.platformId })
        const roles = await Promise.all(projects.map((project) => role({ projectId: project.id, userId: input.userId })))
        return roles.some((value) => value !== null && value.permissions.includes(input.permission))
    },
})
