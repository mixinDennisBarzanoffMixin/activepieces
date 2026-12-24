import {
    DefaultProjectRole,
    PrincipalType,
    Project,
    ProjectType,
    User,
    UserPrincipal,
} from '@activepieces/shared'
import type { ProjectRole } from '@veritly/contracts'
import { FastifyBaseLogger, FastifyReply } from 'fastify'
import { accessTokenManager } from '../authentication/lib/access-token-manager'
import { distributedLock } from '../database/redis-connections'
import { projectService } from '../project/project-service'
import { userService } from '../user/user-service'
import { authority } from './authority'
import { limited } from './grant-limit'
import * as identities from './identity'
import { membership } from './membership'
import { HeaderRequest, headers } from './veritly-header'
import { isWorkosToken } from './veritly-token'
import { projectAccess, unavailable, verifyWorkos, WorkosAuthError } from './veritly-workos-auth'

class FlowsWithheld extends WorkosAuthError {
    constructor() {
        super('Your data access in this project is limited, so its flows are not shown.', 403)
    }
}

async function user(request: HeaderRequest) {
    const values = headers(request, 'x-veritly-project-id')
    const project = values.length === 1 ? values[0] : undefined
    if (!project || !/^project_[A-Za-z0-9_.-]+$/.test(project) || project.length > 128) {
        throw new WorkosAuthError('x-veritly-project-id is invalid', 400)
    }
    const auth = await verifyWorkos(request, project)
    if (auth.access.principal.kind !== 'user') {
        throw new WorkosAuthError('machine principals cannot open an Activepieces user session', 403)
    }
    // Only a viewer can be limited: the data service never limits someone who may write.
    if (auth.access.role === 'viewer' && await limited({ token: auth.token, project })) {
        throw new FlowsWithheld()
    }
    return {
        id: auth.access.principal.id,
        tenantId: auth.access.tenant_id,
        projectId: auth.access.project_id,
        role: auth.access.role,
        token: auth.token,
    }
}

export async function resolveVeritlySession(params: ResolveSessionParams) {
    try {
        return { ok: true as const, user: await user(params.request) }
    }
    catch (err) {
        const auth = err instanceof WorkosAuthError ? err : unavailable(err)
        if (params.reply) {
            void params.reply.status(auth.statusCode)
        }
        return { ok: false as const, body: { error: auth.message }, withheld: auth instanceof FlowsWithheld }
    }
}

export async function resolveVeritlyPrincipal({
    request,
    log,
}: ResolvePrincipalParams): Promise<UserPrincipal | undefined> {
    const values = headers(request, 'authorization')
    if (values.length === 0) return
    if (values.length !== 1 || !values[0]) {
        throw new WorkosAuthError('authorization header is invalid', 401)
    }
    const auth = values[0]
    if (!auth.startsWith('Bearer ') || !isWorkosToken(auth.slice(7))) return
    const session = await user(request)

    const ctx = await getVeritlyContext({
        log,
        user: session,
        veritlyProjectId: session.projectId,
    })

    return authority.bind({
        id: ctx.user.id,
        type: PrincipalType.USER,
        platform: {
            id: ctx.platformId,
        },
        tokenVersion: ctx.identity.tokenVersion,
    }, ctx.project.id, session.id)
}

export async function getVeritlySessionResponse({
    request,
    reply,
    log,
}: ResolvePrincipalParams) {
    const session = await resolveVeritlySession({ request, reply })
    if (!session.ok) return session

    const veritlyProjectId = session.user.projectId
    const ctx = await getVeritlyContext({
        log,
        user: session.user,
        veritlyProjectId,
    })
    const token = await accessTokenManager(log).generateToken({
        id: ctx.user.id,
        type: PrincipalType.USER,
        platform: {
            id: ctx.platformId,
        },
        tokenVersion: ctx.identity.tokenVersion,
    })
    const info = await userService(log).getMetaInformation({ id: ctx.user.id })
    return {
        ok: true as const,
        body: {
            ...info,
            trackEvents: ctx.identity.trackEvents,
            newsLetter: ctx.identity.newsLetter,
            verified: ctx.identity.verified,
            token,
            projectId: ctx.project.id,
        },
    }
}

export async function getVeritlyProject(
    params: GetContextParams,
): Promise<Project> {
    return (await getVeritlyContext(params)).project
}

export async function getVeritlyContext(params: GetContextParams) {
    if (params.veritlyProjectId !== params.user.projectId) {
        throw new WorkosAuthError('project access is denied', 403)
    }
    return distributedLock(params.log).runExclusive({
        key: `veritly:provision:${params.user.tenantId}`,
        timeoutInSeconds: 15,
        fn: async () => {
            // Authorization must still hold after waiting for the lifecycle lock.
            const access = await projectAccess({ token: params.user.token, project: params.veritlyProjectId })
            if (access.tenant_id !== params.user.tenantId) throw new WorkosAuthError('project access is denied', 403)
            const identity = await identities.identity(params.user)
            const platform = await identities.platform(params.log)
            const user = await identities.user({
                log: params.log,
                identity,
                platformId: platform.id,
            })
            const project = await getProject({
                log: params.log,
                user,
                platformId: platform.id,
                ownerId: platform.ownerId,
                veritlyProjectId: params.veritlyProjectId,
                veritlyTenantId: params.user.tenantId,
                role: params.user.role,
            })
            return {
                identity,
                user,
                project,
                platformId: platform.id,
            }
        },
    })
}

async function getProject(params: GetProjectParams): Promise<Project> {
    const externalId = projectExternalId(params.veritlyProjectId)
    const existing = await projectService(
        params.log,
    ).getByPlatformIdAndExternalId({
        platformId: params.platformId,
        externalId,
    })
    if (existing) {
        const metadata = existing.metadata as Record<string, unknown> | null
        const veritly = metadata?.veritly
        if (typeof veritly !== 'object' || veritly === null) {
            throw new WorkosAuthError('project access is denied', 403)
        }
        const access = veritly as Record<string, unknown>
        if (
            access.projectId !== params.veritlyProjectId ||
      access.tenantId !== params.veritlyTenantId
        ) {
            throw new WorkosAuthError('project access is denied', 403)
        }
        await membership(params.log).upsert({
            userId: params.user.id,
            projectId: existing.id,
            projectRoleName: role(params.role),
        })
        return existing
    }

    const project = await projectService(params.log).create({
        platformId: params.platformId,
        ownerId: params.ownerId,
        type: ProjectType.TEAM,
        displayName: `Veritly ${params.veritlyProjectId}`,
        externalId,
        metadata: {
            veritly: {
                projectId: params.veritlyProjectId,
                tenantId: params.veritlyTenantId,
                members: {},
            },
        },
    })
    await membership(params.log).upsert({
        userId: params.user.id,
        projectId: project.id,
        projectRoleName: role(params.role),
    })
    return project
}

function projectExternalId(veritlyProjectId: string) {
    return `veritly:project:${veritlyProjectId}`
}

function role(value: ProjectRole) {
    if (value === 'owner' || value === 'admin') return DefaultProjectRole.ADMIN
    if (value === 'editor') return DefaultProjectRole.EDITOR
    if (value === 'viewer') return DefaultProjectRole.VIEWER
    throw new WorkosAuthError(
        'automation grants cannot open an Activepieces user session',
        403,
    )
}

type ResolveSessionParams = {
    request: HeaderRequest
    reply?: FastifyReply
}

type ResolvePrincipalParams = ResolveSessionParams & {
    log: FastifyBaseLogger
}

type GetContextParams = {
    log: FastifyBaseLogger
    user: VeritlyUser
    veritlyProjectId: string
}

type GetProjectParams = {
    log: FastifyBaseLogger
    user: User
    platformId: string
    ownerId: string
    veritlyProjectId: string
    veritlyTenantId: string
    role: ProjectRole
}

type VeritlyUser = {
    token: string
    id: string
    tenantId: string
    projectId: string
    role: ProjectRole
}
